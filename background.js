// background.js - Gemini Extension Service Worker

// 확장 프로그램 설치 또는 업데이트 시 초기 셋업
chrome.runtime.onInstalled.addListener(() => {
  console.log('Gemini Extension installed or updated.');

  // 기본 제미나이 DOM 셀렉터 규칙 초기화 (동적 변경 대비)
  const defaultSelectors = {
    inputAreaContainer: '.input-area-container, .textarea-container, div.input-area',
    textarea: "div[contenteditable='true'], textarea#textarea, textarea",
    sendButton:
      "button.send-button-container, button[aria-label*='전송'], button[aria-label*='Send']",
    chatStreamContainer:
      'div.chat-history, .conversation-container, main div.chat-history, .chat-view',
    messageBlock: 'message-content, .message-content-container, div.message-row, .message-content',
    userPromptText: '.user-query, .query-text, div.user-query-container',
    modelResponseText:
      '.model-response, .response-container, div.model-response-container, .markdown',
    sidebarContainer: 'nav, .left-sidebar-navigation, g-sidenav, .sidebar',
    sidebarChatList:
      'div.recent-chats-container, .recent-chats, nav.left-sidebar-navigation div.recent',
    chatItemAnchor: "a[href*='/app/'], a[href*='/c/']",
  };

  chrome.storage.local.set({ selectors: defaultSelectors }, () => {
    console.log('Default selectors initialized in chrome.storage.local');
  });

  // 초기 폴더 구조 셋업 (빈 배열로 초기화)
  chrome.storage.sync.get(['folders'], (result) => {
    if (!result.folders) {
      chrome.storage.sync.set({ folders: [] }, () => {
        console.log('Empty initial folders set.');
      });
    }
  });

  // 초기 사용량 데이터 세팅
  const today = new Date().toISOString().split('T')[0];
  chrome.storage.local.get(['usageData'], (result) => {
    if (!result.usageData) {
      chrome.storage.local.set({
        usageData: {
          currentDate: today,
          dailyCount: 0,
          weeklyCount: 0,
          history: {},
        },
      });
    }
  });

  // 15분 주기 사용량 백그라운드 수집 알람 등록 (새로고침/프롬프트 전송 시 즉시 갱신되므로 이건 최후의 안전망)
  chrome.alarms.create('fetchUsageAlarm', { periodInMinutes: 15 });
  console.log('fetchUsageAlarm registered.');

  // 초기 시작 시 강제 1회 수집 시도
  startBackgroundUsageFetch().catch((err) =>
    console.warn('[Background] Initial fetch skipped:', err.message),
  );
});

// 백그라운드 임시 탭/창 생명주기 관리 변수
let activeUsageFetchTabId = null;
let activeUsageFetchWindowId = null;
let isFetchingUsage = false;
let fetchTimeoutTimer = null;
let activeUsageFetchCallback = null;

/**
 * 임시 창(탭 포함) 자원 정리 및 닫기
 * 탭 대신 최소화된 별도 창으로 열기 때문에, 창을 통째로 닫으면 탭도 함께 정리된다.
 */
function cleanupFetchTab() {
  if (fetchTimeoutTimer) {
    clearTimeout(fetchTimeoutTimer);
    fetchTimeoutTimer = null;
  }
  const windowId = activeUsageFetchWindowId;
  const tabId = activeUsageFetchTabId;
  activeUsageFetchTabId = null;
  activeUsageFetchWindowId = null;
  if (windowId !== null) {
    chrome.windows.remove(windowId, () => {
      if (chrome.runtime.lastError) {
        // 창 단위 제거가 실패하면(예: 이미 다른 경로로 창은 없어졌지만 탭만 남은 경우)
        // 탭 단위로 한 번 더 정리를 시도해 백그라운드 팝업이 화면에 남는 것을 방지한다.
        console.warn(
          '[Background] windows.remove failed, falling back to tabs.remove:',
          chrome.runtime.lastError.message,
        );
        if (tabId !== null) {
          chrome.tabs.remove(tabId, () => {
            if (chrome.runtime.lastError) {
              console.warn(
                '[Background] tabs.remove fallback also failed:',
                chrome.runtime.lastError.message,
              );
            }
          });
        }
      }
    });
  }
  isFetchingUsage = false;
  activeUsageFetchCallback = null;
}

/**
 * 탭의 로드가 완료되면 직접 스크래핑을 하도록 지시하는 핸들러
 */
function handleTabUpdate(tabId, changeInfo, tab) {
  if (tabId === activeUsageFetchTabId && changeInfo.status === 'complete') {
    console.log(
      '[Background] Temporary usage tab load complete. Sending scrape request to tab:',
      tabId,
    );

    // 페이지 로드 완료 후 200ms 대기하여 스크립트 실행의 기회를 확보
    setTimeout(() => {
      if (activeUsageFetchTabId !== tabId) return;
      chrome.tabs.sendMessage(tabId, { action: 'scrapeUsageDirectly' }, (response) => {
        if (chrome.runtime.lastError) {
          console.warn(
            '[Background] Error sending scrape message to temp tab:',
            chrome.runtime.lastError.message,
          );
        } else {
          console.log('[Background] Tab scraping trigger response:', response);
        }
      });
    }, 200);
  }
}

// 탭 업데이트 수신기 등록
chrome.tabs.onUpdated.addListener(handleTabUpdate);

// 백그라운드 알람 수신기
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'fetchUsageAlarm') {
    console.log('[Background] Alarm fired. Triggering background usage fetch...');
    startBackgroundUsageFetch().catch((err) => console.error('Alarm fetch trigger failed:', err));
  }
});

/**
 * 백그라운드에서 최소화된 별도 창을 생성하여 사용량을 정밀 파싱하고 자동 수거합니다.
 * (탭 대신 이 방식을 쓰는 이유: gemini.google.com은 X-Frame-Options: DENY라
 * iframe/Offscreen Document로는 로드 자체가 불가능하다 — 콘텐츠 스크립트가 실제
 * 페이지 DOM을 읽을 수 있어야 하므로 진짜 탭이 필요하지만, 최소화 창에 담아
 * 사용자 탭 스트립에는 전혀 노출되지 않게 한다. 화면 밖 좌표로 옮기는 방법은
 * Chrome이 "창의 50% 이상이 화면 안에 있어야 함"을 강제해서 쓸 수 없었다.)
 */
async function startBackgroundUsageFetch() {
  if (isFetchingUsage) {
    console.log('[Background] Usage fetch already in progress. Skipping.');
    return { status: 'already_running' };
  }

  isFetchingUsage = true;
  console.log('[Background] Starting background minimized-window usage fetch...');

  return new Promise((resolve, reject) => {
    activeUsageFetchCallback = (err, data) => {
      if (err) {
        reject(err);
      } else {
        resolve(data);
      }
    };

    // 브라우저 UI 언어가 한국어면 ko, 그 외에는 en으로 Gemini 사용량 페이지를 로드
    // (parseUsageText가 두 언어 텍스트를 모두 파싱할 수 있게 되어 있음)
    const uiLang =
      (chrome.i18n && chrome.i18n.getUILanguage && chrome.i18n.getUILanguage()) || 'en';
    const usagePageLang = uiLang.toLowerCase().startsWith('ko') ? 'ko' : 'en';

    chrome.windows.create(
      {
        url: `https://gemini.google.com/usage?hl=${usagePageLang}`,
        type: 'popup',
        // 화면 밖 좌표(예: left:-2000)는 Chrome이 "창의 50% 이상이 화면 안에 있어야 함"을
        // 강제해서 바로 "Invalid value for bounds" 에러로 거부된다 (실측 확인).
        // 그래서 최소화 상태로 띄운다 - state와 left/top/width/height는 같이 못 쓴다.
        state: 'minimized',
        focused: false,
      },
      (win) => {
        if (chrome.runtime.lastError || !win) {
          isFetchingUsage = false;
          activeUsageFetchCallback = null;
          reject(
            new Error(
              chrome.runtime.lastError
                ? chrome.runtime.lastError.message
                : 'Failed to create window',
            ),
          );
          return;
        }

        const armTimeout = () => {
          fetchTimeoutTimer = setTimeout(() => {
            console.warn('[Background] Scrape process timed out. Closing temporary window...');
            if (activeUsageFetchCallback) {
              activeUsageFetchCallback(new Error('Scrape process timed out'));
            }
            cleanupFetchTab();
          }, 15000);
        };

        // windows.create()의 콜백 Window 객체는 보통 tabs를 바로 포함하지만,
        // 혹시 비어 있는 경우를 대비해 tabs.query로 한 번 더 보강 조회
        const tab = win.tabs && win.tabs[0];
        if (tab) {
          activeUsageFetchWindowId = win.id;
          activeUsageFetchTabId = tab.id;
          console.log(
            '[Background] Temporary minimized window created for usage fetch. windowId:',
            win.id,
            'tabId:',
            activeUsageFetchTabId,
          );
          armTimeout();
        } else {
          chrome.tabs.query({ windowId: win.id }, (tabs) => {
            if (chrome.runtime.lastError || !tabs || !tabs[0]) {
              isFetchingUsage = false;
              activeUsageFetchCallback = null;
              reject(
                new Error(
                  chrome.runtime.lastError
                    ? chrome.runtime.lastError.message
                    : 'Failed to locate tab in new window',
                ),
              );
              return;
            }
            activeUsageFetchWindowId = win.id;
            activeUsageFetchTabId = tabs[0].id;
            console.log(
              '[Background] Temporary minimized window created for usage fetch. windowId:',
              win.id,
              'tabId:',
              activeUsageFetchTabId,
            );
            armTimeout();
          });
        }
      },
    );
  });
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'updateSelectors') {
    chrome.storage.local.set({ selectors: message.selectors }, () => {
      sendResponse({ status: 'success', message: 'Selectors updated successfully.' });
    });
    return true;
  }

  if (message.action === 'getSelectors') {
    chrome.storage.local.get(['selectors'], (result) => {
      sendResponse({ selectors: result.selectors });
    });
    return true;
  }

  // 사용량 수집 완료/실패 처리 (임시 탭 내부 스크래핑 결과)
  if (message.action === 'usageScraped') {
    console.log('[Background] Usage scraped successfully.', message.data);
    if (activeUsageFetchCallback) {
      activeUsageFetchCallback(null, message.data);
    }
    cleanupFetchTab();
    return false;
  }

  if (message.action === 'usageScrapeFailed') {
    console.error('[Background] Usage scrape failed:', message.error);
    if (activeUsageFetchCallback) {
      activeUsageFetchCallback(new Error(message.error));
    }
    cleanupFetchTab();
    return false;
  }

  // 온디맨드 수집 요청 (Popup / Floating Widget / Chat Send)
  if (message.action === 'requestFetchUsage') {
    console.log('[Background] On-demand usage fetch requested.');
    startBackgroundUsageFetch()
      .then((data) => {
        sendResponse({ status: 'success', data: data });
      })
      .catch((err) => {
        console.error('[Background] On-demand fetch failed:', err);
        sendResponse({ status: 'error', error: err.message });
      });
    return true; // 비동기 응답 처리 유지
  }
});

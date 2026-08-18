// popup.js - Gemini Extension Stats & Backup Manager (Remaining Usage & Clipboard JSON Import/Export)

document.addEventListener('DOMContentLoaded', () => {
  // 0. i18n: chrome.i18n은 브라우저 UI 언어에 따라 자동으로 ko/en 메시지를 고른다
  const t = (key, subs) => chrome.i18n.getMessage(key, subs) || key;

  document.documentElement.lang = chrome.i18n.getUILanguage().toLowerCase().startsWith('ko')
    ? 'ko'
    : 'en';

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.getAttribute('data-i18n'));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.title = t(el.getAttribute('data-i18n-title'));
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.getAttribute('data-i18n-aria-label')));
  });

  // DOM Elements
  const currentUsageVal = document.getElementById('current-usage');
  const currentProgress = document.getElementById('current-progress');
  const currentUsageSub = document.getElementById('current-usage-sub');

  const weeklyUsageVal = document.getElementById('weekly-usage');
  const weeklyProgress = document.getElementById('weekly-progress');
  const weeklyUsageSub = document.getElementById('weekly-usage-sub');

  const btnExportJson = document.getElementById('btn-export-json');
  const btnImportJson = document.getElementById('btn-import-json');
  const btnAiPrompt = document.getElementById('btn-ai-prompt');

  let folders = [];

  // 1. /usage 기반 Gemini 사용량 로드 및 시각화
  function loadUsageStats() {
    chrome.storage.local.get(['usageFetchedData'], (result) => {
      const data = result.usageFetchedData || {
        current: '–%',
        weekly: '–%',
        currentReset: t('defaultResetToday'),
        weeklyReset: t('defaultResetWeekly'),
      };

      if (currentUsageVal) currentUsageVal.innerHTML = data.current || '–%';
      if (weeklyUsageVal) weeklyUsageVal.innerHTML = data.weekly || '–%';

      if (currentUsageSub) currentUsageSub.innerText = data.currentReset || t('defaultResetToday');
      if (weeklyUsageSub) weeklyUsageSub.innerText = data.weeklyReset || t('defaultResetWeekly');

      // 프로그래스 바 비율 시각화 (아직 실제 값을 못 불러왔으면 빈 바로 표시)
      const currentNum = parseInt((data.current || '').replace('%', ''), 10) || 0;
      const weeklyNum = parseInt((data.weekly || '').replace('%', ''), 10) || 0;

      if (currentProgress)
        currentProgress.style.transform = `scaleX(${Math.min(100, Math.max(0, currentNum)) / 100})`;
      if (weeklyProgress)
        weeklyProgress.style.transform = `scaleX(${Math.min(100, Math.max(0, weeklyNum)) / 100})`;
    });

    // 팝업 클릭(열림) 시마다 백그라운드에 최우선 실시간 동기화 요청
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
      chrome.runtime.sendMessage({ action: 'requestFetchUsage' });
    }
  }

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && changes.usageFetchedData) {
        loadUsageStats();
      }
    });
  }

  // 2. 폴더 데이터 로드
  function loadFolders() {
    chrome.storage.sync.get(['folders'], (result) => {
      folders = result.folders || [];
    });
  }

  // 3. JSON 내보내기 (파일 다운로드가 아닌 클립보드 복사)
  if (btnExportJson) {
    btnExportJson.addEventListener('click', () => {
      chrome.storage.sync.get(['folders', 'customChatTitles'], (result) => {
        const currentFolders = result.folders || folders;
        const customTitles = result.customChatTitles || {};

        const backupObject = {
          version: '1.0.0',
          exportedAt: new Date().toISOString(),
          folders: currentFolders,
          customChatTitles: customTitles,
        };

        const jsonString = JSON.stringify(backupObject, null, 2);

        navigator.clipboard
          .writeText(jsonString)
          .then(() => {
            alert(t('alertExportSuccess'));
          })
          .catch((err) => {
            alert(t('alertClipboardFail', [err.message]));
          });
      });
    });
  }

  // 4. JSON 가져오기 (AI 분류 Mappings 및 백업 JSON 모두 스마트 수용!)
  if (btnImportJson) {
    btnImportJson.addEventListener('click', () => {
      const inputJson = prompt(t('promptImport'));
      if (inputJson === null) return; // 취소

      const trimmed = inputJson.trim();
      if (!trimmed) {
        alert(t('alertEmptyPaste'));
        return;
      }

      try {
        const data = JSON.parse(trimmed);

        // A. AI 자동 분류 결과인 경우 (data.mappings 및 선택적 data.newFolders)
        if (data && Array.isArray(data.mappings)) {
          chrome.storage.sync.get(['folders'], (result) => {
            let currentFolders = result.folders || folders || [];
            const mappings = data.mappings;
            const newFolders = Array.isArray(data.newFolders) ? data.newFolders : [];
            let createdFolderCount = 0;
            let appliedCount = 0;

            // 1. 신규 폴더(newFolders)가 전달된 경우 기존 폴더 트리에 동적 동기화 추가
            newFolders.forEach((nf) => {
              if (nf.id && nf.name) {
                const exists = currentFolders.some((f) => f.id === nf.id || f.name === nf.name);
                if (!exists) {
                  const folderId = nf.id.startsWith('f_')
                    ? nf.id
                    : `f_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
                  const newFolderObj = {
                    id: folderId,
                    name: nf.name,
                    color: nf.color || '#3B82F6',
                    parentId: nf.parentId || null,
                    children: [],
                    chatIds: [],
                  };
                  currentFolders.push(newFolderObj);
                  createdFolderCount++;

                  // 부모 폴더(parentId)가 존재하는 경우 부모의 children 배열에도 등록!
                  if (nf.parentId) {
                    const parentFolder = currentFolders.find(
                      (p) => p.id === nf.parentId || p.name === nf.parentId,
                    );
                    if (parentFolder) {
                      if (!parentFolder.children) parentFolder.children = [];
                      if (!parentFolder.children.includes(folderId)) {
                        parentFolder.children.push(folderId);
                      }
                      newFolderObj.parentId = parentFolder.id;
                    }
                  }
                }
              }
            });

            // 이미 어떠한 폴더에라도 들어있는 chatId 세트 집계 (기존 유저 배치 100% 보존!)
            const existingAssignedSet = new Set();
            currentFolders.forEach((f) => {
              if (f.chatIds) {
                f.chatIds.forEach((cid) => existingAssignedSet.add(cid));
              }
            });

            // 2. 대화 매핑 적용
            mappings.forEach((m) => {
              if (m.chatId && m.folderId) {
                if (!existingAssignedSet.has(m.chatId)) {
                  // id 또는 name으로 타겟 폴더 탐색
                  let targetFolder = currentFolders.find(
                    (f) => f.id === m.folderId || f.name === m.folderId,
                  );
                  if (targetFolder) {
                    if (!targetFolder.chatIds) targetFolder.chatIds = [];
                    if (!targetFolder.chatIds.includes(m.chatId)) {
                      targetFolder.chatIds.push(m.chatId);
                      existingAssignedSet.add(m.chatId);
                      appliedCount++;
                    }
                  }
                }
              }
            });

            chrome.storage.sync.set({ folders: currentFolders }, () => {
              alert(t('alertAiClassifyDone', [String(createdFolderCount), String(appliedCount)]));
            });
          });
        }
        // B. 전체 폴더 백업 데이터인 경우 (data.folders)
        else if (data && Array.isArray(data.folders)) {
          folders = data.folders;
          const customChatTitles = data.customChatTitles || {};

          chrome.storage.sync.set(
            {
              folders: folders,
              customChatTitles: customChatTitles,
            },
            () => {
              alert(t('alertRestoreSuccess'));
            },
          );
        } else {
          alert(t('alertUnrecognizedJson'));
        }
      } catch (err) {
        alert(t('alertJsonParseError', [err.message]));
      }
    });
  }

  // 5. AI 자동 분류 프롬프트 복사 (최상위/하위 폴더 트리 가이드 정밀화!)
  if (btnAiPrompt) {
    btnAiPrompt.addEventListener('click', () => {
      chrome.storage.sync.get(['folders'], (result) => {
        const currentFolders = result.folders || folders;
        const folderSchema = currentFolders.map((f) => ({
          id: f.id,
          name: f.name,
          parentId: f.parentId,
        }));

        // 이미 어떠한 폴더에라도 들어있는 대화 ID 수집
        const assignedChatIds = [];
        currentFolders.forEach((f) => {
          if (f.chatIds && Array.isArray(f.chatIds)) {
            f.chatIds.forEach((id) => assignedChatIds.push(id));
          }
        });

        const copyPromptWithChats = (chatList) => {
          const chatsText =
            Array.isArray(chatList) && chatList.length > 0
              ? JSON.stringify(chatList, null, 2)
              : '[]';

          const promptText = t('aiPromptTemplate', [
            JSON.stringify(folderSchema, null, 2),
            chatsText,
          ]);

          navigator.clipboard
            .writeText(promptText)
            .then(() => {
              const countStr = Array.isArray(chatList) ? chatList.length : 0;
              if (countStr === 0) {
                alert(t('alertAllChatsClassified'));
              } else {
                alert(t('alertPromptCopied', [String(countStr)]));
              }
            })
            .catch((err) => {
              alert(t('alertClipboardFail', [err.message]));
            });
        };

        if (typeof chrome !== 'undefined' && chrome.tabs) {
          chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            if (
              tabs &&
              tabs[0] &&
              tabs[0].id &&
              tabs[0].url &&
              tabs[0].url.includes('gemini.google.com')
            ) {
              chrome.tabs.sendMessage(
                tabs[0].id,
                { action: 'getSidebarChats', assignedChatIds: assignedChatIds },
                (res) => {
                  if (chrome.runtime.lastError) {
                    copyPromptWithChats([]);
                    return;
                  }
                  const fetchedChats = res && res.chats ? res.chats : [];
                  copyPromptWithChats(fetchedChats);
                },
              );
            } else {
              copyPromptWithChats([]);
            }
          });
        } else {
          copyPromptWithChats([]);
        }
      });
    });
  }

  // 6. 대화창 너비 슬라이더 조절 기능
  const popupWidthRange = document.getElementById('popup-width-range');
  const popupWidthVal = document.getElementById('popup-width-val');
  const popupPresetBtns = document.querySelectorAll('.popup-preset-btn');

  function setCustomChatWidth(wVal) {
    if (popupWidthVal) popupWidthVal.innerText = wVal;
    if (popupWidthRange) {
      if (wVal.endsWith('px')) {
        const num = parseInt(wVal.replace('px', ''), 10);
        if (!isNaN(num)) popupWidthRange.value = num;
      } else if (wVal === '100%') {
        popupWidthRange.value = popupWidthRange.max || 1800;
      }
    }
    chrome.storage.local.set({ customChatWidth: wVal });
  }

  // 저장된 너비 로드
  chrome.storage.local.get(['customChatWidth'], (res) => {
    const w = res.customChatWidth || '960px';
    if (popupWidthVal) popupWidthVal.innerText = w;
    if (popupWidthRange) {
      if (w.endsWith('px')) {
        const num = parseInt(w.replace('px', ''), 10);
        if (!isNaN(num)) popupWidthRange.value = num;
      } else if (w === '100%') {
        popupWidthRange.value = popupWidthRange.max || 1800;
      }
    }
  });

  if (popupWidthRange) {
    popupWidthRange.addEventListener('input', (e) => {
      const w = `${e.target.value}px`;
      setCustomChatWidth(w);
    });
  }

  popupPresetBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const w = btn.getAttribute('data-width');
      if (w) setCustomChatWidth(w);
    });
  });

  // 7. 테마 설정 (시스템 / 다크 / 라이트)
  const themeBtns = document.querySelectorAll('#theme-toggle-group .segmented-btn');

  function applyPopupTheme(themeSetting) {
    let activeTheme = themeSetting;
    if (themeSetting === 'system') {
      activeTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    document.body.setAttribute('data-theme', activeTheme);

    themeBtns.forEach((btn) => {
      const isActive = btn.getAttribute('data-theme') === themeSetting;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-checked', String(isActive));
    });

    chrome.storage.local.set({ themeSetting: themeSetting });
  }

  // 저장된 테마 로드
  chrome.storage.local.get(['themeSetting'], (res) => {
    const savedTheme = res.themeSetting || 'system';
    applyPopupTheme(savedTheme);
  });

  themeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const theme = btn.getAttribute('data-theme');
      if (theme) applyPopupTheme(theme);
    });
  });

  // 시스템 테마 변경 감지
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    chrome.storage.local.get(['themeSetting'], (res) => {
      if ((res.themeSetting || 'system') === 'system') {
        applyPopupTheme('system');
      }
    });
  });

  // 초기 로드 실행
  loadUsageStats();
  loadFolders();
});

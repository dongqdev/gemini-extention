// content.js - Gemini Extension Core Content Script with Safe Storage Wrapper

// i18n: chrome.i18n은 브라우저 UI 언어에 따라 ko/en 메시지를 자동으로 고른다
function t(key, subs) {
  return (typeof chrome !== 'undefined' && chrome.i18n && chrome.i18n.getMessage(key, subs)) || key;
}

let selectors = {};
let currentChatData = { messages: [] };
let intersectionObserver = null;
let mutationObserver = null;

// 폴더 트리 상태 관리 변수
let folders = [];
let expandedFolders = {}; // { folderId: true/false }

// 0. 안전한 Chrome Storage API 래퍼 (콘텍스트 무효화 에러 방지)
function safeStorageLocalGet(keys, callback) {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      chrome.runtime.id &&
      chrome.storage &&
      chrome.storage.local
    ) {
      chrome.storage.local.get(keys, (result) => {
        if (chrome.runtime && chrome.runtime.lastError) return;
        callback(result || {});
      });
    }
  } catch (e) {}
}

function safeStorageSyncGet(keys, callback) {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      chrome.runtime.id &&
      chrome.storage &&
      chrome.storage.sync
    ) {
      chrome.storage.sync.get(keys, (result) => {
        if (chrome.runtime && chrome.runtime.lastError) return;
        callback(result || {});
      });
    }
  } catch (e) {}
}

function safeStorageLocalSet(data) {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      chrome.runtime.id &&
      chrome.storage &&
      chrome.storage.local
    ) {
      chrome.storage.local.set(data);
    }
  } catch (e) {}
}

function safeStorageSyncSet(data, callback) {
  try {
    if (
      typeof chrome !== 'undefined' &&
      chrome.runtime &&
      chrome.runtime.id &&
      chrome.storage &&
      chrome.storage.sync
    ) {
      chrome.storage.sync.set(data, () => {
        if (callback) callback();
      });
    }
  } catch (e) {}
}

// 1. 기본 셀렉터 로드 및 초기화
function init() {
  safeStorageLocalGet(['selectors', 'expandedFolders'], (result) => {
    selectors = result.selectors || {
      inputAreaContainer: '.input-area-container, .textarea-container, div.input-area',
      textarea: "div[contenteditable='true'], textarea#textarea, textarea",
      sendButton:
        "button.send-button-container, button[aria-label*='전송'], button[aria-label*='Send']",
      chatStreamContainer:
        'div.chat-history, .conversation-container, main div.chat-history, .chat-view',
      messageBlock:
        'message-content, .message-content-container, div.message-row, .message-content',
      userPromptText: '.user-query, .query-text, div.user-query-container',
      modelResponseText:
        '.model-response, .response-container, div.model-response-container, .markdown',
      sidebarContainer: 'nav, .left-sidebar-navigation, g-sidenav, .sidebar',
      sidebarChatList:
        'div.recent-chats-container, .recent-chats, nav.left-sidebar-navigation div.recent',
      chatItemAnchor: "a[href*='/app/'], a[href*='/c/']",
    };

    expandedFolders = result.expandedFolders || {};

    console.log('Gemini Extension Selectors Loaded:', selectors);

    // DOM 로드 및 주입 실행
    setupExtensionFeatures();
  });
}

// 확장 프로그램 주요 기능들 주입 및 실행
function setupExtensionFeatures() {
  // 기존 TOC 트랙/패널 요소가 남아있는 경우 제거
  const oldTrack = document.getElementById('gemini-tick-track');
  if (oldTrack) oldTrack.remove();
  const oldPanel = document.getElementById('gemini-toc-panel');
  if (oldPanel) oldPanel.remove();
  const oldBtn = document.getElementById('gemini-toc-open-btn');
  if (oldBtn) oldBtn.remove();

  // B. 제미나이 사이드바 폴더 트리 주입
  setupSidebarFolderTree();

  // C. MutationObserver를 통한 대화 내보내기 버튼 및 신규 메시지 추적
  setupMutationObserver();

  // D. 질문 전송 감지 (사용량 카운팅)
  setupUsageTracking();

  // E. 드래그 앤 드롭 플로팅 사용량 위젯 주입 (gemini.google.com/usage 연동)
  setupUsageFloatingWidget();

  // F. 대화창 너비 조절 슬라이드바 컨트롤러 주입 (Chat Width Controller Slider)
  setupChatWidthController();

  // G. Gemini 네이티브 사이드바 가로 스크롤 고정 (메뉴 클릭 시 텍스트 가려짐 방지)
  lockSidebarHorizontalScroll();
}

/* ==========================================
   Gemini 네이티브 사이드바 가로 스크롤 고정
   대화 항목의 메뉴(이름변경/고정 등)를 클릭하면 그 항목에 포커스가 가는데, Chromium은
   overflow:hidden 컨테이너도 "스크롤 가능"으로 취급해 포커스된 요소를 보이게 하려고
   scrollLeft를 강제로 밀어버린다. 이 컨테이너는 스크롤바가 안 보이는 상태라 사용자 눈에는
   사이드바 텍스트 왼쪽이 갑자기 잘려서 가려지는 것처럼 보이고, 저절로 되돌아오지도 않는다.
   (실제 컨테이너 내부 콘텐츠가 가시 영역보다 넓게 렌더링되는 게 근본 원인이라 Gemini 쪽
   버그지만, 이 컨테이너 자체는 원래 가로로 스크롤될 이유가 없으므로 0으로 계속 고정한다.)
   Angular가 이 컨테이너 노드를 재생성할 수 있어 매번 새 노드인지 확인 후 리스너를 붙인다.
   ========================================== */
function lockSidebarHorizontalScroll() {
  setInterval(() => {
    const container = document.querySelector('div.overflow-container.has-mode-switcher-toggle');
    if (!container) return;

    if (!container.dataset.scrollLocked) {
      container.dataset.scrollLocked = 'true';
      container.addEventListener('scroll', () => {
        if (container.scrollLeft !== 0) container.scrollLeft = 0;
      });
    }

    // ponytail: 우리 폴더 트리 폭을 CSS calc() 매직넘버로 맞추면 중첩 depth/padding 조합마다
    // 몇 px씩 어긋나서(특히 활성+볼드체 항목) 버튼이 클리핑 경계 밖으로 밀려났다. 매초 실측해서
    // 정확히 맞춘다: 우리 컨테이너의 오른쪽 끝이 항상 Gemini 네이티브 클리핑 경계와 일치하도록.
    const ourContainer = document.querySelector('.gemini-sidebar-folders-container');
    if (ourContainer) {
      const outerRight = container.getBoundingClientRect().right;
      const ourLeft = ourContainer.getBoundingClientRect().left;
      const exactWidth = outerRight - ourLeft;
      if (exactWidth > 0) {
        ourContainer.style.width = `${exactWidth}px`;
      }
    }
  }, 1000);
}

/* ==========================================
   B. 목차(TOC) 패널 및 노션 스타일 틱 마크


/* ==========================================
   C. 제미나이 사이드바 폴더 트리 통합 구현
   ========================================== */
/* ==========================================
   C. 제미나이 사이드바 폴더 트리 통합 구현 (Robust Multi-Modal Finder)
   ========================================== */
function setupSidebarFolderTree() {
  const checkSidebarInterval = setInterval(() => {
    // 📌 Gemini Spark 모드인 경우 폴더 트리를 표시하지 않고 기존 폴더 트리 제거
    if (window.location.href.includes('/spark') || window.location.pathname.includes('/spark')) {
      const existing = document.getElementById('gemini-sidebar-folders');
      if (existing) {
        existing.remove();
      }
      return;
    }

    // 이미 사이드바에 폴더 트리가 주입된 경우 스킵
    if (document.getElementById('gemini-sidebar-folders')) return;

    let sidebar = null;
    let targetArea = null;

    // 1. "최근" 또는 "Recent" 텍스트를 가진 헤더/엘리먼트 탐색
    const allElements = Array.from(document.querySelectorAll('div, span, h2, h3, p, g-sidenav'));
    for (let el of allElements) {
      const text = el.innerText ? el.innerText.trim() : '';
      if ((text === '최근' || text === 'Recent') && el.children.length <= 1) {
        targetArea =
          el.closest(
            "div[role='navigation'] > div, nav > div, section, div.recent-chats-container",
          ) || el.parentElement;
        sidebar =
          el.closest("nav, aside, g-sidenav, side-navigation-v2, [role='navigation']") ||
          el.parentElement.parentElement;
        break;
      }
    }

    // 2. 대화 세션 링크 (a[href*='/app/'])를 통한 탐색
    if (!targetArea) {
      const chatAnchor = document.querySelector("a[href*='/app/'], a[href*='/c/']");
      if (chatAnchor) {
        targetArea = chatAnchor.closest(
          'div.recent-chats-container, div.recent, nav > div, ul, section',
        );
        if (!sidebar && targetArea) {
          sidebar =
            targetArea.closest("nav, aside, g-sidenav, side-navigation-v2, [role='navigation']") ||
            targetArea.parentElement;
        }
      }
    }

    // 3. 셀렉터에 의한 사이드바 탐색
    if (!sidebar) {
      sidebar = document.querySelector(
        selectors.sidebarContainer ||
          "nav, aside, g-sidenav, side-navigation-v2, [role='navigation']",
      );
    }

    if (sidebar || targetArea) {
      const foldersContainer = document.createElement('div');
      foldersContainer.id = 'gemini-sidebar-folders';
      foldersContainer.className = 'gemini-sidebar-folders-container';

      foldersContainer.innerHTML = `
        <div class="gemini-folders-header">
          <span class="gemini-folders-header-title">Folders</span>
          <div class="gemini-folders-header-actions">
            <button class="gemini-folders-action-btn btn-toggle-all" title="${t('folderToggleAllTitle')}">${TOGGLE_ALL_SVG_ICON}</button>
            <button class="gemini-folders-action-btn btn-add-root" title="${t('folderAddRootTitle')}">${PLUS_SVG_ICON}</button>
          </div>
        </div>
        <ul id="gemini-sidebar-folder-tree-root" class="gemini-sidebar-folder-tree">
          <div class="empty-state">${t('folderLoading')}</div>
        </ul>
        <div id="gemini-folder-modal" class="gemini-folder-modal-overlay hidden">
          <div class="gemini-folder-modal-content">
            <h4>${t('folderModalTitle')}</h4>
            <input type="text" id="gemini-modal-folder-name" placeholder="${t('folderNamePlaceholder')}">
            <div class="modal-buttons">
              <button id="gemini-modal-cancel" class="btn btn-secondary">${t('cancel')}</button>
              <button id="gemini-modal-save" class="btn btn-primary">${t('save')}</button>
            </div>
            <input type="hidden" id="gemini-modal-parent-id">
            <input type="hidden" id="gemini-modal-edit-id">
          </div>
        </div>
      `;

      // 타겟 위치 바로 위에 삽입
      if (targetArea && targetArea.parentNode) {
        targetArea.parentNode.insertBefore(foldersContainer, targetArea);
      } else if (sidebar && sidebar.firstChild) {
        sidebar.insertBefore(foldersContainer, sidebar.firstChild);
      } else if (sidebar) {
        sidebar.appendChild(foldersContainer);
      }

      // 전체 펼치기/접기 토글 상태 변수
      let isAllExpanded = true;

      // 중복 바인딩 방지 플래그(dataset.bound) 가드
      const toggleBtn = foldersContainer.querySelector('.btn-toggle-all');
      if (toggleBtn && !toggleBtn.dataset.bound) {
        toggleBtn.dataset.bound = 'true';
        toggleBtn.addEventListener('click', () => {
          isAllExpanded = !isAllExpanded;
          folders.forEach((f) => {
            expandedFolders[f.id] = isAllExpanded;
          });
          safeStorageLocalSet({ expandedFolders });
          renderSidebarFolderTree();
        });
      }

      const addRootBtn = foldersContainer.querySelector('.btn-add-root');
      if (addRootBtn && !addRootBtn.dataset.bound) {
        addRootBtn.dataset.bound = 'true';
        addRootBtn.addEventListener('click', () => {
          openFolderModal();
        });
      }

      // 모달 버튼 핸들러 중복 등록 방지
      const modalCancelBtn = document.getElementById('gemini-modal-cancel');
      if (modalCancelBtn && !modalCancelBtn.dataset.bound) {
        modalCancelBtn.dataset.bound = 'true';
        modalCancelBtn.addEventListener('click', () => {
          closeFolderModal();
        });
      }

      const modalSaveBtn = document.getElementById('gemini-modal-save');
      if (modalSaveBtn && !modalSaveBtn.dataset.bound) {
        modalSaveBtn.dataset.bound = 'true';
        modalSaveBtn.addEventListener('click', () => {
          saveFolderFromModal();
        });
      }

      // 대화방 드래그 가능 바인딩
      makeChatItemsDraggable();
      setInterval(makeChatItemsDraggable, 2000);

      // 폴더 스토리지 데이터 로드 및 렌더링
      loadFoldersFromStorage();

      // 스토리지 변경 실시간 감지
      try {
        if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
          chrome.storage.onChanged.addListener((changes, areaName) => {
            if (areaName === 'sync' && changes.folders) {
              folders = changes.folders.newValue || [];
              renderSidebarFolderTree();
            }
          });
        }
      } catch (e) {}

      // 활성화된 대화 하이라이트 동기화
      setInterval(updateActiveChatHighlight, 2000);

      // 📌 폴더 내 대화방 제목 1초 실시간 직접 동기화 Poller
      setInterval(updateFolderChatTitles, 1000);

      // 사이드바 DOM 텍스트 변경(이름 변경 등) 감지 및 폴더 하위 제목 자동 실시간 동기화
      const sidebarNav = document.querySelector(selectors.sidebarContainer || 'nav');
      if (sidebarNav && !sidebarNav.dataset.titleObserved) {
        sidebarNav.dataset.titleObserved = 'true';
        // ponytail: 디바운스 없이 매 뮤테이션마다 폴더 트리 전체를 다시 그리면(특히 Gemini 네이티브
        // 메뉴가 열고 닫히며 만드는 뮤테이션 폭주와 겹칠 때) 사이드바가 리렌더 루프에 빠져 UI가
        // 늘어나 보이는 현상으로 이어짐 — 다른 MutationObserver(export 버튼)와 동일하게 250ms 디바운스
        const observeConfig = { childList: true, subtree: true, characterData: true };
        let titleObserverTimer = null;
        const titleMutationObserver = new MutationObserver(() => {
          if (titleObserverTimer) clearTimeout(titleObserverTimer);
          titleObserverTimer = setTimeout(() => {
            // 우리 폴더 트리도 sidebarNav 하위에 있어서, 다시 그리는 것 자체가 뮤테이션을 만들어
            // 스스로를 재트리거하는 무한 루프가 될 수 있음 — 렌더하는 동안만 감시를 끈다.
            titleMutationObserver.disconnect();
            renderSidebarFolderTree();
            updateFolderChatTitles();
            titleMutationObserver.observe(sidebarNav, observeConfig);
          }, 250);
        });
        titleMutationObserver.observe(sidebarNav, observeConfig);
      }
    }
  }, 1000);
}

// 📌 폴더 내 대화방 제목 실시간 직접 동기화 함수
function updateFolderChatTitles() {
  const clonedItems = document.querySelectorAll('.cloned-chat-item');
  if (clonedItems.length === 0) return;

  const sidebarLinks = Array.from(
    document.querySelectorAll(
      "nav a[href*='/app/'], nav a[href*='/c/'], a[href*='/app/'], a[href*='/c/']",
    ),
  );

  clonedItems.forEach((item) => {
    const chatId = item.dataset.chatId;
    if (!chatId) return;

    // 사이드바 A 태그에서 최신 원본 텍스트 찾기
    const targetLink = sidebarLinks.find((link) => {
      const linkChatId = extractChatIdFromHref(link.getAttribute('href') || link.href);
      return linkChatId === chatId || (link.href && link.href.includes(chatId));
    });

    if (targetLink) {
      const titleEl =
        targetLink.querySelector('.conversation-title, .title-text, div[title], span[title]') ||
        targetLink;
      let text = titleEl.innerText || titleEl.textContent || '';
      text = text.replace(/\n/g, ' ').trim();

      if (text.length > 0) {
        const cleanTitle = text.split('  ')[0].trim();
        const titleSpan = item.querySelector('.cloned-chat-title');
        if (titleSpan && titleSpan.innerText !== cleanTitle) {
          titleSpan.innerText = cleanTitle;
          titleSpan.title = cleanTitle;
        }
      }
    }
  });
}

const FOLDER_SVG_ICON = `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"></path></svg>`;
const MENU_SVG_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"></path></svg>`;
// 이모지("➕", "↕")는 OS/브라우저 기본 색상 이모지 폰트로 렌더링되어 CSS color를 무시하고
// 임의의 색(주로 보라/파랑 계열)으로 나올 수 있어, 직접 그린 SVG로 대체 (currentColor로 테마色 상속)
const PLUS_SVG_ICON = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none"><path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg>`;
const TOGGLE_ALL_SVG_ICON = `<svg viewBox="0 0 24 24" width="14" height="14" fill="none"><path d="M12 4l4 4h-8l4-4zM12 20l-4-4h8l-4 4z" fill="currentColor"></path></svg>`;

const DEFAULT_FOLDERS = [
  {
    id: 'f_1784696460719',
    name: t('demoFolderWork'),
    color: '#3B82F6',
    parentId: null,
    children: ['f_1784696534413', 'f_1784696541683', 'f_1784706818528'],
    chatIds: [],
  },
  {
    id: 'f_1784696534413',
    name: 'GSITM',
    color: '#6EE7B7',
    parentId: 'f_1784696460719',
    children: [],
    chatIds: [],
  },
  {
    id: 'f_1784696541683',
    name: '우에무라',
    color: '#93C5FD',
    parentId: 'f_1784696460719',
    children: ['f_1785118678733'],
    chatIds: [],
  },
  {
    id: 'f_1785118678733',
    name: t('demoFolderBizPlan'),
    color: '#FBBF24',
    parentId: 'f_1784696541683',
    children: [],
    chatIds: [],
  },
  {
    id: 'f_1784706818528',
    name: 'AI',
    color: '#C084FC',
    parentId: 'f_1784696460719',
    children: [],
    chatIds: [],
  },
];

let customChatTitles = {}; // { [chatId]: "커스텀 제목" }
let pinnedChatIds = {}; // { [folderId]: ["chatId1"] }

// 스토리지로부터 폴더 및 대화 메타데이터 읽기
function loadFoldersFromStorage() {
  safeStorageSyncGet(
    ['folders', 'customChatTitles', 'pinnedChatIds', 'isInitialized'],
    (result) => {
      if (result.folders === undefined && !result.isInitialized) {
        // 최초 1회만 기본 데모 샘플 폴더 주입
        folders = DEFAULT_FOLDERS;
        safeStorageSyncSet({ folders: DEFAULT_FOLDERS, isInitialized: true });
      } else {
        // 사용자가 삭제하여 [] 빈 상태가 되어도 그대로 100% 존중!
        folders = result.folders || [];
      }
      customChatTitles = result.customChatTitles || {};
      pinnedChatIds = result.pinnedChatIds || {};
      renderSidebarFolderTree();
    },
  );
}

// 스토리지 동기화 저장
function saveFoldersToSync() {
  safeStorageSyncSet(
    {
      folders: folders,
      customChatTitles: customChatTitles,
      pinnedChatIds: pinnedChatIds,
    },
    () => {
      renderSidebarFolderTree();
    },
  );
}

// 대화 제목 조회 (사용자가 이름 변경한 경우 그 값을 최우선으로 사용)
function getChatTitleCached(chatId) {
  // 1. 사용자가 직접 이름을 바꾼 경우, 그 커스텀 이름이 항상 우선
  if (customChatTitles[chatId]) {
    return customChatTitles[chatId];
  }

  // 2. 커스텀 이름이 없으면 Gemini 사이드바 A 태그에서 원본 대화명 탐색
  const links = Array.from(document.querySelectorAll("a[href*='/app/'], a[href*='/c/'], nav a"));
  for (let link of links) {
    if (link.href && link.href.includes(chatId)) {
      // 대화방 제목 엘리먼트 텍스트
      const titleEl =
        link.querySelector('.conversation-title, .title-text, div[title], span[title]') || link;
      let text = titleEl.innerText || titleEl.textContent || '';
      text = text.replace(/\n/g, ' ').trim();

      // 불필요한 더보기 버튼 텍스트나 아이콘 제거
      if (text.length > 0) {
        return text.split('  ')[0].trim();
      }
    }
  }

  return t('chatFallbackTitle');
}

// 사이드바 폴더 트리 렌더링
function renderSidebarFolderTree() {
  const treeRoot = document.getElementById('gemini-sidebar-folder-tree-root');
  if (!treeRoot) return;

  treeRoot.innerHTML = '';

  if (folders.length === 0) {
    treeRoot.innerHTML = `
      <div class="empty-state">
        ${t('emptyFoldersState')}
      </div>`;
    return;
  }

  // 최상위 폴더 렌더링
  const rootFolders = folders.filter(
    (f) => !f.parentId || !folders.some((p) => p.id === f.parentId),
  );

  rootFolders.forEach((folder) => {
    const folderNode = buildFolderDOM(folder, 0);
    treeRoot.appendChild(folderNode);
  });

  // 드래그 앤 드롭 타겟 바인딩
  bindFolderDragEvents();
}

// 특정 폴더의 DOM 생성 (재귀)
function buildFolderDOM(folder, depth = 0) {
  const isExpanded = expandedFolders[folder.id] !== false; // 기본 열림 상태
  const childFolders = folders.filter((f) => f.parentId === folder.id);
  const subFolderCount = childFolders.length;
  const chatCount = folder.chatIds ? folder.chatIds.length : 0;

  const folderItem = document.createElement('div');
  folderItem.className = `folder-item ${isExpanded ? 'open' : ''}`;
  folderItem.dataset.folderId = folder.id;
  folderItem.dataset.folderDepth = depth;

  const paddingLeft = 12 + depth * 16;
  const folderColor = folder.color || 'rgb(66, 133, 244)';

  folderItem.innerHTML = `
    <div class="folder-header" draggable="true" style="padding-left: ${paddingLeft}px;" data-folder-id="${folder.id}">
      <span class="arrow-icon">${subFolderCount > 0 || chatCount > 0 ? (isExpanded ? '▼' : '▶') : '<span style="opacity:0">▶</span>'}</span>
      <span class="folder-icon" style="color: ${folderColor};">${FOLDER_SVG_ICON}</span>
      <span class="folder-name" style="flex-grow: 1; margin-left: 8px;" title="${folder.name}">${folder.name}</span>
      <span class="folder-menu-btn" title="${t('folderMenuTitle')}">${MENU_SVG_ICON}</span>
    </div>
    <div class="folder-content" style="display: ${isExpanded ? 'block' : 'none'};"></div>
  `;

  const headerRow = folderItem.querySelector('.folder-header');
  const folderContent = folderItem.querySelector('.folder-content');
  const arrowIcon = folderItem.querySelector('.arrow-icon');

  // 폴더 열기/접기 토글
  headerRow.addEventListener('click', (e) => {
    if (e.target.closest('.folder-menu-btn')) return;

    if (subFolderCount > 0 || chatCount > 0) {
      const isOpen = folderItem.classList.contains('open');
      if (isOpen) {
        folderItem.classList.remove('open');
        folderContent.style.display = 'none';
        arrowIcon.innerText = '▶';
        expandedFolders[folder.id] = false;
      } else {
        folderItem.classList.add('open');
        folderContent.style.display = 'block';
        arrowIcon.innerText = '▼';
        expandedFolders[folder.id] = true;
      }
      safeStorageLocalSet({ expandedFolders });
    }
  });

  // 폴더 메뉴 버튼
  folderItem.querySelector('.folder-menu-btn').addEventListener('click', (e) => {
    e.stopPropagation();
    openContextMenu(e, folder, depth);
  });

  // 자식 폴더 붙이기
  childFolders.forEach((sub) => {
    const subNode = buildFolderDOM(sub, depth + 1);
    folderContent.appendChild(subNode);
  });

  // 대화 목록 붙이기 (cloned-chat-item)
  if (folder.chatIds && folder.chatIds.length > 0) {
    const chatMarginLeft = paddingLeft + 29;

    folder.chatIds.forEach((chatId) => {
      const chatItem = document.createElement('div');
      chatItem.className = 'cloned-chat-item';
      chatItem.dataset.cloneId = `chat_${chatId}`;
      chatItem.dataset.chatId = chatId;
      chatItem.setAttribute('draggable', 'true');
      // margin-left 들여쓰기는 폭 계산에서 온전히 빠지지 않아 depth가 깊고+활성(볼드체)일 때
      // 행이 사이드바 클리핑 경계를 넘어가 버튼이 잘렸다 — padding-left + width:100%(border-box)로
      // 바꿔서 들여쓰기가 항상 요소 "안쪽"에서만 일어나게 강제한다.
      chatItem.style.paddingLeft = `${chatMarginLeft + 8}px`;

      const chatTitle = getChatTitleCached(chatId);

      chatItem.innerHTML = `
        <span class="cloned-chat-title" title="${chatTitle}">${chatTitle}</span>
        <span class="gemini-native-menu-btn">${MENU_SVG_ICON}</span>
        <span class="remove-chat-btn">×</span>
      `;

      chatItem.addEventListener('dragstart', (e) => {
        e.dataTransfer.setData('text/plain', chatId);
        e.dataTransfer.effectAllowed = 'move';
        setCleanSingleLineDragGhost(e, chatTitle);
      });

      chatItem.addEventListener('dragend', () => {
        if (currentDragGhostEl) {
          try {
            currentDragGhostEl.remove();
          } catch (err) {}
        }
      });

      chatItem.addEventListener('click', (e) => {
        if (e.target.closest('.gemini-native-menu-btn') || e.target.closest('.remove-chat-btn'))
          return;
        navigateToChat(chatId);
      });

      // Gemini 원본 사이드바 더보기 메뉴 (공유, 고정, 이름변경, 노트북추가, 삭제 등) 연동 클릭
      chatItem.querySelector('.gemini-native-menu-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        triggerGeminiNativeChatMenu(e, folder.id, chatId, chatTitle);
      });

      chatItem.querySelector('.remove-chat-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        unmapChatFromFolder(folder.id, chatId);
      });

      folderContent.appendChild(chatItem);
    });
  }

  return folderItem;
}

// 대화방으로 이동 (내비게이션)
function navigateToChat(chatId) {
  const sidebarLinks = Array.from(document.querySelectorAll(selectors.chatItemAnchor));
  let clicked = false;

  for (let link of sidebarLinks) {
    if (link.href.includes(chatId)) {
      link.click();
      clicked = true;
      break;
    }
  }

  if (!clicked) {
    // 링크를 다이렉트로 클릭 못했을 경우 URL 강제 전환
    window.location.href = `/app/${chatId}`;
  }
}

// 활성 대화방 하이라이트 동기화
function updateActiveChatHighlight() {
  const path = window.location.pathname;
  let activeChatId = '';

  // URL에서 대화방 ID 추출
  const match = path.match(/\/app\/([a-zA-Z0-9_-]+)/) || path.match(/\/c\/([a-zA-Z0-9_-]+)/);
  if (match) {
    activeChatId = match[1];
  }

  document.querySelectorAll('.cloned-chat-item').forEach((item) => {
    if (item.dataset.chatId === activeChatId) {
      item.classList.add('active');
    } else {
      item.classList.remove('active');
    }
  });
}

// 대화방을 폴더에서 제거
function unmapChatFromFolder(folderId, chatId) {
  folders = folders.map((f) => {
    if (f.id === folderId) {
      f.chatIds = (f.chatIds || []).filter((id) => id !== chatId);
    }
    return f;
  });
  saveFoldersToSync();
}

// URL에서 고유 대화 ID 정밀 추출
function extractChatIdFromHref(href) {
  if (!href) return '';
  const match = href.match(/\/app\/([a-zA-Z0-9_-]+)/) || href.match(/\/c\/([a-zA-Z0-9_-]+)/);
  return match ? match[1] : '';
}

/* ==========================================
   Gemini 원본 대화방 메뉴(고정, 이름변경, 대화공유, 삭제 등) 정밀 연동 트리거
   ponytail: 메뉴가 열린 뒤 오버레이 위치를 강제로 재배치하면(과거 시도) Angular CDK의 위치 추적이
   꼬여 메뉴를 닫을 때 사이드바 전체가 깨지는 버그가 있다는 걸 확인함 — 그래서 위치는 절대 건드리지
   않고 Gemini 기본 위치 그대로 연다. gem-nav-list-item으로 대상 범위를 좁혀서 예전에 있었던
   "엉뚱한 항목의 버튼이 눌리는" 오탐 버그를 방지한다.
   ========================================== */
function triggerGeminiNativeChatMenu(e, folderId, chatId, currentTitle) {
  const sidebarLinks = Array.from(
    document.querySelectorAll(
      "nav a[href*='/app/'], nav a[href*='/c/'], a[href*='/app/'], a[href*='/c/']",
    ),
  );
  const targetLink = sidebarLinks.find((link) => {
    const linkChatId = extractChatIdFromHref(link.getAttribute('href') || link.href);
    return linkChatId === chatId || (link.href && link.href.includes(chatId));
  });

  if (!targetLink) {
    openFallbackChatContextMenu(e, folderId, chatId, currentTitle);
    return;
  }

  // 넓은 div가 아닌 타겟 항목만을 직접 감싸는 좁은 범위 부모 탐색
  const parentRow =
    targetLink.closest(
      'gem-nav-list-item, g-sidenav-item, nav li, div.recent-item, .conversation-item',
    ) || targetLink.parentElement;

  targetLink.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
  parentRow.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));

  const clearHover = () => {
    targetLink.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    parentRow.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
  };

  setTimeout(() => {
    // 좁은 범위 parentRow 내부에서만 대상 더보기 버튼 탐색 (다른 대화방 버튼 혼동 차단)
    let nativeBtn = parentRow.querySelector(
      "button[aria-label*='메뉴'], button[aria-label*='Menu'], button[aria-haspopup='true']",
    );
    if (!nativeBtn) {
      const btns = Array.from(parentRow.querySelectorAll('button'));
      nativeBtn = btns.find((b) => b.offsetWidth > 0 && b.offsetHeight > 0) || btns[0];
    }

    if (nativeBtn) {
      nativeBtn.click();
      setTimeout(clearHover, 0);
      return;
    }
    clearHover();
    openFallbackChatContextMenu(e, folderId, chatId, currentTitle);
  }, 80);
}

function openFallbackChatContextMenu(e, folderId, chatId, currentTitle) {
  closeContextMenu();

  const menu = document.createElement('div');
  menu.id = 'gemini-folder-context-menu';
  menu.className = 'gemini-context-menu-overlay';

  menu.innerHTML = `
    <div class="menu-action-item btn-chat-rename">${t('renameChatMenuItem')}</div>
    <div class="menu-divider"></div>
    <div class="menu-action-item btn-chat-delete" style="color: #ef4444; font-weight: 500;">${t('removeChatMenuItem')}</div>
  `;

  document.body.appendChild(menu);

  const rect = e.target.getBoundingClientRect();
  menu.style.top = `${rect.bottom + window.scrollY + 6}px`;
  menu.style.left = `${Math.min(rect.left + window.scrollX, window.innerWidth - 200)}px`;

  menu.querySelector('.btn-chat-rename').addEventListener('click', (evt) => {
    evt.stopPropagation();
    closeContextMenu();
    const newTitle = prompt(t('renameChatPrompt'), currentTitle);
    if (newTitle !== null && newTitle.trim() !== '') {
      customChatTitles[chatId] = newTitle.trim();
      saveFoldersToSync();
    }
  });

  menu.querySelector('.btn-chat-delete').addEventListener('click', (evt) => {
    evt.stopPropagation();
    closeContextMenu();
    unmapChatFromFolder(folderId, chatId);
  });

  setTimeout(() => {
    document.addEventListener('click', closeContextMenuOnOuterClick);
  }, 10);
}

let currentDragGhostEl = null;

// 깔끔한 단일 줄 커스텀 드래그 칩 고스트 지정 (여러 줄 겹침 방지)
function setCleanSingleLineDragGhost(e, titleText) {
  if (currentDragGhostEl) {
    try {
      currentDragGhostEl.remove();
    } catch (err) {}
  }

  const ghost = document.createElement('div');
  ghost.id = 'gemini-clean-drag-ghost';
  ghost.style.position = 'fixed';
  ghost.style.top = '-9999px';
  ghost.style.left = '-9999px';
  ghost.style.padding = '6px 14px';
  ghost.style.background = '#1a73e8';
  ghost.style.color = '#ffffff';
  ghost.style.fontSize = '12.5px';
  ghost.style.fontWeight = '600';
  ghost.style.borderRadius = '18px';
  ghost.style.boxShadow = '0 4px 14px rgba(0,0,0,0.25)';
  ghost.style.pointerEvents = 'none';
  ghost.style.whiteSpace = 'nowrap';
  ghost.style.zIndex = '99999';

  const displayTitle = titleText.length > 22 ? titleText.substring(0, 22) + '...' : titleText;
  ghost.innerText = `💬 ${displayTitle}`;

  document.body.appendChild(ghost);
  currentDragGhostEl = ghost;

  if (e.dataTransfer && e.dataTransfer.setDragImage) {
    e.dataTransfer.setDragImage(ghost, 15, 15);
  }

  setTimeout(() => {
    if (ghost) {
      try {
        ghost.remove();
      } catch (err) {}
    }
  }, 100);
}

// 대화 리스트 아이템에 dragstart 이벤트 및 draggable 설정
function makeChatItemsDraggable() {
  const chatAnchors = document.querySelectorAll(selectors.chatItemAnchor || "a[href*='/app/']");
  chatAnchors.forEach((anchor) => {
    if (anchor.getAttribute('draggable') === 'true') return;

    anchor.setAttribute('draggable', 'true');

    // 드래그 시작 이벤트
    anchor.addEventListener('dragstart', (e) => {
      const href = anchor.getAttribute('href') || '';
      const chatId = extractChatIdFromHref(href);

      if (chatId) {
        e.dataTransfer.setData('text/plain', chatId);
        e.dataTransfer.effectAllowed = 'move';

        const titleText = anchor.innerText
          ? anchor.innerText.split('\n')[0].trim()
          : t('chatFallbackTitle');
        setCleanSingleLineDragGhost(e, titleText);

        setTimeout(() => {
          anchor.classList.add('gemini-dragging-item');
        }, 0);
      }
    });

    anchor.addEventListener('dragend', () => {
      anchor.classList.remove('gemini-dragging-item');
      if (currentDragGhostEl) {
        try {
          currentDragGhostEl.remove();
        } catch (err) {}
      }
    });
  });
}

// 폴더 드래그 앤 드롭 바인딩
function bindFolderDragEvents() {
  const folderRows = document.querySelectorAll('.folder-header');

  folderRows.forEach((row) => {
    const targetFolderId = row.dataset.folderId;

    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.classList.add('gemini-drag-over');
    });

    row.addEventListener('dragleave', () => {
      row.classList.remove('gemini-drag-over');
    });

    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('gemini-drag-over');

      const chatId = e.dataTransfer.getData('text/plain');
      if (!chatId) return;

      // 1. 타 폴더에 이미 매핑되어 있는지 확인하고 제거
      folders = folders.map((f) => {
        if (f.chatIds) {
          f.chatIds = f.chatIds.filter((id) => id !== chatId);
        }
        return f;
      });

      // 2. 대상 폴더에 추가
      folders = folders.map((f) => {
        if (f.id === targetFolderId) {
          if (!f.chatIds) f.chatIds = [];
          if (!f.chatIds.includes(chatId)) {
            f.chatIds.push(chatId);
          }
        }
        return f;
      });

      // 스토리지 저장 및 갱신
      saveFoldersToSync();
    });
  });
}

/* ==========================================
   컨텍스트 메뉴 (Context Menu Overlay - Clean 12 Color Spec)
   ========================================== */
// 폴더 depth 0/1/2 = 총 3단계까지만 허용 (그 이상은 하위 폴더 추가 버튼을 숨김)
const MAX_FOLDER_DEPTH = 2;

function openContextMenu(e, folder, depth = 0) {
  closeContextMenu();

  const menu = document.createElement('div');
  menu.id = 'gemini-folder-context-menu';
  menu.className = 'gemini-context-menu-overlay';

  // 스크린샷과 동일한 깔끔한 12가지 색상 팔레트
  const colors = [
    '#F87171',
    '#FBBF24',
    '#FACC15',
    '#34D399',
    '#6EE7B7',
    '#3B82F6',
    '#93C5FD',
    '#C084FC',
    '#A855F7',
    '#F472B6',
    '#E6C8A4',
    '#CBD5E1',
  ];

  let colorChipsHTML = '<div class="color-chips-grid">';
  colors.forEach((c) => {
    const isActive = folder.color === c ? 'active' : '';
    colorChipsHTML += `<div class="color-chip-item ${isActive}" data-color="${c}" style="background-color: ${c};"></div>`;
  });
  colorChipsHTML += '</div>';

  // depth 2(3단계째)에 도달하면 더 이상 하위 폴더를 만들 수 없음
  const canAddSubfolder = depth < MAX_FOLDER_DEPTH;

  menu.innerHTML = `
    ${colorChipsHTML}
    <div class="menu-divider"></div>
    ${canAddSubfolder ? '<div class="menu-action-item btn-menu-add-sub">Add Subfolder</div>' : ''}
    <div class="menu-action-item btn-menu-rename">Rename</div>
    <div class="menu-action-item btn-menu-delete" style="color: #ef4444; font-weight: 500;">Delete Folder</div>
  `;

  document.body.appendChild(menu);

  const rect = e.target.getBoundingClientRect();
  menu.style.top = `${rect.bottom + window.scrollY + 6}px`;
  menu.style.left = `${Math.min(rect.left + window.scrollX, window.innerWidth - 200)}px`;

  // 12가지 색상 칩 클릭
  menu.querySelectorAll('.color-chip-item').forEach((chip) => {
    chip.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const selectedColor = chip.dataset.color;
      folders = folders.map((f) => {
        if (f.id === folder.id) f.color = selectedColor;
        return f;
      });
      saveFoldersToSync();
      closeContextMenu();
    });
  });

  // Add Subfolder (depth 한도에 도달하면 버튼 자체가 없음)
  const addSubBtn = menu.querySelector('.btn-menu-add-sub');
  if (addSubBtn) {
    addSubBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      closeContextMenu();
      openFolderModal(null, folder.id);
    });
  }

  // Rename
  menu.querySelector('.btn-menu-rename').addEventListener('click', (evt) => {
    evt.stopPropagation();
    closeContextMenu();
    openFolderModal(folder.id);
  });

  // Delete Folder
  menu.querySelector('.btn-menu-delete').addEventListener('click', (evt) => {
    evt.stopPropagation();
    closeContextMenu();
    if (confirm(t('deleteFolderConfirm', [folder.name]))) {
      deleteFolderCascade(folder.id);
    }
  });

  setTimeout(() => {
    document.addEventListener('click', closeContextMenuOnOuterClick);
  }, 10);
}

function closeContextMenuOnOuterClick(e) {
  const menu = document.getElementById('gemini-folder-context-menu');
  if (menu && !menu.contains(e.target) && !e.target.closest('.folder-menu-btn')) {
    closeContextMenu();
  }
}

function closeContextMenu() {
  const menu = document.getElementById('gemini-folder-context-menu');
  if (menu) menu.remove();
  document.removeEventListener('click', closeContextMenuOnOuterClick);
}

// 폴더 모달 열기
function openFolderModal(editId = null, parentId = null) {
  const modal = document.getElementById('gemini-folder-modal');
  const input = document.getElementById('gemini-modal-folder-name');
  const editIdField = document.getElementById('gemini-modal-edit-id');
  const parentIdField = document.getElementById('gemini-modal-parent-id');

  if (!modal || !input) return;

  editIdField.value = editId || '';
  parentIdField.value = parentId || '';

  if (editId) {
    const f = folders.find((folder) => folder.id === editId);
    input.value = f ? f.name : '';
  } else {
    input.value = '';
  }

  modal.classList.remove('hidden');
  modal.style.display = 'flex';

  // 모달 오버레이 배경 클릭 시 닫기
  modal.onclick = (e) => {
    if (e.target === modal) {
      closeFolderModal();
    }
  };

  // 키보드 엔터/ESC 처리
  const handleModalKeyDown = (e) => {
    if (e.key === 'Escape') {
      closeFolderModal();
      document.removeEventListener('keydown', handleModalKeyDown);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      saveFolderFromModal();
      document.removeEventListener('keydown', handleModalKeyDown);
    }
  };
  document.addEventListener('keydown', handleModalKeyDown);

  setTimeout(() => {
    input.focus();
    input.select();
  }, 50);
}

function closeFolderModal() {
  const modal = document.getElementById('gemini-folder-modal');
  if (modal) {
    modal.classList.add('hidden');
    modal.style.display = 'none';
  }
}

let lastFolderSaveTimestamp = 0;

// 모달 저장 버튼 핸들러
function saveFolderFromModal() {
  const now = Date.now();
  if (now - lastFolderSaveTimestamp < 500) {
    return; // 500ms 이내 중복 연타/중복 실행 완전 차단
  }
  lastFolderSaveTimestamp = now;

  const nameInput = document.getElementById('gemini-modal-folder-name');
  if (!nameInput) return;

  const name = nameInput.value.trim();
  if (!name) {
    closeFolderModal();
    return;
  }

  const editId = document.getElementById('gemini-modal-edit-id').value;
  const parentId = document.getElementById('gemini-modal-parent-id').value || null;

  if (editId) {
    // 이름 수정
    folders = folders.map((f) => {
      if (f.id === editId) f.name = name;
      return f;
    });
  } else {
    // 신규 생성
    const newId = 'folder_' + Date.now();
    const newFolder = {
      id: newId,
      name: name,
      color: '#4A90E2', // 기본 파란색
      parentId: parentId,
      children: [],
      chatIds: [],
    };
    folders.push(newFolder);

    // 부모 폴더의 children 관계 주입
    if (parentId) {
      folders = folders.map((f) => {
        if (f.id === parentId) {
          if (!f.children) f.children = [];
          f.children.push(newId);
        }
        return f;
      });
      // 부모 펼치기 상태 강제
      expandedFolders[parentId] = true;
      chrome.storage.local.set({ expandedFolders });
    }
  }

  saveFoldersToSync();
  closeFolderModal();
}

// 연쇄 삭제
function deleteFolderCascade(folderId) {
  let idsToDelete = [folderId];

  function collectChildren(id) {
    folders.forEach((f) => {
      if (f.parentId === id) {
        idsToDelete.push(f.id);
        collectChildren(f.id);
      }
    });
  }

  collectChildren(folderId);

  folders = folders.filter((f) => !idsToDelete.includes(f.id));

  // 부모의 children 관계 갱신
  folders = folders.map((f) => {
    if (f.children) {
      f.children = f.children.filter((cid) => !idsToDelete.includes(cid));
    }
    return f;
  });

  saveFoldersToSync();
}

// 동기화 스토리지로 저장 및 새로 렌더링
function saveFoldersToSync() {
  chrome.storage.sync.set({ folders: folders }, () => {
    renderSidebarFolderTree();
  });
}

/* ==========================================
   D. 대화 내보내기(Export) 버튼 및 MutationObserver (성능 최적화)
   ========================================== */
let exportInjectTimeout = null;

function setupMutationObserver() {
  if (mutationObserver) mutationObserver.disconnect();

  mutationObserver = new MutationObserver(() => {
    // 스크롤 및 DOM 변형 폭주 방지를 위한 250ms 디바운스
    if (exportInjectTimeout) clearTimeout(exportInjectTimeout);
    exportInjectTimeout = setTimeout(() => {
      injectExportButtons(document.body);
    }, 250);
  });

  const targetContainer = document.querySelector('main') || document.body;
  mutationObserver.observe(targetContainer, { childList: true, subtree: true });
  injectExportButtons(document.body);
}

function isGeminiLightTheme() {
  try {
    const bodyBg = window.getComputedStyle(document.body).backgroundColor;
    if (bodyBg && bodyBg.includes('rgb')) {
      const match = bodyBg.match(/\d+/g);
      if (match && match.length >= 3) {
        const r = parseInt(match[0], 10);
        const g = parseInt(match[1], 10);
        const b = parseInt(match[2], 10);
        const brightness = (r * 299 + g * 587 + b * 114) / 1000;
        if (brightness > 130) return true;
      }
    }
  } catch (e) {}

  return (
    document.body.classList.contains('light-theme') ||
    document.documentElement.getAttribute('data-theme') === 'light' ||
    document.body.getAttribute('data-theme') === 'light' ||
    window.matchMedia('(prefers-color-scheme: light)').matches
  );
}

function injectExportButtons(container) {
  // 답변을 나타내는 최상위 래퍼 노드들만 선택 (자식 노드 다중 선택 방지)
  const targetBlocks = container.querySelectorAll(
    '.model-response-container, message-content, div.model-response-container, .response-container',
  );
  const isLight = isGeminiLightTheme();

  targetBlocks.forEach((block) => {
    // 1) 이미 해당 블록이나 자식에 버튼이 존재하거나 data-gemini-export-injected 마킹이 있으면 무조건 스킵
    if (
      block.getAttribute('data-gemini-export-injected') === 'true' ||
      block.querySelector('.gemini-export-btn-container')
    ) {
      return;
    }

    // 2) 조상 요소에 이미 버튼이 포함된 답변 블록이 있으면 스킵
    const ancestor = block.parentElement
      ? block.parentElement.closest(
          "[data-gemini-export-injected='true'], .model-response-container, message-content",
        )
      : null;
    if (ancestor && ancestor.querySelector('.gemini-export-btn-container')) {
      return;
    }

    block.setAttribute('data-gemini-export-injected', 'true');

    const btnContainer = document.createElement('div');
    btnContainer.className = 'gemini-export-btn-container';
    if (isLight) {
      btnContainer.setAttribute('data-theme', 'light');
    } else {
      btnContainer.setAttribute('data-theme', 'dark');
    }

    btnContainer.innerHTML = `
      <span class="gemini-export-label">Export:</span>
      <!-- <button class="gemini-export-btn btn-img" title="대화 카드 이미지 저장">IMAGE</button> -->
      <button class="gemini-export-btn btn-md" title="${t('exportMdTitle')}">MD</button>
      <button class="gemini-export-btn btn-json" title="${t('exportJsonTitle')}">JSON</button>
    `;

    // 답변 본문 텍스트(.markdown) 직후 또는 유틸리티 바 전에 깔끔하게 1개만 주입
    const markdownContent = block.querySelector('.markdown, .model-response');
    if (markdownContent && markdownContent.parentNode === block) {
      block.insertBefore(btnContainer, markdownContent.nextSibling);
    } else {
      block.appendChild(btnContainer);
    }

    const btnMd = btnContainer.querySelector('.btn-md');
    const btnJson = btnContainer.querySelector('.btn-json');

    btnMd.addEventListener('click', (e) => {
      e.stopPropagation();
      exportToMD(block, btnMd);
    });

    btnJson.addEventListener('click', (e) => {
      e.stopPropagation();
      exportToJSON(block, btnJson);
    });
  });
}

function openImageExportModal(responseEl, btn) {
  const oldModal = document.getElementById('gemini-export-modal');
  if (oldModal) oldModal.remove();

  const isLight = isGeminiLightTheme();

  const modalBackdrop = document.createElement('div');
  modalBackdrop.id = 'gemini-export-modal';
  modalBackdrop.className = 'gemini-export-modal-backdrop';

  modalBackdrop.innerHTML = `
    <div class="gemini-export-modal-card ${isLight ? 'data-theme="light"' : ''}">
      <div class="gemini-modal-header">
        <h3>${t('exportImageModalTitle')}</h3>
        <button class="gemini-modal-close-btn">&times;</button>
      </div>
      <div class="gemini-modal-body">
        <div class="gemini-option-card" data-mode="mobile">
          <div class="icon">📱</div>
          <div class="info">
            <div class="title">${t('exportImageMobileTitle')}</div>
            <div class="desc">${t('exportImageMobileDesc')}</div>
          </div>
        </div>
        <div class="gemini-option-card" data-mode="pc">
          <div class="icon">💻</div>
          <div class="info">
            <div class="title">${t('exportImageDesktopTitle')}</div>
            <div class="desc">${t('exportImageDesktopDesc')}</div>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(modalBackdrop);

  const closeBtn = modalBackdrop.querySelector('.gemini-modal-close-btn');
  closeBtn.addEventListener('click', () => modalBackdrop.remove());

  modalBackdrop.addEventListener('click', (e) => {
    if (e.target === modalBackdrop) modalBackdrop.remove();
  });

  const optionCards = modalBackdrop.querySelectorAll('.gemini-option-card');
  optionCards.forEach((card) => {
    card.addEventListener('click', () => {
      const mode = card.getAttribute('data-mode');
      const targetWidth = mode === 'mobile' ? 450 : 800;
      modalBackdrop.remove();
      exportToPNGByWidth(responseEl, btn, targetWidth);
    });
  });
}

function exportToPNGByWidth(responseEl, btn, targetWidth = 720) {
  const originalHTML = btn ? btn.innerHTML : 'IMAGE';
  setBtnLoading(btn, true, originalHTML);

  setTimeout(async () => {
    try {
      // 1) 질문(User Prompt) 텍스트 추출
      let parent = responseEl.parentElement;
      let questionText = '';
      while (parent && parent !== document.body) {
        const qNode = parent.querySelector(selectors.userPromptText);
        if (qNode) {
          questionText = (qNode.innerText || qNode.textContent || '').trim();
          break;
        }
        parent = parent.parentElement;
      }

      // 2) 답변(AI Response) 본문을 TurndownService로 순수 마크다운 변환!
      const responseClone = responseEl.cloneNode(true);
      const btnContainer = responseClone.querySelector('.gemini-export-btn-container');
      if (btnContainer) btnContainer.remove();

      const isLight = isGeminiLightTheme();
      let formattedBodyHTML = responseClone.innerHTML;

      if (typeof TurndownService !== 'undefined') {
        const turndownService = new TurndownService({
          headingStyle: 'atx',
          codeBlockStyle: 'fenced',
        });
        const pureMarkdown = turndownService.turndown(responseClone.innerHTML);
        formattedBodyHTML = renderMarkdownToPrettyHTML(pureMarkdown, isLight);
      }

      const nowStr = new Date().toLocaleString('ko-KR');
      const modeLabel = targetWidth <= 500 ? 'Mobile Card' : 'PC Wide Card';

      // 3) 오프스크린 마크다운 카드 DOM 명시적 생성
      const offscreenCard = document.createElement('div');
      offscreenCard.id = 'gemini-offscreen-export-card';
      offscreenCard.style.cssText = `
        position: fixed;
        left: -9999px;
        top: 0;
        width: ${targetWidth}px;
        padding: 22px;
        border-radius: 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
        z-index: -9999;
        ${
          isLight
            ? 'background: #ffffff; color: #1f1e1d; border: 1.5px solid #d3cfc2; box-shadow: 0 10px 30px rgba(0,0,0,0.08);'
            : 'background: #1f1e1d; color: #f1efe9; border: 1px solid rgba(255,255,255,0.15); box-shadow: 0 10px 30px rgba(0,0,0,0.5);'
        }
      `;

      offscreenCard.innerHTML = `
        <!-- Card Header -->
        <div style="display: flex; align-items: center; justify-content: space-between; padding-bottom: 12px; margin-bottom: 14px; border-bottom: 1px solid ${isLight ? '#e5e2d9' : 'rgba(255,255,255,0.12)'};">
          <div style="display: flex; align-items: center; gap: 8px;">
            <div style="width: 10px; height: 10px; border-radius: 50%; background: #d97757;"></div>
            <span style="font-weight: 800; font-size: 12.5px; color: ${isLight ? '#d97757' : '#e2916f'}; letter-spacing: 0.5px;">Gemini Helper (${modeLabel})</span>
          </div>
          <span style="font-size: 11px; color: ${isLight ? '#6b6a63' : '#aba9a0'};">${nowStr}</span>
        </div>

        <!-- User Question Box -->
        ${
          questionText
            ? `
        <div style="background: ${isLight ? '#f5f4ee' : 'rgba(255,255,255,0.05)'}; border: 1px solid ${isLight ? '#d3cfc2' : 'rgba(255,255,255,0.1)'}; border-radius: 10px; padding: 12px 14px; margin-bottom: 14px;">
          <div style="font-size: 11px; font-weight: 700; color: ${isLight ? '#6b6a63' : '#aba9a0'}; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.5px;">👤 User</div>
          <div style="font-size: 13px; font-weight: 600; line-height: 1.5; color: ${isLight ? '#1f1e1d' : '#f1efe9'}; white-space: pre-wrap; word-break: break-word;">${escapeHTML(questionText)}</div>
        </div>
        `
            : ''
        }

        <!-- Gemini Answer Markdown Card Box -->
        <div style="background: ${isLight ? '#ffffff' : 'transparent'}; border-radius: 10px;">
          <div style="font-size: 11px; font-weight: 700; color: ${isLight ? '#d97757' : '#e2916f'}; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.5px;">✨ Gemini</div>
          <div class="gemini-offscreen-body" style="font-size: 13px; line-height: 1.6; word-break: break-word;">
            ${formattedBodyHTML}
          </div>
        </div>
      `;

      document.body.appendChild(offscreenCard);

      // 4) Voyager급 SVG foreignObject 초고속 GPU 렌더링 시도 및 html2canvas fallback
      const svgData = `
        <svg xmlns="http://www.w3.org/2000/svg" width="${targetWidth}" height="${offscreenCard.offsetHeight || 600}">
          <foreignObject width="100%" height="100%">
            ${offscreenCard.outerHTML}
          </foreignObject>
        </svg>
      `;

      const svgBlob = new Blob([svgData], { type: 'image/svg+xml;charset=utf-8' });
      const url = URL.createObjectURL(svgBlob);
      const img = new Image();

      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = targetWidth * 1.5;
        canvas.height = (offscreenCard.offsetHeight || 600) * 1.5;
        const ctx = canvas.getContext('2d');
        ctx.scale(1.5, 1.5);
        ctx.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        offscreenCard.remove();

        canvas.toBlob((blob) => {
          downloadBlob(blob, `gemini_chat_${targetWidth}px_${Date.now()}.png`);
          try {
            const item = new ClipboardItem({ 'image/png': blob });
            navigator.clipboard.write([item]);
          } catch (err) {}
          setBtnLoading(btn, false, originalHTML);
        }, 'image/png');
      };

      img.onerror = () => {
        URL.revokeObjectURL(url);
        if (typeof html2canvas !== 'undefined') {
          html2canvas(offscreenCard, { scale: 1.5, useCORS: true })
            .then((canvas) => {
              offscreenCard.remove();
              canvas.toBlob((blob) => {
                downloadBlob(blob, `gemini_chat_${targetWidth}px_${Date.now()}.png`);
                try {
                  const item = new ClipboardItem({ 'image/png': blob });
                  navigator.clipboard.write([item]);
                } catch (err) {}
                setBtnLoading(btn, false, originalHTML);
              }, 'image/png');
            })
            .catch(() => {
              offscreenCard.remove();
              setBtnLoading(btn, false, originalHTML);
            });
        } else {
          offscreenCard.remove();
          setBtnLoading(btn, false, originalHTML);
        }
      };

      img.src = url;
    } catch (err) {
      alert(t('errorOffscreenMarkdown', [err.message]));
      setBtnLoading(btn, false, originalHTML);
    }
  }, 50);
}

function renderMarkdownToPrettyHTML(mdText, isLight) {
  if (!mdText) return '';
  let html = mdText
    .replace(/```([\s\S]*?)```/g, (match, p1) => {
      const codeLines = p1.trim();
      return `<pre style="background: ${isLight ? '#f5f4ee' : '#1f1e1d'}; color: ${isLight ? '#1f1e1d' : '#f1efe9'}; border: 1px solid ${isLight ? '#d3cfc2' : 'rgba(255,255,255,0.15)'}; border-radius: 8px; padding: 12px; font-family: Consolas, Monaco, monospace; font-size: 12px; overflow-x: auto; margin: 10px 0;"><code>${escapeHTML(codeLines)}</code></pre>`;
    })
    .replace(
      /`([^`]+)`/g,
      `<code style="background: ${isLight ? '#e5e2d9' : 'rgba(255,255,255,0.1)'}; padding: 2px 5px; border-radius: 4px; font-family: monospace; font-size: 12px;">$1</code>`,
    )
    .replace(/\*\*([^*]+)\*\*/g, `<strong>$1</strong>`)
    .replace(/\n/g, '<br>');
  return html;
}

function escapeHTML(str) {
  if (!str) return '';
  return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function setBtnLoading(btn, isLoading, originalHTML) {
  if (!btn) return;
  const container = btn.closest('.gemini-export-btn-container');
  const allBtns = container ? container.querySelectorAll('.gemini-export-btn') : [btn];

  if (isLoading) {
    allBtns.forEach((b) => {
      b.disabled = true;
    });
    btn.innerHTML = `<span class="gemini-btn-spinner"></span> <span>${t('generatingLabel')}</span>`;
  } else {
    allBtns.forEach((b) => {
      b.disabled = false;
    });
    btn.innerHTML = originalHTML;
  }
}

function exportToMD(responseEl, btn) {
  const originalHTML = btn ? btn.innerHTML : 'MD';
  setBtnLoading(btn, true, originalHTML);

  setTimeout(() => {
    try {
      const clone = responseEl.cloneNode(true);
      const btnContainer = clone.querySelector('.gemini-export-btn-container');
      if (btnContainer) btnContainer.remove();

      if (typeof TurndownService !== 'undefined') {
        const turndownService = new TurndownService({
          headingStyle: 'atx',
          codeBlockStyle: 'fenced',
        });

        const markdown = turndownService.turndown(clone.innerHTML);
        const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
        downloadBlob(blob, `gemini_chat_${Date.now()}.md`);
      } else {
        alert(t('errorMarkdownLibMissing'));
      }
    } catch (err) {
      alert(t('errorMarkdownConvert', [err.message]));
    } finally {
      setBtnLoading(btn, false, originalHTML);
    }
  }, 100);
}

function exportToPNG(responseEl, btn) {
  const originalHTML = btn ? btn.innerHTML : 'PNG';
  setBtnLoading(btn, true, originalHTML);

  setTimeout(() => {
    try {
      if (typeof html2canvas === 'undefined') {
        alert(t('errorHtml2canvasMissing'));
        setBtnLoading(btn, false, originalHTML);
        return;
      }

      // 1) 질문(User Prompt) 텍스트 추출
      let parent = responseEl.parentElement;
      let questionText = '';
      while (parent && parent !== document.body) {
        const qNode = parent.querySelector(selectors.userPromptText);
        if (qNode) {
          questionText = (qNode.innerText || qNode.textContent || '').trim();
          break;
        }
        parent = parent.parentElement;
      }

      // 2) 답변(AI Response) 복제 및 내보내기 버튼 제거
      const responseClone = responseEl.cloneNode(true);
      const btnContainer = responseClone.querySelector('.gemini-export-btn-container');
      if (btnContainer) btnContainer.remove();

      const isLight = isGeminiLightTheme();

      // 3) 초고속 렌더링용 오프스크린 카드 DOM 생성 (700px 슬림 카드)
      const offscreenCard = document.createElement('div');
      offscreenCard.id = 'gemini-offscreen-export-card';
      offscreenCard.style.cssText = `
        position: fixed;
        left: -9999px;
        top: 0;
        width: 720px;
        padding: 24px;
        border-radius: 16px;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        box-sizing: border-box;
        z-index: -9999;
        ${
          isLight
            ? 'background: #ffffff; color: #1f1e1d; border: 1.5px solid #d3cfc2; box-shadow: 0 10px 30px rgba(0,0,0,0.08);'
            : 'background: #1f1e1d; color: #f1efe9; border: 1px solid rgba(255,255,255,0.15); box-shadow: 0 10px 30px rgba(0,0,0,0.5);'
        }
      `;

      const nowStr = new Date().toLocaleString('ko-KR');

      offscreenCard.innerHTML = `
        <!-- Card Header -->
        <div style="display: flex; align-items: center; justify-content: space-between; padding-bottom: 12px; margin-bottom: 16px; border-bottom: 1px solid ${isLight ? '#e5e2d9' : 'rgba(255,255,255,0.12)'};">
          <div style="display: flex; align-items: center; gap: 8px;">
            <div style="width: 10px; height: 10px; border-radius: 50%; background: #d97757;"></div>
            <span style="font-weight: 800; font-size: 13px; color: ${isLight ? '#d97757' : '#e2916f'}; letter-spacing: 0.5px;">Gemini Helper Export</span>
          </div>
          <span style="font-size: 11px; color: ${isLight ? '#6b6a63' : '#aba9a0'};">${nowStr}</span>
        </div>

        <!-- User Question Box (질문이 있는 경우) -->
        ${
          questionText
            ? `
        <div style="background: ${isLight ? '#f5f4ee' : 'rgba(255,255,255,0.05)'}; border: 1px solid ${isLight ? '#d3cfc2' : 'rgba(255,255,255,0.1)'}; border-radius: 10px; padding: 12px 16px; margin-bottom: 16px;">
          <div style="font-size: 11px; font-weight: 700; color: ${isLight ? '#6b6a63' : '#aba9a0'}; margin-bottom: 4px; text-transform: uppercase; letter-spacing: 0.5px;">👤 User</div>
          <div style="font-size: 13.5px; font-weight: 600; line-height: 1.5; color: ${isLight ? '#1f1e1d' : '#f1efe9'}; white-space: pre-wrap; word-break: break-word;">${questionText}</div>
        </div>
        `
            : ''
        }

        <!-- Gemini Answer Box -->
        <div style="background: ${isLight ? '#ffffff' : 'transparent'}; border-radius: 10px;">
          <div style="font-size: 11px; font-weight: 700; color: ${isLight ? '#d97757' : '#e2916f'}; margin-bottom: 8px; text-transform: uppercase; letter-spacing: 0.5px;">✨ Gemini</div>
          <div class="gemini-offscreen-body" style="font-size: 13.5px; line-height: 1.6; word-break: break-word;">
            ${responseClone.innerHTML}
          </div>
        </div>
      `;

      document.body.appendChild(offscreenCard);

      // 4) 오프스크린 720px 카드만 초고속 html2canvas 렌더링 (0.1초 Instant)
      html2canvas(offscreenCard, {
        backgroundColor: null,
        useCORS: true,
        scale: 1.5,
        logging: false,
        imageTimeout: 0,
      })
        .then((canvas) => {
          offscreenCard.remove();

          canvas.toBlob((blob) => {
            downloadBlob(blob, `gemini_chat_${Date.now()}.png`);
            try {
              const item = new ClipboardItem({ 'image/png': blob });
              navigator.clipboard.write([item]);
            } catch (err) {}
            setBtnLoading(btn, false, originalHTML);
          }, 'image/png');
        })
        .catch((err) => {
          offscreenCard.remove();
          alert(t('errorImageCapture', [err.message]));
          setBtnLoading(btn, false, originalHTML);
        });
    } catch (err) {
      alert(t('errorOffscreenImage', [err.message]));
      setBtnLoading(btn, false, originalHTML);
    }
  }, 50);
}

function exportToJSON(responseEl, btn) {
  const originalHTML = btn ? btn.innerHTML : 'JSON';
  setBtnLoading(btn, true, originalHTML);

  setTimeout(() => {
    try {
      let parent = responseEl.parentElement;
      let questionText = 'Unknown User Prompt';

      while (parent && parent !== document.body) {
        const qNode = parent.querySelector(selectors.userPromptText);
        if (qNode) {
          questionText = qNode.innerText || qNode.textContent;
          break;
        }
        parent = parent.parentElement;
      }

      const clone = responseEl.cloneNode(true);
      const btnContainer = clone.querySelector('.gemini-export-btn-container');
      if (btnContainer) btnContainer.remove();
      const answerText = clone.innerText || clone.textContent;

      const chatJSON = {
        chatId: 'chat_' + Date.now(),
        title: questionText.substring(0, 30),
        createdAt: new Date().toISOString(),
        messages: [
          {
            role: 'user',
            content: questionText.trim(),
          },
          {
            role: 'assistant',
            content: answerText.trim(),
          },
        ],
      };

      const blob = new Blob([JSON.stringify(chatJSON, null, 2)], {
        type: 'application/json;charset=utf-8',
      });
      downloadBlob(blob, `gemini_chat_${Date.now()}.json`);
    } catch (err) {
      alert(t('errorJsonConvert', [err.message]));
    } finally {
      setBtnLoading(btn, false, originalHTML);
    }
  }, 100);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/* ==========================================
   E. 질문 전송 감지 (사용량 카운팅)
   ========================================== */
function setupUsageTracking() {
  let lastCountTime = 0;

  function incrementUsage() {
    const now = Date.now();
    if (now - lastCountTime < 1500) return;
    lastCountTime = now;

    const todayStr = new Date().toISOString().split('T')[0];

    chrome.storage.local.get(['usageData'], (result) => {
      const data = result.usageData || {
        currentDate: todayStr,
        dailyCount: 0,
        weeklyCount: 0,
        history: {},
      };

      if (data.currentDate !== todayStr) {
        data.currentDate = todayStr;
        data.dailyCount = 0;
      }

      data.dailyCount += 1;
      data.weeklyCount += 1;

      if (!data.history) data.history = {};
      data.history[todayStr] = (data.history[todayStr] || 0) + 1;

      chrome.storage.local.set({ usageData: data });

      // 질문 전송 시 즉시 백그라운드 임시 탭 기반 실시간 사용량 동기화 수행
      setTimeout(() => {
        if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
          chrome.runtime.sendMessage({ action: 'requestFetchUsage' });
        }
      }, 2000);
    });
  }

  document.addEventListener('click', (e) => {
    const sendBtn = e.target.closest(selectors.sendButton);
    if (sendBtn) {
      incrementUsage();
    }
  });

  document.addEventListener('keydown', (e) => {
    const isTextarea = e.target.matches(selectors.textarea);
    if (isTextarea && e.key === 'Enter' && !e.shiftKey) {
      incrementUsage();
    }
  });
}

/* ==========================================
   F. gemini.google.com/usage 연동 및 드래그 앤 드롭 플로팅 사용량 위젯
   ========================================== */
let globalRefreshUsageFn = null;

let globalRefreshUsageWidgetUI = null;

// parseUsageText function is now loaded from libs/usage-parser.js

function extractUsageFromDOM() {
  try {
    let fullText = '';
    if (document.body) {
      const clone = document.body.cloneNode(true);
      const geminiElements = clone.querySelectorAll("[id^='gemini-']");
      geminiElements.forEach((el) => el.remove());
      fullText = clone.innerText || clone.textContent || '';
    }
    if (!fullText) return null;

    // 현재 화면 DOM에서 텍스트가 정상적인 사용량 한도 페이지인지 판별
    const hasUsageIndicator =
      fullText.includes('사용량 한도') ||
      fullText.includes('Usage limits') ||
      fullText.includes('현재 사용량') ||
      fullText.includes('주간 한도');
    if (!hasUsageIndicator) return null;

    const usageInfo = parseUsageText(fullText, {
      current: '14%',
      weekly: '3%',
      currentReset: t('defaultResetToday'),
      weeklyReset: t('defaultResetWeekly'),
    });

    if (usageInfo) {
      safeStorageLocalSet({ usageFetchedData: usageInfo });
      return usageInfo;
    }
  } catch (e) {
    console.error('extractUsageFromDOM error:', e);
  }
  return null;
}

function fetchGeminiUsage(callback, forceFetch = false) {
  // 0. 스토리지에 저장되어 있던 소중한 유효 최신 데이터를 먼저 불러옴 (1% 튕김 원천 방지!)
  safeStorageLocalGet(['usageFetchedData'], (storageRes) => {
    const savedData = storageRes.usageFetchedData || {
      current: '14%',
      weekly: '3%',
      currentReset: t('defaultResetToday'),
      weeklyReset: t('defaultResetWeekly'),
    };

    // 1. 강제 동기화가 아니며 현재 화면 DOM에 사용량이 그려져 있는 경우 최우선 추출
    const liveDomInfo = extractUsageFromDOM();
    if (liveDomInfo && !forceFetch) {
      if (callback) callback(liveDomInfo);
      return;
    }

    // 2. 강제 동기화가 아니면 기존 저장값을 즉시 반환하여 UI 깜빡임 방지
    if (!forceFetch && callback) {
      callback(savedData);
    }

    // 3. 지연 렌더링 대기 (지연 패치 - forceFetch가 아닐 때만 보정 기동)
    if (!forceFetch) {
      setTimeout(() => {
        const retryDomInfo = extractUsageFromDOM();
        if (retryDomInfo && typeof globalRefreshUsageWidgetUI === 'function') {
          globalRefreshUsageWidgetUI(retryDomInfo);
        }
      }, 1200);
    }

    // 4. 백그라운드 서비스 워커에 동기화 요청 위임
    if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
      chrome.runtime.sendMessage({ action: 'requestFetchUsage' });
    }
  });
}

function setupUsageFloatingWidget() {
  let widget = document.getElementById('gemini-usage-widget');
  if (widget) return;

  widget = document.createElement('div');
  widget.id = 'gemini-usage-widget';
  widget.innerHTML = `
    <!-- Header -->
    <div class="gemini-usage-header">
      <!-- Compact View Body -->
      <div class="gemini-usage-compact-body">
        <div class="gemini-usage-item">Current: <span class="val" id="gemini-usage-current-compact">1%</span></div>
        <div class="gemini-usage-item">Weekly: <span class="val" id="gemini-usage-weekly-compact">3%</span></div>
      </div>

      <!-- Actions -->
      <div class="gemini-usage-actions">
        <button class="gemini-usage-btn" id="gemini-usage-refresh-btn" title="${t('usageRefreshTitle')}">
          <svg viewBox="0 0 24 24"><path d="M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/></svg>
        </button>
        <button class="gemini-usage-btn" id="gemini-usage-toggle-btn" title="${t('usageToggleTitle')}">
          <svg viewBox="0 0 24 24" id="gemini-usage-toggle-icon"><path d="M12 16l6-6-1.41-1.41L12 13.17 7.41 8.59 6 10z"/></svg>
        </button>
        <button class="gemini-usage-btn" id="gemini-usage-close-btn" title="${t('usageCloseTitle')}">
          <svg viewBox="0 0 24 24"><path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/></svg>
        </button>
      </div>
    </div>

    <!-- Expanded View Body (Detailed View) -->
    <div class="gemini-usage-expanded-body">
      <div class="gemini-usage-divider"></div>
      
      <!-- Current Usage Section -->
      <div class="gemini-usage-section">
        <div class="gemini-usage-row-top">
          <span class="gemini-usage-label">Current Usage</span>
          <span class="gemini-usage-reset-time" id="gemini-usage-current-reset">${t('defaultResetToday')}</span>
        </div>
        <div class="gemini-usage-row-bottom">
          <div class="gemini-usage-progress-bar">
            <div class="gemini-usage-progress-fill" id="gemini-usage-current-bar" style="transform: scaleX(0.01);"></div>
          </div>
          <span class="gemini-usage-percent-text" id="gemini-usage-current-expanded">1%</span>
        </div>
      </div>

      <!-- Weekly Limit Section -->
      <div class="gemini-usage-section">
        <div class="gemini-usage-row-top">
          <span class="gemini-usage-label">Weekly Limit</span>
          <span class="gemini-usage-reset-time" id="gemini-usage-weekly-reset">${t('defaultResetWeekly')}</span>
        </div>
        <div class="gemini-usage-row-bottom">
          <div class="gemini-usage-progress-bar">
            <div class="gemini-usage-progress-fill" id="gemini-usage-weekly-bar" style="transform: scaleX(0.03);"></div>
          </div>
          <span class="gemini-usage-percent-text" id="gemini-usage-weekly-expanded">3%</span>
        </div>
      </div>

      <!-- Footer Collapse Button -->
      <div class="gemini-usage-footer">
        <button class="gemini-usage-footer-btn" id="gemini-usage-footer-toggle-btn" title="${t('usageCollapseTitle')}">
          <svg viewBox="0 0 24 24" style="width:16px;height:16px;fill:currentColor;"><path d="M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z"/></svg>
        </button>
      </div>
    </div>
  `;

  document.body.appendChild(widget);

  // 저장된 위치 및 확장 모드 복원
  safeStorageLocalGet(['usageWidgetPos', 'usageFetchedData'], (res) => {
    const pos = res.usageWidgetPos || { top: '20px', left: 'calc(50% - 130px)', isExpanded: false };
    widget.style.top = pos.top || '20px';
    widget.style.left = pos.left || 'calc(50% - 130px)';

    if (pos.isExpanded) {
      widget.classList.add('expanded');
      updateToggleIcons(true);
    } else {
      widget.classList.remove('expanded');
      updateToggleIcons(false);
    }

    if (res.usageFetchedData) {
      updateUsageUI(res.usageFetchedData);
    }
  });

  // 테마 설정 (시스템 / 다크 / 라이트) 로드 및 동기화
  function updateWidgetTheme(themeSetting) {
    let effectiveTheme = themeSetting;
    if (themeSetting === 'system') {
      effectiveTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    widget.setAttribute('data-theme', effectiveTheme);
  }

  safeStorageLocalGet(['themeSetting'], (res) => {
    updateWidgetTheme(res.themeSetting || 'system');
  });

  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local') {
        if (changes.themeSetting) {
          updateWidgetTheme(changes.themeSetting.newValue);
        }
        if (changes.usageFetchedData && changes.usageFetchedData.newValue) {
          updateUsageUI(changes.usageFetchedData.newValue);
        }
      }
    });
  }

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    safeStorageLocalGet(['themeSetting'], (res) => {
      if ((res.themeSetting || 'system') === 'system') {
        updateWidgetTheme('system');
      }
    });
  });

  globalRefreshUsageFn = refreshUsageData;
  globalRefreshUsageWidgetUI = updateUsageUI;

  // 초기 로드 시 동기화 (이후로는 새로고침 버튼 또는 프롬프트 전송 시에만 갱신)
  refreshUsageData();

  // 1. 드래그 앤 드롭 핸들러
  let isDragging = false;
  let offsetX = 0;
  let offsetY = 0;

  widget.addEventListener('mousedown', (e) => {
    if (e.target.closest('.gemini-usage-btn') || e.target.closest('.gemini-usage-footer-btn'))
      return;

    isDragging = true;
    widget.classList.add('gemini-widget-dragging');

    const rect = widget.getBoundingClientRect();
    offsetX = e.clientX - rect.left;
    offsetY = e.clientY - rect.top;

    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (!isDragging) return;

    let newLeft = e.clientX - offsetX;
    let newTop = e.clientY - offsetY;

    const maxLeft = window.innerWidth - widget.offsetWidth;
    const maxTop = window.innerHeight - widget.offsetHeight;

    newLeft = Math.max(10, Math.min(maxLeft - 10, newLeft));
    newTop = Math.max(10, Math.min(maxTop - 10, newTop));

    widget.style.left = `${newLeft}px`;
    widget.style.top = `${newTop}px`;
  });

  document.addEventListener('mouseup', () => {
    if (!isDragging) return;
    isDragging = false;
    widget.classList.remove('gemini-widget-dragging');

    saveWidgetState();
  });

  // 2. 수동 동기화 버튼 (↻)
  const refreshBtn = document.getElementById('gemini-usage-refresh-btn');
  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => {
      refreshBtn.classList.add('spinning');
      if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.id) {
        chrome.runtime.sendMessage({ action: 'requestFetchUsage' }, () => {
          setTimeout(() => refreshBtn.classList.remove('spinning'), 1200);
        });
      } else {
        setTimeout(() => refreshBtn.classList.remove('spinning'), 1200);
      }
    });
  }

  // 3. 접기/펼치기 버튼 (헤더 버튼 & 하단 화살표)
  const toggleBtn = document.getElementById('gemini-usage-toggle-btn');
  const footerToggleBtn = document.getElementById('gemini-usage-footer-toggle-btn');

  function toggleExpandState() {
    const isExpanded = widget.classList.toggle('expanded');
    updateToggleIcons(isExpanded);
    saveWidgetState();
  }

  if (toggleBtn) toggleBtn.addEventListener('click', toggleExpandState);
  if (footerToggleBtn) footerToggleBtn.addEventListener('click', toggleExpandState);

  // 4. 닫기 버튼
  const closeBtn = document.getElementById('gemini-usage-close-btn');
  if (closeBtn) {
    closeBtn.addEventListener('click', () => {
      widget.classList.add('hidden');
    });
  }

  function updateToggleIcons(isExpanded) {
    const headerIcon = document.getElementById('gemini-usage-toggle-icon');
    if (!headerIcon) return;
    if (isExpanded) {
      // 펼쳐진 상태 -> 접기 화살표 (위쪽 화살표)
      headerIcon.innerHTML = `<path d="M12 8l-6 6 1.41 1.41L12 10.83l4.59 4.58L18 14z"/>`;
    } else {
      // 접힌 상태 -> 펼치기 화살표 (아래쪽 화살표)
      headerIcon.innerHTML = `<path d="M12 16l6-6-1.41-1.41L12 13.17 7.41 8.59 6 10z"/>`;
    }
  }

  function saveWidgetState() {
    safeStorageLocalGet(['usageWidgetPos'], (res) => {
      const currentPos = res.usageWidgetPos || {};
      currentPos.top = widget.style.top;
      currentPos.left = widget.style.left;
      currentPos.isExpanded = widget.classList.contains('expanded');
      safeStorageLocalSet({ usageWidgetPos: currentPos });
    });
  }

  function refreshUsageData(cb) {
    fetchGeminiUsage((data) => {
      updateUsageUI(data);
      if (cb) cb();
    });
  }

  function updateUsageUI(data) {
    if (!data) return;
    const compactCurrentEl = document.getElementById('gemini-usage-current-compact');
    const compactWeeklyEl = document.getElementById('gemini-usage-weekly-compact');

    const expandedCurrentEl = document.getElementById('gemini-usage-current-expanded');
    const expandedWeeklyEl = document.getElementById('gemini-usage-weekly-expanded');
    const currentBarEl = document.getElementById('gemini-usage-current-bar');
    const weeklyBarEl = document.getElementById('gemini-usage-weekly-bar');

    const currentResetEl = document.getElementById('gemini-usage-current-reset');
    const weeklyResetEl = document.getElementById('gemini-usage-weekly-reset');

    // Compact Mode UI
    if (compactCurrentEl && data.current) compactCurrentEl.innerText = data.current;
    if (compactWeeklyEl && data.weekly) compactWeeklyEl.innerText = data.weekly;

    // Expanded Mode UI
    if (expandedCurrentEl && data.current) expandedCurrentEl.innerText = data.current;
    if (expandedWeeklyEl && data.weekly) expandedWeeklyEl.innerText = data.weekly;

    if (currentResetEl && data.currentReset) currentResetEl.innerText = data.currentReset;
    if (weeklyResetEl && data.weeklyReset) weeklyResetEl.innerText = data.weeklyReset;

    // Progress Bar Fill Width
    if (currentBarEl && data.current) {
      const num = parseInt(data.current.replace('%', ''), 10) || 0;
      currentBarEl.style.transform = `scaleX(${Math.min(100, Math.max(0, num)) / 100})`;
    }
    if (weeklyBarEl && data.weekly) {
      const num = parseInt(data.weekly.replace('%', ''), 10) || 0;
      weeklyBarEl.style.transform = `scaleX(${Math.min(100, Math.max(0, num)) / 100})`;
    }
  }
}

/* ==========================================
   G. 대화창 너비(Width) 팝업 연동 수신기 (Popup Connected Chat Width Sync)
   ========================================== */
function setupChatWidthController() {
  // 웹 UI 화면 상에 남아있는 슬라이더 바 요소 제거 (팝업에서 통합 관리)
  const oldBar = document.getElementById('gemini-chat-width-bar');
  if (oldBar) oldBar.remove();

  function applyChatWidth(widthVal) {
    if (!widthVal) return;
    document.documentElement.style.setProperty('--gemini-chat-width', widthVal);
  }

  // 저장된 너비 로드 및 대화창에 적용
  safeStorageLocalGet(['customChatWidth'], (res) => {
    const savedWidth = res.customChatWidth || '960px';
    applyChatWidth(savedWidth);
  });

  // 팝업 창에서 대화창 너비 슬라이더 변경 시 실시간 수신 및 반영
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName === 'local' && changes.customChatWidth) {
        applyChatWidth(changes.customChatWidth.newValue);
      }
    });
  }
}

function getAllSidebarChats(assignedChatIds = []) {
  const assignedSet = new Set(assignedChatIds);
  const links = Array.from(
    document.querySelectorAll(
      "nav a[href*='/app/'], nav a[href*='/c/'], a[href*='/app/'], a[href*='/c/']",
    ),
  );
  const chatList = [];
  const visitedIds = new Set();

  links.forEach((link) => {
    const href = link.getAttribute('href') || link.href || '';
    const chatId = extractChatIdFromHref(href);
    if (chatId && !visitedIds.has(chatId) && !assignedSet.has(chatId)) {
      visitedIds.add(chatId);

      const titleEl =
        link.querySelector('.conversation-title, .title-text, div[title], span[title]') || link;
      let text = (titleEl.innerText || titleEl.textContent || '').trim();
      text = text.replace(/\n/g, ' ').split('  ')[0].trim();

      if (text && !text.includes('새 대화') && !text.includes('New chat')) {
        chatList.push({
          chatId: chatId,
          title: text,
        });
      }
    }
  });

  return chatList.slice(0, 100);
}

function performIframeUsageFetch(sendResponse) {
  console.log('[Content] Invisible iframe usage fetch initiated.');

  // 기존 수집 중인 iframe이 있다면 제거
  const oldIframe = document.getElementById('gemini-usage-loader-iframe');
  if (oldIframe) oldIframe.remove();

  const iframe = document.createElement('iframe');
  iframe.id = 'gemini-usage-loader-iframe';
  iframe.src = 'https://gemini.google.com/usage?hl=ko';
  iframe.style.cssText =
    'width:1px; height:1px; opacity:0; position:absolute; left:-9999px; top:-9999px; pointer-events:none; z-index:-9999;';

  let attempts = 0;
  const maxAttempts = 12; // 500ms * 12 = 6초 동안 대기
  let checkInterval = null;

  const cleanup = () => {
    if (checkInterval) clearInterval(checkInterval);
    if (iframe) iframe.remove();
    console.log('[Content] Invisible iframe cleaned up.');
  };

  iframe.onload = () => {
    console.log('[Content] Usage iframe loaded. Starting DOM check...');

    checkInterval = setInterval(() => {
      attempts++;
      try {
        const iframeDoc = iframe.contentDocument || iframe.contentWindow.document;
        if (!iframeDoc || !iframeDoc.body) {
          if (attempts >= maxAttempts) {
            cleanup();
            if (sendResponse)
              sendResponse({ status: 'error', error: 'Iframe body not accessible' });
            chrome.runtime.sendMessage({
              action: 'fetchFailed',
              error: 'Iframe body not accessible',
            });
          }
          return;
        }

        // 1. 클래스 기반 정밀 추출 시도
        const currentEl = iframeDoc.querySelector('.gxu-currently');
        const weeklyEl = iframeDoc.querySelector('.gxu-weekly');

        if (currentEl || weeklyEl) {
          console.log('[Content] Found usage elements in iframe DOM!');
          const currentVal = currentEl
            ? (currentEl.innerText || currentEl.textContent || '').trim()
            : '';
          const weeklyVal = weeklyEl
            ? (weeklyEl.innerText || weeklyEl.textContent || '').trim()
            : '';

          safeStorageLocalGet(['usageFetchedData'], (result) => {
            const savedData = result.usageFetchedData || {
              current: '14%',
              weekly: '3%',
              currentReset: t('defaultResetToday'),
              weeklyReset: t('defaultResetWeekly'),
            };

            const cleanNum = (str) => {
              const match = str.match(/(\d+)\s*%/);
              return match ? match[1] + '%' : str;
            };

            const parsed = {
              current: cleanNum(currentVal) || savedData.current,
              weekly: cleanNum(weeklyVal) || savedData.weekly,
              currentReset: savedData.currentReset,
              weeklyReset: savedData.weeklyReset,
              updatedAt: Date.now(),
            };

            // 리셋 시간 파싱을 위해 텍스트 기반 파싱도 병행
            const fullText = iframeDoc.body.innerText || iframeDoc.body.textContent || '';
            const textParsed = parseUsageText(fullText, parsed);
            const finalData = textParsed || parsed;

            console.log('[Content] Custom parsed usage data via iframe:', finalData);
            safeStorageLocalSet({ usageFetchedData: finalData });
            chrome.runtime.sendMessage({ action: 'fetchCompleted', data: finalData });
            if (sendResponse) sendResponse({ status: 'success', data: finalData });
            cleanup();
          });
          return;
        }

        // 2. 텍스트 기반 Fallback 파싱 시도 (클래스가 없는 동적 상황)
        const fullText = iframeDoc.body.innerText || iframeDoc.body.textContent || '';
        if (
          fullText &&
          (fullText.includes('현재 사용량') ||
            fullText.includes('사용량 한도') ||
            fullText.includes('주간 한도') ||
            fullText.includes('Usage limits'))
        ) {
          console.log('[Content] Usage text detected in iframe, running parser...');

          safeStorageLocalGet(['usageFetchedData'], (result) => {
            const savedData = result.usageFetchedData || {
              current: '14%',
              weekly: '3%',
              currentReset: t('defaultResetToday'),
              weeklyReset: t('defaultResetWeekly'),
            };

            const parsed = parseUsageText(fullText, savedData);
            if (parsed) {
              console.log('[Content] Text parser completed via iframe:', parsed);
              safeStorageLocalSet({ usageFetchedData: parsed });
              chrome.runtime.sendMessage({ action: 'fetchCompleted', data: parsed });
              if (sendResponse) sendResponse({ status: 'success', data: parsed });
              cleanup();
            } else {
              if (attempts >= maxAttempts) {
                console.error('[Content] Text parsing failed after loading.');
                if (sendResponse) sendResponse({ status: 'error', error: 'Parsing failed' });
                chrome.runtime.sendMessage({ action: 'fetchFailed', error: 'Parsing failed' });
                cleanup();
              }
            }
          });
          return;
        }

        // 최대 시도 횟수 초과 시 에러 처리
        if (attempts >= maxAttempts) {
          console.error('[Content] Usage elements not found in iframe within timeout.');
          if (sendResponse)
            sendResponse({ status: 'error', error: 'Timeout waiting for usage elements' });
          chrome.runtime.sendMessage({
            action: 'fetchFailed',
            error: 'Timeout waiting for usage elements',
          });
          cleanup();
        }
      } catch (err) {
        console.error('[Content] Error reading usage iframe content:', err);
        if (attempts >= maxAttempts) {
          if (sendResponse) sendResponse({ status: 'error', error: err.message });
          chrome.runtime.sendMessage({ action: 'fetchFailed', error: err.message });
          cleanup();
        }
      }
    }, 500);
  };

  document.body.appendChild(iframe);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'refreshSelectors') {
    init();
    sendResponse({ status: 'refreshed' });
  } else if (message.action === 'refreshUsage') {
    fetchGeminiUsage((info) => {
      sendResponse({ status: 'success', data: info });
    }, true);
    return true;
  } else if (message.action === 'requestIframeUsageFetch') {
    performIframeUsageFetch(sendResponse);
    return true;
  } else if (message.action === 'scrapeUsageDirectly') {
    performDirectUsageScrape(sendResponse);
    return true;
  } else if (message.action === 'getSidebarChats') {
    const assignedIds = message.assignedChatIds || [];
    const chats = getAllSidebarChats(assignedIds);
    sendResponse({ status: 'success', chats: chats });
    return true;
  }
});

// 초기 실행
init();

/**
 * 탭 내부의 DOM에서 직접 사용량 정보를 긁어서 백그라운드 서비스 워커로 전송합니다.
 */
function performDirectUsageScrape(sendResponse) {
  console.log('[Content] Direct DOM usage scrape initiated.');
  let attempts = 0;
  const maxAttempts = 15; // 200ms * 15 = 3초 동안 렌더링 폴링

  const checkInterval = setInterval(() => {
    attempts++;
    try {
      const currentEl = document.querySelector('.gxu-currently');
      const weeklyEl = document.querySelector('.gxu-weekly');
      const fullText = document.body
        ? document.body.innerText || document.body.textContent || ''
        : '';

      // 사용량 지표 엘리먼트 혹은 특정 텍스트 키워드가 확인되면 파싱 진행
      if (
        currentEl ||
        weeklyEl ||
        fullText.includes('현재 사용량') ||
        fullText.includes('사용량 한도') ||
        fullText.includes('주간 한도') ||
        fullText.includes('Usage limits')
      ) {
        clearInterval(checkInterval);

        const currentVal = currentEl
          ? (currentEl.innerText || currentEl.textContent || '').trim()
          : '';
        const weeklyVal = weeklyEl ? (weeklyEl.innerText || weeklyEl.textContent || '').trim() : '';

        safeStorageLocalGet(['usageFetchedData'], (result) => {
          const savedData = result.usageFetchedData || {
            current: '14%',
            weekly: '3%',
            currentReset: t('defaultResetToday'),
            weeklyReset: t('defaultResetWeekly'),
          };

          const cleanNum = (str) => {
            const match = str.match(/(\d+)\s*%/);
            return match ? match[1] + '%' : str;
          };

          const parsed = {
            current: cleanNum(currentVal) || savedData.current,
            weekly: cleanNum(weeklyVal) || savedData.weekly,
            currentReset: savedData.currentReset,
            weeklyReset: savedData.weeklyReset,
            updatedAt: Date.now(),
          };

          const textParsed = parseUsageText(fullText, parsed);
          const finalData = textParsed || parsed;

          console.log('[Content] Direct parsed usage data:', finalData);

          // 로컬 스토리지 업데이트 및 메시지 전송
          safeStorageLocalSet({ usageFetchedData: finalData });

          if (sendResponse) {
            sendResponse({ status: 'success', data: finalData });
          }
          chrome.runtime.sendMessage({ action: 'usageScraped', data: finalData });
        });
      } else {
        if (attempts >= maxAttempts) {
          clearInterval(checkInterval);
          console.error('[Content] Direct usage elements not found in DOM within timeout.');
          if (sendResponse)
            sendResponse({ status: 'error', error: 'Timeout waiting for usage elements' });
          chrome.runtime.sendMessage({
            action: 'usageScrapeFailed',
            error: 'Timeout waiting for usage elements',
          });
        }
      }
    } catch (err) {
      clearInterval(checkInterval);
      console.error('[Content] Direct usage scrape error:', err);
      if (sendResponse) sendResponse({ status: 'error', error: err.message });
      chrome.runtime.sendMessage({ action: 'usageScrapeFailed', error: err.message });
    }
  }, 200);
}

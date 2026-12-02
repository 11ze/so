// 配置由服务端经 template.html 的 JSON 数据岛注入
const CONFIG = JSON.parse(document.getElementById('client-config').textContent);

// 搜索历史：v2 存 { q, at }，旧版字符串数组在首次读取时迁移
const SEARCH_HISTORY_KEY = 'search_history_v2';
const LEGACY_HISTORY_KEY = 'search_history';
const RECENT_SITES_KEY = 'so_recent_sites_v2';
const LEGACY_RECENT_SITES_KEY = 'so_recent_sites';
const RECENT_SITES_LIMIT = 4;
const SEARCH_INPUT_ID = 'searchInput';
const MOBILE_REGEX = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini/i;

function isMobileDevice() {
  return MOBILE_REGEX.test(navigator.userAgent);
}

function normalizeHistoryItem(item) {
  if (typeof item === 'string') {
    return item.length > 0 && item.length <= CONFIG.maxQueryLength ? { q: item, at: 0 } : null;
  }
  if (!item || typeof item !== 'object') return null;
  const q = typeof item.q === 'string' ? item.q : '';
  if (!q || q.length > CONFIG.maxQueryLength) return null;
  return { q, at: Number.isFinite(item.at) ? item.at : 0 };
}

function normalizeHistoryList(items) {
  return items.map(normalizeHistoryItem).filter(Boolean).slice(0, CONFIG.maxHistoryItems);
}

// 读 JSON 数组；null 表示没有可用的数组（不存在、损坏或不是数组）
function parseStoredArray(raw) {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// 读取搜索历史；旧数据按字符串迁移成 at:0，归入「更早」
function getSearchHistory() {
  try {
    const stored = parseStoredArray(localStorage.getItem(SEARCH_HISTORY_KEY));
    if (stored) return normalizeHistoryList(stored);

    const legacy = parseStoredArray(localStorage.getItem(LEGACY_HISTORY_KEY));
    if (!legacy) return [];

    const migrated = normalizeHistoryList(legacy);
    try {
      localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(migrated));
      localStorage.removeItem(LEGACY_HISTORY_KEY);
    } catch (e) {
      console.error('Failed to migrate search history:', e);
    }
    return migrated;
  } catch (e) {
    console.error('Failed to read search history:', e);
    try {
      localStorage.removeItem(SEARCH_HISTORY_KEY);
      localStorage.removeItem(LEGACY_HISTORY_KEY);
    } catch (cleanupError) {
      console.error('Failed to clear corrupted history:', cleanupError);
    }
    return [];
  }
}

function writeHistory(history) {
  try {
    localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history));
  } catch (e) {
    console.error('Failed to save search history:', e);
    if (e.name === 'QuotaExceededError' && history.length > 1) {
      try {
        localStorage.setItem(SEARCH_HISTORY_KEY, JSON.stringify(history.slice(0, Math.floor(history.length / 2))));
      } catch (retryError) {
        console.error('Failed to save reduced history:', retryError);
      }
    }
  }
}

// 保存搜索历史（调用方保证传入 trim 过的非空字符串）
function saveSearchHistory(query) {
  const history = getSearchHistory().filter(item => item.q !== query);
  history.unshift({ q: query, at: Date.now() });
  writeHistory(history.slice(0, CONFIG.maxHistoryItems));
}

function deleteSearchHistoryItem(query) {
  writeHistory(getSearchHistory().filter(item => item.q !== query));
  renderHistoryDropdown();
}

function clearSearchHistory() {
  try {
    localStorage.removeItem(SEARCH_HISTORY_KEY);
    localStorage.removeItem(LEGACY_HISTORY_KEY);
  } catch (e) {
    console.error('Failed to clear search history:', e);
  }
}

// 最近使用：存稳定 id；旧版按名字存的记录在读取时迁移
function getSiteIndex() {
  const sites = CONFIG.sites || [];
  return {
    sites,
    byKey: new Map(sites.map(site => [site.key, site])),
    byName: new Map(sites.map(site => [site.name, site])),
  };
}

function getRecentSiteKeys() {
  try {
    const { byKey, byName } = getSiteIndex();
    let values = parseStoredArray(localStorage.getItem(RECENT_SITES_KEY));
    const needsMigration = !values;
    if (needsMigration) values = parseStoredArray(localStorage.getItem(LEGACY_RECENT_SITES_KEY));
    if (!values) return [];

    const keys = [];
    for (const value of values) {
      if (typeof value !== 'string') continue;
      const site = byKey.get(value) || byName.get(value);
      if (!site || keys.includes(site.key)) continue;
      keys.push(site.key);
      if (keys.length >= RECENT_SITES_LIMIT) break;
    }

    if (needsMigration) {
      try {
        localStorage.setItem(RECENT_SITES_KEY, JSON.stringify(keys));
        localStorage.removeItem(LEGACY_RECENT_SITES_KEY);
      } catch (e) {
        console.error('Failed to migrate recent sites:', e);
      }
    }

    return keys;
  } catch (e) {
    console.error('Failed to read recent sites:', e);
    return [];
  }
}

function rememberSite(key) {
  const { byKey } = getSiteIndex();
  if (typeof key !== 'string' || !byKey.has(key)) return;

  const next = [key, ...getRecentSiteKeys().filter(item => item !== key)].slice(0, RECENT_SITES_LIMIT);
  try {
    localStorage.setItem(RECENT_SITES_KEY, JSON.stringify(next));
  } catch (e) {
    console.error('Failed to save recent sites:', e);
  }
}

function buildSiteLink(site, query) {
  const link = document.createElement('a');
  link.className = 'site';
  link.dataset.site = site.key;

  if (query !== null) {
    link.href = site.url.replace('%s', encodeURIComponent(query));
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  } else {
    link.setAttribute('aria-disabled', 'true');
  }

  const icon = document.createElement('img');
  icon.className = 'site-icon';
  icon.alt = '';
  icon.loading = 'lazy';
  icon.referrerPolicy = 'no-referrer';
  if (site.icon) {
    icon.src = site.icon;
    icon.addEventListener('error', () => icon.classList.add('error'));
  } else {
    icon.classList.add('error');
  }

  const label = document.createElement('span');
  label.className = 'site-name';
  label.textContent = site.name;

  link.appendChild(icon);
  link.appendChild(label);
  return link;
}

function renderRecentSites() {
  const row = document.getElementById('recentSites');
  const list = document.getElementById('recentSitesList');
  if (!row || !list) return;

  const keys = getRecentSiteKeys();
  list.innerHTML = '';
  if (keys.length === 0) {
    row.hidden = true;
    return;
  }

  const container = document.querySelector('.container');
  const input = document.getElementById(SEARCH_INPUT_ID);
  const query = input ? input.value.trim() : '';
  const active = Boolean(container) && !container.classList.contains('is-locked') && query !== '';
  const { byKey } = getSiteIndex();

  for (const key of keys) {
    const site = byKey.get(key);
    if (!site) continue;
    list.appendChild(buildSiteLink(site, active ? query : null));
  }

  row.hidden = list.children.length === 0;
}

// 清空历史是破坏性操作：第一次点改成“确认清空”，3 秒后复位
let clearHistoryArmed = false;
let clearHistoryTimer = null;

function resetClearHistory() {
  clearHistoryArmed = false;
  clearTimeout(clearHistoryTimer);
  const btn = document.getElementById('clearHistoryBtn');
  if (btn) {
    btn.textContent = '清空';
    btn.setAttribute('aria-label', '清空搜索历史');
  }
}

function createHistoryItem(item) {
  const itemDiv = document.createElement('div');
  itemDiv.className = 'history-item';
  itemDiv.dataset.query = encodeURIComponent(item.q);

  const queryBtn = document.createElement('button');
  queryBtn.type = 'button';
  queryBtn.className = 'history-query';
  queryBtn.dataset.query = encodeURIComponent(item.q);

  const textSpan = document.createElement('span');
  textSpan.className = 'history-item-text';
  textSpan.textContent = item.q;
  queryBtn.appendChild(textSpan);

  const deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'history-item-delete';
  const deleteIcon = document.createElement('span');
  deleteIcon.className = 'close-symbol';
  deleteIcon.setAttribute('aria-hidden', 'true');
  deleteBtn.appendChild(deleteIcon);
  deleteBtn.dataset.query = encodeURIComponent(item.q);
  deleteBtn.setAttribute('aria-label', `删除历史记录：${item.q}`);
  deleteBtn.title = `删除历史记录：${item.q}`;

  itemDiv.appendChild(queryBtn);
  itemDiv.appendChild(deleteBtn);
  return itemDiv;
}

// 渲染搜索历史下拉框：按今天 / 更早分组
function renderHistoryDropdown() {
  const historyList = document.getElementById('historyList');
  if (!historyList) return;

  const history = getSearchHistory();
  const clearBtn = document.getElementById('clearHistoryBtn');
  if (clearBtn) clearBtn.hidden = history.length === 0;

  historyList.innerHTML = '';
  if (history.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'history-empty';
    empty.textContent = '暂无搜索历史';
    historyList.appendChild(empty);
    return;
  }

  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);
  const today = [];
  const earlier = [];
  for (const item of history) {
    (item.at >= todayStart.getTime() ? today : earlier).push(item);
  }

  for (const [label, items] of [['今天', today], ['更早', earlier]]) {
    if (items.length === 0) continue;
    const day = document.createElement('div');
    day.className = 'history-day';
    day.textContent = label;
    historyList.appendChild(day);
    for (const item of items) historyList.appendChild(createHistoryItem(item));
  }
}

// 显示搜索历史下拉框
function showHistoryDropdown() {
  const dropdown = document.getElementById('historyDropdown');
  const btn = document.getElementById('historyDropdownBtn');
  const scrim = document.getElementById('historyScrim');

  if (!dropdown || !btn) return;

  renderHistoryDropdown();
  resetClearHistory();
  dropdown.classList.add('show');
  btn.classList.add('active');
  btn.setAttribute('aria-expanded', 'true');
  if (scrim) scrim.classList.add('show');
  document.body.classList.add('sheet-open');
}

// 隐藏搜索历史下拉框
function hideHistoryDropdown() {
  const dropdown = document.getElementById('historyDropdown');
  const btn = document.getElementById('historyDropdownBtn');
  const scrim = document.getElementById('historyScrim');

  if (!dropdown || !btn) return;

  resetClearHistory();
  dropdown.classList.remove('show');
  btn.classList.remove('active');
  btn.setAttribute('aria-expanded', 'false');
  if (scrim) scrim.classList.remove('show');
  document.body.classList.remove('sheet-open');
}

function toggleHistoryDropdown() {
  const dropdown = document.getElementById('historyDropdown');
  if (!dropdown) return;

  if (dropdown.classList.contains('show')) {
    hideHistoryDropdown();
  } else {
    showHistoryDropdown();
  }
}

// 错误提示挂在搜索框下方：换文案时一起切换边框和显示状态
function setSearchError(message) {
  const container = document.querySelector('.search-container');
  const error = document.getElementById('error');
  const text = error ? error.querySelector('.error-text') : null;
  if (!container || !error) return;
  if (text) text.textContent = message;
  error.classList.toggle('show', Boolean(message));
  container.classList.toggle('has-error', Boolean(message));
}

// 检测客户端类型并设置合适的placeholder
function getClientSpecificPlaceholder() {
  if (isMobileDevice()) {
    return '搜索关键词';
  }
  return '输入关键词，回车';
}

// 设置合适的placeholder并聚焦搜索框
document.addEventListener('DOMContentLoaded', function () {
  const searchInput = document.getElementById(SEARCH_INPUT_ID);
  if (searchInput) {
    searchInput.placeholder = getClientSpecificPlaceholder();

    if (!isMobileDevice()) {
      searchInput.focus();
      if (searchInput.value) {
        searchInput.setSelectionRange(searchInput.value.length, searchInput.value.length);
      }
    }

    toggleClearButton();
    syncCurrentSearch();
    renderRecentSites();

    searchInput.addEventListener('input', function () {
      toggleClearButton();
      syncCurrentSearch();
      setSearchError('');
    });

    const historyBtn = document.getElementById('historyDropdownBtn');
    if (historyBtn) {
      historyBtn.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        toggleHistoryDropdown();
      });
    }

    const scrim = document.getElementById('historyScrim');
    if (scrim) {
      scrim.addEventListener('click', function () {
        hideHistoryDropdown();
      });
    }

    // 点击页面其他地方关闭历史下拉框
    document.addEventListener('click', function (e) {
      const dropdown = document.getElementById('historyDropdown');
      const btn = document.getElementById('historyDropdownBtn');
      if (!dropdown || !btn) return;
      if (!dropdown.contains(e.target) && e.target !== btn) {
        hideHistoryDropdown();
      }
    });

    // 点任意可用站点就记一条最近使用，供下次打开时置顶
    document.addEventListener('click', function (e) {
      const link = e.target.closest('a.site[href]');
      if (link && link.dataset.site) {
        rememberSite(link.dataset.site);
        // 新标签打开后再补这一行，避免下一次搜索时才突然把索引顶下去
        setTimeout(renderRecentSites, 0);
      }
    });

    const historyList = document.getElementById('historyList');
    if (historyList) {
      historyList.addEventListener('click', function (e) {
        const deleteBtn = e.target.closest('.history-item-delete');
        const historyItem = e.target.closest('.history-item');

        if (deleteBtn) {
          e.stopPropagation();
          deleteSearchHistoryItem(decodeURIComponent(deleteBtn.dataset.query));
          document.getElementById('historyDropdownBtn').focus();
        } else if (historyItem) {
          const query = decodeURIComponent(historyItem.dataset.query);
          searchInput.value = query;
          toggleClearButton();
          hideHistoryDropdown();
          performSearch();
        }
      });
    }

    const clearHistoryBtn = document.getElementById('clearHistoryBtn');
    if (clearHistoryBtn) {
      clearHistoryBtn.addEventListener('click', function () {
        if (!clearHistoryArmed) {
          clearHistoryArmed = true;
          this.textContent = '确认清空';
          this.setAttribute('aria-label', '确认清空搜索历史');
          clearHistoryTimer = setTimeout(resetClearHistory, 3000);
          return;
        }

        resetClearHistory();
        clearSearchHistory();
        renderHistoryDropdown();
        document.getElementById('historyDropdownBtn').focus();
      });
    }

    // 页面加载时，如果搜索框有内容，将其添加到搜索历史
    if (searchInput.value.trim() !== '') {
      saveSearchHistory(searchInput.value.trim());
    }
  }
});

// 全局快捷键监听器
document.addEventListener('keydown', function (e) {
  if (e.key === '/' && document.activeElement.id !== SEARCH_INPUT_ID) {
    e.preventDefault();
    document.getElementById(SEARCH_INPUT_ID).focus();
  }

  if (e.key === 'Escape') {
    const dropdown = document.getElementById('historyDropdown');
    const trigger = document.getElementById('historyDropdownBtn');

    if (dropdown && dropdown.classList.contains('show')) {
      e.preventDefault();
      hideHistoryDropdown();
      if (trigger) trigger.focus();
    }
  }
});

document.getElementById(SEARCH_INPUT_ID).addEventListener('keydown', function (e) {
  if (e.key === 'Enter') {
    e.preventDefault();
    performSearch();
  }
});

document.getElementById('clearButton').addEventListener('click', function () {
  clearSearch();
});

// 首页状态：入口保持在原位但锁上，页面布局与搜索后完全一致
function renderEmptyState() {
  hideHistoryDropdown();

  const searchInput = document.getElementById(SEARCH_INPUT_ID);
  if (searchInput) searchInput.value = '';

  setSearchError('');

  const currentSearchDisplay = document.getElementById('currentSearchDisplay');
  if (currentSearchDisplay) {
    currentSearchDisplay.style.display = 'none';
    const keywordEl = currentSearchDisplay.querySelector('.current-search-keyword');
    if (keywordEl) keywordEl.textContent = '';
  }

  const buttonContainer = document.querySelector('.button-container');
  if (buttonContainer) {
    for (const link of buttonContainer.querySelectorAll('a.site[href]')) {
      link.removeAttribute('href');
      link.removeAttribute('target');
      link.removeAttribute('rel');
      link.setAttribute('aria-disabled', 'true');
    }
  }

  const container = document.querySelector('.container');
  if (container) container.classList.add('is-locked');

  document.title = CONFIG.title;
  toggleClearButton();
  // 空态也保留禁用的最近行：从结果页清空时入口不上下跳（有意偏离 Main 画板）
  renderRecentSites();
}

function clearSearch() {
  const searchInput = document.getElementById(SEARCH_INPUT_ID);

  renderEmptyState();
  if (searchInput) searchInput.focus();

  if (window.location.search) {
    window.history.replaceState(null, '', '/');
  }
}

// 输入值等于已提交值时不重复显示当前搜索；编辑后才出现，说明结果对应哪个词
function syncCurrentSearch() {
  const display = document.getElementById('currentSearchDisplay');
  const input = document.getElementById(SEARCH_INPUT_ID);
  if (!display || !input) return;

  const keywordEl = display.querySelector('.current-search-keyword');
  const keyword = keywordEl ? keywordEl.textContent.trim() : '';
  display.style.display = keyword && input.value.trim() !== keyword ? 'flex' : 'none';
}

function toggleClearButton() {
  const searchInput = document.getElementById(SEARCH_INPUT_ID);
  const clearButton = document.getElementById('clearButton');

  if (!searchInput || !clearButton) return;

  clearButton.classList.toggle('show', searchInput.value.trim() !== '');
}

function performSearch() {
  const searchInput = document.getElementById(SEARCH_INPUT_ID);
  if (!searchInput) return;

  navigateSearch(searchInput.value, { push: true });
}

// 换页只取服务端渲染好的同一份页面，替换结果区，地址栏用 pushState 同步。
// 校验与渲染仍只在服务端发生，客户端不复制规则（见 docs/adr/0001）
let pendingSearch = null;

const PAGE_SELECTORS = ['#currentSearchDisplay', '.button-container', '#error'];

function applySearchPage(doc) {
  const searchInput = document.getElementById(SEARCH_INPUT_ID);
  const serverInput = doc.getElementById(SEARCH_INPUT_ID);
  const pairs = PAGE_SELECTORS.map(selector => [document.querySelector(selector), doc.querySelector(selector)]);

  if (!searchInput || !serverInput || pairs.some(([current, incoming]) => !current || !incoming)) return false;

  for (const [current, incoming] of pairs) current.replaceWith(incoming);

  document.title = doc.title;
  searchInput.value = serverInput.value;
  toggleClearButton();
  syncCurrentSearch();

  const container = document.querySelector('.container');
  const serverContainer = doc.querySelector('.container');
  if (container) {
    container.classList.toggle('is-locked', Boolean(serverContainer && serverContainer.classList.contains('is-locked')));
  }

  const searchContainer = document.querySelector('.search-container');
  const serverSearchContainer = doc.querySelector('.search-container');
  if (searchContainer) {
    searchContainer.classList.toggle(
      'has-error',
      Boolean(serverSearchContainer && serverSearchContainer.classList.contains('has-error'))
    );
  }

  renderRecentSites();

  if (!isMobileDevice()) searchInput.focus();
  return true;
}

async function navigateSearch(query, { push }) {
  query = query.trim();
  if (!query) return;

  const url = '/?q=' + encodeURIComponent(query);

  if (pendingSearch) pendingSearch.abort();
  const controller = new AbortController();
  pendingSearch = controller;

  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error('HTTP ' + response.status);

    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    if (!applySearchPage(doc)) throw new Error('页面结构与客户端约定不一致');

    const target = new URL(url, window.location.href);
    if (push && target.href !== window.location.href) {
      window.history.pushState(null, '', target.href);
    }

    hideHistoryDropdown();

    const serverInput = doc.getElementById(SEARCH_INPUT_ID);
    const keyword = serverInput ? serverInput.value.trim() : '';
    if (push && keyword) saveSearchHistory(keyword);
  } catch (error) {
    if (error.name === 'AbortError') return;

    // 离线、Worker 出错、结构变更时不让点击没反应：退回整页导航
    window.location.assign(url);
  } finally {
    if (pendingSearch === controller) pendingSearch = null;
  }
}

// 前进后退以地址栏里的 q 为准，空 q 回到首页
window.addEventListener('popstate', function () {
  const query = new URLSearchParams(window.location.search).get('q') || '';

  if (query) {
    navigateSearch(query, { push: false });
  } else {
    renderEmptyState();
  }
});

// 脚本就在 body 末尾，DOM 已就绪：首屏先补最近行，避免加载后再跳一次
renderRecentSites();

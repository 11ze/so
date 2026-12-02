/**
 * 浏览器回归测试
 * 接缝：真实 Chrome 里的渲染页面与用户操作（空态、最近站点、历史分组、错误态、窄屏抽屉）。
 * 无 devDependencies：Node 内置 http/WebSocket 驱动本机 Chrome 的 CDP。
 * 需要 Node 22+（内置 WebSocket）和本机 Chrome；找不到默认路径时用 CHROME_PATH 指定。
 */

import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { access, mkdtemp, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import result from './result.js';
import { assert, testAsync, finish } from './utils/test-harness.js';

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    this.listeners = new Map();
    ws.addEventListener('message', event => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.id !== undefined) {
        const pending = this.pending.get(message.id);
        if (!pending) return;
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message || 'CDP 调用失败'));
        else pending.resolve(message.result || {});
        return;
      }
      if (!message.method) return;
      for (const listener of this.listeners.get(message.method) || []) {
        listener(message.params || {});
      }
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('连接 Chrome 超时')), 5000);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('连接 Chrome 失败'));
      }, { once: true });
    });
    return new Cdp(ws);
  }

  send(method, params = {}, timeout = 10000) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时: ${method}`));
      }, timeout);
      this.pending.set(id, {
        resolve: value => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: error => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method, listener) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(listener);
    return () => this.listeners.get(method)?.delete(listener);
  }

  waitFor(method, timeout = 10000) {
    return new Promise((resolve, reject) => {
      const off = this.on(method, params => {
        clearTimeout(timer);
        off();
        resolve(params);
      });
      const timer = setTimeout(() => {
        off();
        reject(new Error(`等待事件超时: ${method}`));
      }, timeout);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

async function findChrome() {
  for (const candidate of CHROME_CANDIDATES) {
    try {
      await access(candidate, constants.X_OK);
      return candidate;
    } catch {}
  }
  throw new Error('找不到 Chrome，请设置 CHROME_PATH 指向 Chrome 可执行文件');
}

async function launchChrome() {
  const chromePath = await findChrome();
  const userDataDir = await mkdtemp(join(tmpdir(), 'so-ui-'));
  const child = spawn(chromePath, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--blink-settings=imagesEnabled=false',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = '';
    const timer = setTimeout(() => reject(new Error(`Chrome 启动超时\n${stderr.slice(-500)}`)), 20000);
    const onData = chunk => {
      stderr += chunk.toString();
      const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (!match) return;
      clearTimeout(timer);
      child.stderr.off('data', onData);
      resolve(match[1]);
    };
    child.stderr.on('data', onData);
    child.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出（${code}）\n${stderr.slice(-500)}`));
    });
  });

  return { child, userDataDir, wsUrl };
}

async function stopChrome(child, userDataDir) {
  if (child && child.exitCode === null) {
    child.kill('SIGTERM');
    await Promise.race([once(child, 'exit'), sleep(3000)]);
    if (child.exitCode === null) {
      child.kill('SIGKILL');
      await Promise.race([once(child, 'exit'), sleep(1000)]);
    }
  }
  await rm(userDataDir, { recursive: true, force: true }).catch(() => {});
}

async function evaluate(cdp, expression) {
  const { result: value, exceptionDetails } = await cdp.send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (exceptionDetails) {
    throw new Error(exceptionDetails.exception?.description || exceptionDetails.text || '页面脚本异常');
  }
  return value.value;
}

async function waitForFunction(cdp, expression, timeout = 5000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    try {
      if (await evaluate(cdp, expression)) return;
    } catch (error) {
      if (!/Execution context was destroyed|Cannot find context|Inspected target navigated/i.test(error.message)) {
        throw error;
      }
    }
    await sleep(50);
  }
  throw new Error(`等待条件超时: ${expression}`);
}

async function setViewport(cdp, width, height, mobile = false) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
}

async function navigate(cdp, url) {
  const loaded = cdp.waitFor('Page.loadEventFired', 15000);
  await cdp.send('Page.navigate', { url });
  await loaded;
}

async function reload(cdp) {
  const loaded = cdp.waitFor('Page.loadEventFired', 15000);
  await cdp.send('Page.reload', { ignoreCache: true });
  await loaded;
}

async function startServer() {
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    if (url.pathname === '/favicon.ico') {
      response.writeHead(204);
      response.end();
      return;
    }
    const keyword = url.searchParams.get('q') || '';
    response.writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(result.fetch(keyword));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    server,
    base: `http://127.0.0.1:${server.address().port}`,
  };
}

async function openHistory(cdp) {
  await evaluate(cdp, `document.querySelector('#historyDropdownBtn').click()`);
  await waitForFunction(cdp, `document.querySelector('#historyDropdown').classList.contains('show')`);
}

async function main() {
  if (typeof WebSocket === 'undefined') {
    throw new Error('浏览器回归测试需要 Node 22+（内置 WebSocket）');
  }

  const pageErrors = [];
  let cdp;
  let chrome;
  let local;

  try {
    local = await startServer();
    chrome = await launchChrome();

    const browserUrl = new URL(chrome.wsUrl);
    const targets = await (await fetch(`http://${browserUrl.hostname}:${browserUrl.port}/json/list`)).json();
    const page = targets.find(target => target.type === 'page');
    if (!page) throw new Error('Chrome 没有可用的页面目标');

    cdp = await Cdp.connect(page.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', ({ exceptionDetails }) => {
      pageErrors.push(exceptionDetails.exception?.description || exceptionDetails.text || '未知脚本异常');
    });

    const resetErrors = () => { pageErrors.length = 0; };
    const assertNoErrors = () => assert(pageErrors.length === 0, `页面不应有脚本异常：${pageErrors.join('; ')}`);

    await testAsync('1440 空态：15 个站点、索引单卡、搜索前后同构', async () => {
      resetErrors();
      await setViewport(cdp, 1440, 900);
      await navigate(cdp, local.base + '/');
      await evaluate(cdp, `localStorage.clear()`);
      await reload(cdp);

      const state = await evaluate(cdp, `(() => {
        const container = document.querySelector('.container');
        const title = document.querySelector('.site-title').getBoundingClientRect();
        const search = document.querySelector('.search-container');
        const card = document.querySelector('.index-card');
        const sites = [...document.querySelectorAll('.button-container .site')];
        const rows = [...document.querySelectorAll('.button-container .engine-row')];
        const grid = document.querySelector('.button-container .sites');
        return {
          isLocked: container.classList.contains('is-locked'),
          sites: sites.length,
          rows: rows.length,
          disabled: sites.length === 15 && sites.every(link => link.getAttribute('aria-disabled') === 'true' && !link.hasAttribute('href')),
          titleTop: Math.round(title.top),
          titleFont: getComputedStyle(document.querySelector('.site-title')).fontSize,
          hasHeader: Boolean(document.querySelector('header.page-header')),
          inputHeight: Math.round(document.querySelector('.input-wrapper').getBoundingClientRect().height),
          historyBox: (() => {
            const box = document.querySelector('#historyDropdownBtn').getBoundingClientRect();
            return { width: Math.round(box.width), height: Math.round(box.height) };
          })(),
          dividerBox: (() => {
            const box = document.querySelector('.input-divider').getBoundingClientRect();
            return { width: Math.round(box.width), height: Math.round(box.height) };
          })(),
          gap: Math.round(card.getBoundingClientRect().top - search.getBoundingClientRect().bottom),
          columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          recentHidden: document.querySelector('#recentSites').hidden,
          errorVisible: getComputedStyle(document.querySelector('#error')).display !== 'none',
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })()`);

      assert(state.isLocked, '首页应有 is-locked 标记');
      assert(state.sites === 15, `空页应列出 15 个站点，实际 ${state.sites}`);
      assert(state.rows === 5, `空页应列出 5 行分组，实际 ${state.rows}`);
      assert(state.disabled, '空页站点应禁用：无 href、aria-disabled=true');
      assert(state.titleTop === 84, `页头应有 84px 顶部留白，实际 ${state.titleTop}`);
      assert(state.titleFont === '44px', `标识字号应为 44px，实际 ${state.titleFont}`);
      assert(state.hasHeader, '标识应放在 header 里，保留 banner 地标');
      assert(state.inputHeight === 58, `搜索框高度应为 58px，实际 ${state.inputHeight}`);
      assert(state.historyBox.width === 44 && state.historyBox.height === 44, `历史入口应为 44×44，实际 ${state.historyBox.width}×${state.historyBox.height}`);
      assert(state.dividerBox.width === 1 && state.dividerBox.height === 22, `分隔线应为 1×22，实际 ${state.dividerBox.width}×${state.dividerBox.height}`);
      assert(state.gap === 24, `索引应距搜索框 24px，实际 ${state.gap}`);
      assert(state.columns === 4, `桌面每个分组应有 4 列，实际 ${state.columns}`);
      assert(state.recentHidden, '没有最近站点时，最近行应隐藏');
      assert(!state.errorVisible, '空态不应显示错误提示');
      assert(!state.overflow, '1440 不应横向溢出');
      assertNoErrors();
    });

    await testAsync('主题跟随系统：无切换按钮，深浅由媒体查询决定', async () => {
      resetErrors();
      await setViewport(cdp, 1440, 900);
      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'light' }],
      });
      await navigate(cdp, local.base + '/');

      const light = await evaluate(cdp, `(() => ({
        bg: getComputedStyle(document.body).backgroundColor,
        toggle: Boolean(document.querySelector('#themeToggle')),
        scheme: getComputedStyle(document.documentElement).colorScheme,
      }))()`);
      assert(light.toggle === false, '不应再渲染主题切换按钮');
      assert(light.bg === 'rgb(245, 248, 250)', `浅色背景应为 #f5f8fa，实际 ${light.bg}`);
      assert(light.scheme.includes('light dark'), `color-scheme 应声明 light dark，实际 ${light.scheme}`);

      await cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-color-scheme', value: 'dark' }],
      });
      const dark = await evaluate(cdp, `({
        bg: getComputedStyle(document.body).backgroundColor,
        text: getComputedStyle(document.body).color,
      })`);
      assert(dark.bg === 'rgb(11, 19, 26)', `深色背景应为 #0b131a，实际 ${dark.bg}`);
      assert(dark.text === 'rgb(233, 240, 246)', `深色文字应为 #e9f0f6，实际 ${dark.text}`);

      await cdp.send('Emulation.setEmulatedMedia', { features: [] });
      assertNoErrors();
    });

    await testAsync('历史：旧数据迁移后按更早分组，12 条内部滚动', async () => {
      resetErrors();
      await setViewport(cdp, 1440, 900);
      await navigate(cdp, local.base + '/');
      await evaluate(cdp, `localStorage.setItem('search_history', JSON.stringify(
        Array.from({ length: 12 }, (_, index) => '测试关键词 ' + (index + 1))
      ))`);
      await reload(cdp);
      await openHistory(cdp);
      await waitForFunction(cdp, `document.querySelectorAll('#historyList .history-item').length === 12`);

      const state = await evaluate(cdp, `(() => {
        const panel = document.querySelector('#historyDropdown');
        const list = document.querySelector('#historyList');
        const rows = list.querySelectorAll('.history-item');
        const panelBox = panel.getBoundingClientRect();
        return {
          rows: rows.length,
          panelHeight: Math.round(panelBox.height),
          listClient: list.clientHeight,
          listScroll: list.scrollHeight,
          rowHeight: rows[0] ? Math.round(rows[0].getBoundingClientRect().height) : 0,
          panelBottom: Math.round(panelBox.bottom),
          heading: document.querySelector('.history-heading').innerText.replace(/\\s+/g, ' ').trim(),
          days: [...document.querySelectorAll('.history-day')].map(day => day.textContent),
          dayGroups: [...document.querySelectorAll('.history-day')].length,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })()`);

      assert(state.rows === 12, `应有 12 条历史，实际 ${state.rows}`);
      assert(state.heading.includes('搜索历史'), '标题应为“搜索历史”');
      assert(JSON.stringify(state.days) === JSON.stringify(['更早']), `旧数据应归入更早，实际 ${JSON.stringify(state.days)}`);
      assert(state.panelHeight > 500, `面板应加高，实际 ${state.panelHeight}`);
      assert(state.listClient >= 440 && state.listClient <= 480, `列表高度应接近 480，实际 ${state.listClient}`);
      assert(state.listScroll > state.listClient, '12 条时列表应内部滚动');
      assert(state.rowHeight >= 44, `行高应至少 44，实际 ${state.rowHeight}`);
      assert(state.panelBottom <= 900, `面板不应超出视口，实际底部 ${state.panelBottom}`);
      assert(!state.overflow, '展开历史不应横向溢出');
      assertNoErrors();
    });

    await testAsync('历史按今天/更早分组，今天排在前', async () => {
      resetErrors();
      await setViewport(cdp, 1440, 900);
      await evaluate(cdp, `localStorage.removeItem('search_history');
        localStorage.setItem('search_history_v2', JSON.stringify([
          { q: '今天的关键词', at: Date.now() },
          { q: '前天的关键词', at: Date.now() - 2 * 86400000 },
        ]))`);
      await reload(cdp);
      await openHistory(cdp);
      await waitForFunction(cdp, `document.querySelectorAll('#historyList .history-item').length === 2`);

      const state = await evaluate(cdp, `(() => ({
        days: [...document.querySelectorAll('.history-day')].map(day => day.textContent),
        first: document.querySelector('.history-query .history-item-text').textContent,
      }))()`);
      assert(JSON.stringify(state.days) === JSON.stringify(['今天', '更早']), `应分为今天/更早，实际 ${JSON.stringify(state.days)}`);
      assert(state.first === '今天的关键词', `今天的关键词应排最前，实际 ${state.first}`);
      assertNoErrors();
    });

    await testAsync('结果页与最近站点：记录顺序、清空后锁定不重排', async () => {
      resetErrors();
      await setViewport(cdp, 1440, 900);
      await navigate(cdp, local.base + '/?q=Cloudflare%20Workers');
      await evaluate(cdp, `localStorage.setItem('so_recent_sites', JSON.stringify(['Google', '哔哩哔哩', '豆瓣']))`);
      await reload(cdp);

      const before = await evaluate(cdp, `(() => {
        const sites = [...document.querySelectorAll('.button-container .site')];
        const recent = [...document.querySelectorAll('#recentSitesList a.site')];
        return {
          isLocked: document.querySelector('.container').classList.contains('is-locked'),
          sites: sites.length,
          rows: document.querySelectorAll('.button-container .engine-row').length,
          linked: sites.every(link => link.hasAttribute('href')),
          recentVisible: !document.querySelector('#recentSites').hidden,
          recent: recent.length,
          recentLabel: document.querySelector('#recentSites .engine-group-title').textContent,
          recentHref: recent[0] ? recent[0].getAttribute('href') : '',
          recentKey: recent[0] ? recent[0].dataset.site : '',
          recentBg: recent[0] ? getComputedStyle(recent[0]).backgroundColor : '',
          legacyGone: localStorage.getItem('so_recent_sites') === null,
          firstTop: Math.round(sites[0].getBoundingClientRect().top),
          currentSearch: getComputedStyle(document.querySelector('#currentSearchDisplay')).display,
        };
      })()`);

      assert(!before.isLocked, '结果页不应带禁用标记');
      assert(before.sites === 15, `结果页应有 15 个站点，实际 ${before.sites}`);
      assert(before.rows === 5, `结果页应有 5 行分组，实际 ${before.rows}`);
      assert(before.linked, '结果页站点应带链接');
      assert(before.recentVisible && before.recent === 3, '最近行应显示 3 个站点');
      assert(before.recentLabel === '最近', '最近行标签应为“最近”');
      assert(before.recentKey === 'google', `最近站点应使用稳定 id，实际 ${before.recentKey}`);
      assert(before.legacyGone, '旧版按名字存的最近记录应迁移到新键');
      assert(before.recentHref.includes('q=Cloudflare%20Workers'), `最近站点应带当前关键词：${before.recentHref}`);
      assert(before.recentBg === 'rgb(234, 243, 250)', `最近站点应有淡蓝底，实际 ${before.recentBg}`);
      assert(before.currentSearch === 'none', '当前搜索应默认隐藏');

      const click = await evaluate(cdp, `(() => {
        const link = document.querySelector('#recentSitesList a.site');
        const name = link.dataset.site;
        document.addEventListener('click', event => {
          if (event.target.closest('a.site')) event.preventDefault();
        }, { capture: true, once: true });
        link.click();
        return { name, stored: JSON.parse(localStorage.getItem('so_recent_sites_v2')) };
      })()`);
      assert(click.stored[0] === click.name, `点击后应把 ${click.name} 提到最近最前，实际 ${JSON.stringify(click.stored)}`);

      await evaluate(cdp, `(() => {
        const input = document.querySelector('#searchInput');
        input.value = 'Cloudflare';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return null;
      })()`);
      const current = await evaluate(cdp, `(() => ({
        display: getComputedStyle(document.querySelector('#currentSearchDisplay')).display,
        keyword: document.querySelector('.current-search-keyword').textContent,
      }))()`);
      assert(current.display === 'flex', '改字后应显示当前搜索');
      assert(current.keyword === 'Cloudflare Workers', '当前搜索应显示已提交的关键词');

      await evaluate(cdp, `(() => {
        const input = document.querySelector('#searchInput');
        input.value = 'Cloudflare Workers';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#clearButton').click();
        return null;
      })()`);
      await waitForFunction(cdp, `location.pathname === '/' && document.querySelector('.container').classList.contains('is-locked')`);

      const after = await evaluate(cdp, `(() => {
        const sites = [...document.querySelectorAll('.button-container .site')];
        const recent = [...document.querySelectorAll('#recentSitesList a.site')];
        return {
          sites: sites.length,
          isLocked: document.querySelector('.container').classList.contains('is-locked'),
          unlinked: sites.every(link => !link.hasAttribute('href') && link.getAttribute('aria-disabled') === 'true'),
          firstTop: Math.round(sites[0].getBoundingClientRect().top),
          input: document.querySelector('#searchInput').value,
          path: location.pathname + location.search,
          recentVisible: !document.querySelector('#recentSites').hidden,
          recentLocked: recent.length === 3 && recent.every(link => !link.hasAttribute('href') && link.getAttribute('aria-disabled') === 'true'),
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })()`);
      assert(after.sites === 15, `清空后站点应保留，实际 ${after.sites}`);
      assert(after.isLocked, '清空后应回到禁用态');
      assert(after.unlinked, '清空后站点应取消链接并标记禁用');
      assert(after.firstTop === before.firstTop, `清空不应改变站点位置：${before.firstTop} → ${after.firstTop}`);
      assert(after.input === '', '清空后输入框应为空');
      assert(after.path === '/', `清空后地址应回到 /，实际 ${after.path}`);
      assert(after.recentVisible && after.recentLocked, '清空后最近行保留但应锁定');
      assert(!after.overflow, '清空后不应横向溢出');
      assertNoErrors();
    });

    await testAsync('错误就地显示：服务端拒绝与改字清除', async () => {
      resetErrors();
      await setViewport(cdp, 1440, 900);
      await navigate(cdp, local.base + '/?q=' + 'a'.repeat(600));

      const rejected = await evaluate(cdp, `(() => ({
        hasError: document.querySelector('.search-container').classList.contains('has-error'),
        errorVisible: getComputedStyle(document.querySelector('#error')).display !== 'none',
        errorText: document.querySelector('.error-text').textContent,
        input: document.querySelector('#searchInput').value,
        sites: [...document.querySelectorAll('.button-container .site')].filter(link => !link.hasAttribute('href')).length,
      }))()`);
      assert(rejected.hasError, '被拒页搜索框应标错误态');
      assert(rejected.errorVisible, '被拒页应显示原因');
      assert(rejected.errorText.includes('500'), `原因应说明长度，实际 ${rejected.errorText}`);
      assert(rejected.input === '', '被拒后输入框应为空');
      assert(rejected.sites === 15, '被拒页应保留 15 个禁用站点');

      await evaluate(cdp, `(() => {
        const input = document.querySelector('#searchInput');
        input.value = 'abc';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        return null;
      })()`);
      const cleared = await evaluate(cdp, `(() => ({
        hasError: document.querySelector('.search-container').classList.contains('has-error'),
        errorVisible: getComputedStyle(document.querySelector('#error')).display !== 'none',
        errorText: document.querySelector('.error-text').textContent,
      }))()`);
      assert(!cleared.hasError, '改字后错误态应消失');
      assert(!cleared.errorVisible, '改字后提示应隐藏');
      assert(cleared.errorText === '', '改字后提示文本应清空');
      assertNoErrors();
    });

    await testAsync('换页被拒：错误就地出现，地址同步，不写入历史', async () => {
      resetErrors();
      await evaluate(cdp, `localStorage.removeItem('search_history_v2'); localStorage.removeItem('search_history')`);
      await navigate(cdp, local.base + '/?q=正常关键词');
      await evaluate(cdp, `(() => {
        const input = document.querySelector('#searchInput');
        input.value = '<script>';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        return null;
      })()`);
      await waitForFunction(cdp, `document.querySelector('.search-container').classList.contains('has-error')`);

      const state = await evaluate(cdp, `(() => {
        const history = JSON.parse(localStorage.getItem('search_history_v2') || '[]');
        return {
          path: location.pathname + location.search,
          input: document.querySelector('#searchInput').value,
          error: document.querySelector('.error-text').textContent,
          locked: document.querySelector('.container').classList.contains('is-locked'),
          rejectedSaved: history.some(item => item.q === '<script>'),
        };
      })()`);
      assert(state.path.includes('q=%3Cscript%3E'), `地址应同步为被拒关键词，实际 ${state.path}`);
      assert(state.input === '', '被拒后输入框应清空');
      assert(state.error.includes('非法字符'), `应显示非法字符原因，实际 ${state.error}`);
      assert(state.locked, '被拒页应锁定站点');
      assert(!state.rejectedSaved, '被拒查询不应写入历史');
      assertNoErrors();
    });

    await testAsync('390 空态与底部历史抽屉：不出屏，点遮罩关闭', async () => {
      resetErrors();
      await setViewport(cdp, 390, 844, true);
      await navigate(cdp, local.base + '/');
      await evaluate(cdp, `localStorage.setItem('search_history_v2', JSON.stringify(
        Array.from({ length: 12 }, (_, index) => ({ q: '手机关键词 ' + (index + 1), at: Date.now() - index * 1000 }))
      ))`);
      await reload(cdp);

      const state = await evaluate(cdp, `(() => {
        const container = document.querySelector('.container');
        const title = document.querySelector('.site-title').getBoundingClientRect();
        const search = document.querySelector('.search-container').getBoundingClientRect();
        const card = document.querySelector('.index-card').getBoundingClientRect();
        const sites = [...document.querySelectorAll('.button-container .site')];
        const grid = document.querySelector('.button-container .sites');
        return {
          titleTop: Math.round(title.top),
          titleFont: getComputedStyle(document.querySelector('.site-title')).fontSize,
          inputHeight: Math.round(document.querySelector('.input-wrapper').getBoundingClientRect().height),
          historyHeight: Math.round(document.querySelector('#historyDropdownBtn').getBoundingClientRect().height),
          isLocked: container.classList.contains('is-locked'),
          sites: sites.length,
          groups: document.querySelectorAll('.button-container .engine-row').length,
          columns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
          gap: Math.round(card.top - search.bottom),
          groupFont: getComputedStyle(document.querySelector('.button-container .engine-group-title')).fontSize,
          lastRight: Math.round(Math.max(...sites.map(site => site.getBoundingClientRect().right))),
          width: innerWidth,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })()`);
      assert(state.titleTop === 24, `390 页头应有 24px 顶部留白，实际 ${state.titleTop}`);
      assert(state.titleFont === '32px', `窄屏标识字号应为 32px，实际 ${state.titleFont}`);
      assert(state.inputHeight === 52, `窄屏搜索框高度应为 52px，实际 ${state.inputHeight}`);
      assert(state.historyHeight === 44, `窄屏历史入口高度应为 44px，实际 ${state.historyHeight}`);
      assert(state.isLocked, '窄屏空态也应禁用站点');
      assert(state.sites === 15, `窄屏空态应列出 15 个站点，实际 ${state.sites}`);
      assert(state.groups === 5, `窄屏空态应有 5 行分组，实际 ${state.groups}`);
      assert(state.columns === 2, `窄屏每个分组应有 2 列，实际 ${state.columns}`);
      assert(state.gap === 18, `窄屏索引应距搜索框 18px，实际 ${state.gap}`);
      assert(state.groupFont === '11px', `窄屏分组标签应为 11px，实际 ${state.groupFont}`);
      assert(state.lastRight <= state.width, `站点不应超出视口，实际 ${state.lastRight}/${state.width}`);
      assert(!state.overflow, '390 不应横向溢出');

      await openHistory(cdp);
      await waitForFunction(cdp, `document.querySelectorAll('#historyList .history-item').length === 12`);
      const panel = await evaluate(cdp, `(() => {
        const sheet = document.querySelector('#historyDropdown');
        const list = document.querySelector('#historyList');
        const box = sheet.getBoundingClientRect();
        const scrim = document.querySelector('#historyScrim');
        const row = document.querySelector('#historyList .history-item');
        return {
          visible: sheet.classList.contains('show'),
          position: getComputedStyle(sheet).position,
          left: Math.round(box.left),
          right: Math.round(box.right),
          width: Math.round(box.width),
          height: Math.round(box.height),
          bottom: Math.round(box.bottom),
          viewportHeight: innerHeight,
          scrim: getComputedStyle(scrim).display !== 'none',
          bodyLocked: document.body.classList.contains('sheet-open'),
          rowHeight: Math.round(row.getBoundingClientRect().height),
          listClient: list.clientHeight,
          listScroll: list.scrollHeight,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      })()`);
      assert(panel.visible, '窄屏历史面板应展开');
      assert(panel.position === 'fixed', `窄屏历史应为底部抽屉，实际 ${panel.position}`);
      assert(panel.left === 0 && panel.right === 390 && panel.width === 390, `抽屉应占满宽度：${panel.left}-${panel.right}/${panel.width}`);
      assert(panel.bottom === panel.viewportHeight, `抽屉应贴底，实际 ${panel.bottom}/${panel.viewportHeight}`);
      assert(panel.height <= Math.round(panel.viewportHeight * 0.72) + 1, `抽屉高度不应超过 72svh，实际 ${panel.height}`);
      assert(panel.scrim, '窄屏展开历史应显示遮罩');
      assert(panel.bodyLocked, '窄屏展开历史应锁住页面滚动');
      assert(panel.rowHeight >= 44, `历史行高应至少 44，实际 ${panel.rowHeight}`);
      assert(panel.listScroll > panel.listClient, '12 条时抽屉列表应内部滚动');
      assert(!panel.overflow, '抽屉展开不应横向溢出');

      await evaluate(cdp, `document.querySelector('#historyScrim').click()`);
      await waitForFunction(cdp, `!document.querySelector('#historyDropdown').classList.contains('show')`);
      const closed = await evaluate(cdp, `(() => ({
        expanded: document.querySelector('#historyDropdownBtn').getAttribute('aria-expanded'),
        scrim: getComputedStyle(document.querySelector('#historyScrim')).display !== 'none',
        bodyLocked: document.body.classList.contains('sheet-open'),
      }))()`);
      assert(closed.expanded === 'false', '关闭后应更新展开状态');
      assert(!closed.scrim, '关闭后遮罩应隐藏');
      assert(!closed.bodyLocked, '关闭后应解除页面滚动锁');
      assertNoErrors();
    });
  } finally {
    cdp?.close();
    if (local) {
      local.server.closeAllConnections?.();
      await new Promise(resolve => local.server.close(resolve));
    }
    await stopChrome(chrome?.child, chrome?.userDataDir);
  }

  finish('浏览器回归测试完成');
}

main().catch(error => {
  console.error(`✗ 浏览器回归测试无法启动: ${error.message}`);
  process.exit(1);
});

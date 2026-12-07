/**
 * 结果页渲染测试
 * 接缝：result.fetch(searchText) → html（worker.js 消费的同一公开接口）
 */

import worker from './worker.js';
import result from './result.js';
import { getSecurityHeaders } from './utils/security.js';
import stylesSource from './styles.css';
import clientSource from './client.js';
import { assert, test, testAsync, finish } from './utils/test-harness.js';
import { readFileSync } from 'node:fs';
import { TEXT_MODULE_SUFFIXES } from '../text-loader.mjs';

// 良性输入下产物出现任何 {{...}} 都意味着有槽位漏填
const UNFILLED_SLOT = /\{\{[^}]*\}\}/;

test('搜索词含 $& 时不触发替换特殊语义', () => {
  const html = result.fetch('a$&b');
  assert(html.includes('value="a$&amp;b"'), 'value 应原样保留用户输入（转义后）');
  assert(!html.includes('{{keyword}}'), '输出不应残留未解析的 {{keyword}} 占位符');
});

test('搜索词等于模板占位符时不劫持模板槽位', () => {
  const html = result.fetch('{{button_list}}');
  assert(html.includes('value="{{button_list}}"'), 'value 应保留用户输入的占位符字面量');
  assert(html.includes('<title>so - {{button_list}}</title>'), 'title 应为 so - 关键词');
  assert(
    html.includes('https://www.google.com/search?q=%7B%7Bbutton_list%7D%7D'),
    '站点链接应包含 URL 编码后的关键词'
  );
});

test('超长搜索词被服务端拒绝，渲染空状态', () => {
  const html = result.fetch('a'.repeat(600));
  assert(html.includes('value=""'), 'value 应为空');
  assert(!html.includes('<a class="site" href='), '不应渲染可用站点');
});

// 被拒绝时不能静默：页面要说明原因，且提示容器可被读屏播报
test('被拒绝的搜索词在页面上给出原因', () => {
  const tooLong = result.fetch('a'.repeat(600));
  assert(tooLong.includes('搜索关键词长度不能超过 500 个字符'), '超长应显示长度原因');
  assert(tooLong.includes('role="alert"'), '提示容器应可被读屏播报');
  assert(tooLong.includes('id="error"'), '提示容器应有 id 供 aria-describedby 引用');
  assert(tooLong.includes('class="search-container has-error"'), '被拒时搜索框应标出错误态');
  assert(tooLong.includes('class="error show"'), '被拒时原因行应显示');

  const illegal = result.fetch('<script>alert(1)</script>');
  assert(illegal.includes('搜索关键词包含非法字符'), '非法字符应显示原因');
  assert(!illegal.includes('<a class="site" href='), '被拒时不应渲染入口链接');
  assert(!illegal.includes('<script>alert(1)</script>'), '原因里不应回显原始输入');
});

test('正常搜索与空输入不留提示', () => {
  for (const html of [result.fetch(''), result.fetch('正常关键词')]) {
    assert(!html.includes('search-container has-error'), '正常状态搜索框不应有错误态');
    assert(!html.includes('class="error show"'), '没有原因时提示行不应显示');
    assert(/<p id="error" class="error" role="alert">/.test(html), '提示容器应保持可引用');
  }
});

test('空输入不崩溃且渲染空状态', () => {
  const html = result.fetch(null);
  assert(html.includes('value=""'), 'null 输入 value 应为空');
});

// 良性输入下产物出现任何 {{...}} 都意味着有槽位漏填（新槽忘注册、EMPTY_HTML 漏填）
test('良性输入的渲染产物不含未填充的模板槽位', () => {
  assert(!UNFILLED_SLOT.test(result.fetch('正常关键词')), '有词页不应残留 {{...}}');
  assert(!UNFILLED_SLOT.test(result.fetch('')), '空页不应残留 {{...}}');
});

// 单遍填充下内联资产是替换值、不会被扫描；这里防的是回归——
// 若改回对已组装页面二次填充，资产里的 {{xxx}} 会重新变成可被用户数据顶替的槽位，
// 而闭合标签序列无论几遍都会截断 HTML 结构
test('内联资产不含模板槽位与闭合标签序列', () => {
  assert(!UNFILLED_SLOT.test(clientSource), 'client.js 不应含 {{...}} 字面量');
  assert(!UNFILLED_SLOT.test(stylesSource), 'styles.css 不应含 {{...}} 字面量');
  assert(!clientSource.includes('</script'), "client.js 不应含 '</script'");
  assert(!stylesSource.includes('</style'), "styles.css 不应含 '</style'");
});

// wrangler rules（部署侧）与 text-loader（测试侧）必须对同一组文件按文本导入，
// 两份清单漂移会导致测试通过但部署产物损坏，这里强制保持同步
test('text-loader 文本模块清单与 wrangler.toml rules 同步', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  const tomlParts = toml.split('[[rules]]');
  assert(tomlParts.length === 2, '预期恰好一个 [[rules]] 块，否则下方提取逻辑不成立');
  const rulesBlock = tomlParts[1];
  assert(rulesBlock.includes('type = "Text"'), 'rules 类型必须是 Text（按文本导入），改类型测试必须红');
  const globs = [...rulesBlock.matchAll(/"(\*\*\/[^"]+)"/g)].map(match => match[1]);
  const suffixes = globs.map(glob => glob.replace(/^\*\*/, ''));
  assert(
    [...suffixes].sort().join() === [...TEXT_MODULE_SUFFIXES].sort().join(),
    `wrangler globs [${globs}] 与 loader 后缀 [${TEXT_MODULE_SUFFIXES}] 不一致`
  );
});

// 定稿方案：主题交给系统，页头不再有切换按钮
test('页头不渲染主题切换按钮，主题跟随系统媒体查询', () => {
  for (const html of [result.fetch(''), result.fetch('正常关键词')]) {
    assert(!html.includes('id="themeToggle"'), '不应再渲染主题切换按钮');
    assert(html.includes('prefers-color-scheme'), '样式应包含跟随系统的媒体查询');
  }
});

// 设计稿去掉了提交按钮，历史入口只剩图标；这两条是模板结构契约
test('脚本创建的按钮显式声明 type，表单内不会被当成提交按钮', () => {
  const created = [...clientSource.matchAll(/const (\w+) = document\.createElement\('button'\)/g)].map((m) => m[1]);
  assert(created.length > 0, '应能找到客户端动态创建的按钮');
  for (const variable of created) {
    assert(
      clientSource.includes(`${variable}.type = 'button'`),
      `${variable} 没有声明 type="button"，在 #searchForm 内点击会提交表单`
    );
  }
});

// 点历史条目、按回车都曾是 window.location.href 整页重载；现在客户端取同源页面换结果区。
// 客户端只认页面结构，不复制服务端校验，所以这里守住它要替换的钩子和不再出现的整页跳转
test('搜索换页在客户端完成，不再整页重载', () => {
  const html = result.fetch('正常关键词');
  for (const hook of ['id="currentSearchDisplay"', 'class="current-search-keyword"', 'class="button-container"', 'id="error"']) {
    assert(html.includes(hook), `结果页应渲染客户端换页依赖的钩子：${hook}`);
  }
  assert(!/window\.location\.href\s*=/.test(clientSource), '客户端不应再用赋值 location.href 整页跳到搜索页');
  assert(clientSource.includes('pushState'), '换页后应用 pushState 更新地址栏');
  assert(clientSource.includes('popstate'), '前进后退应触发客户端换页');
});

test('无提交按钮，历史入口只保留时钟图标', () => {
  const html = result.fetch('正常关键词');
  assert(!html.includes('type="submit"'), '页面不应包含提交按钮');
  assert(html.includes('class="search-symbol"'), '搜索框应包含放大镜容器');
  const trigger = (html.match(/<button[^>]*id="historyDropdownBtn"[\s\S]*?<\/button>/) || [''])[0];
  assert(trigger !== '', '应渲染历史入口');
  assert(trigger.includes('class="clock"'), '历史入口应含时钟图标');
  const visibleText = trigger.replace(/<[^>]*>/g, '').trim();
  assert(visibleText === '', `历史入口不应有可见文字，实际为 ${JSON.stringify(visibleText)}`);
  assert(/aria-label="搜索历史"/.test(trigger), '图标按钮需要无障碍名称');
  assert(/aria-expanded="false"/.test(trigger), '入口应暴露展开状态');
});

// 设计稿的搜索区标注：表单语义、输入框可读名称、蓝色放大镜 favicon
test('搜索区语义与 favicon 按设计稿标注', () => {
  const html = result.fetch('');
  assert(html.includes('role="search"'), '表单应声明 role="search"');
  assert(/id="searchInput"[^>]*aria-label="搜索关键词"/.test(html), '输入框应有可读名称');
  assert(/id="searchInput"[^>]*autocomplete="off"/.test(html), '输入框应关闭自动补全');
  assert(html.includes('stroke=%22%230a6cb0%22'), 'favicon 应使用设计稿的蓝色放大镜');
  assert(!html.includes('🔍'), '不应保留 emoji favicon');
});

// 主题不再有本地偏好的读写：系统切换即页面切换
test('主题不读写本地偏好', () => {
  const html = result.fetch('');
  assert(!html.includes('data-theme-key'), '模板不应声明主题存储键');
  assert(!clientSource.includes('so_theme'), 'client.js 不应硬编码主题键');
  assert(!clientSource.includes('themeToggle'), 'client.js 不应再有主题切换逻辑');
});

// 空态直接列出全部入口但禁用：与结果页同一份清单、同一处间距，搜索前后不重排
test('空页列出全部入口但禁用，结果页可点', () => {
  const empty = result.fetch('');
  assert(/<div class="container[^"]*\bis-locked\b/.test(empty), '空页容器应带 is-locked');
  assert(!empty.includes('class="empty-hint"'), '空页不应再渲染中部提示');

  const locked = [...empty.matchAll(/<a class="site"([^>]*)>([\s\S]*?)<\/a>/g)];
  assert(locked.length === 15, `空页应列出 15 个入口，实际 ${locked.length}`);
  for (const [, attrs] of locked) {
    assert(attrs.includes('aria-disabled="true"'), '空页入口应标记为禁用');
    assert(!attrs.includes('href='), '空页入口不应带链接');
    assert(!attrs.includes('target='), '空页入口不应带 target');
    assert(!attrs.includes('rel='), '空页入口不应带 rel');
  }

  const results = result.fetch('正常关键词');
  const resultsContainer = results.match(/<div class="container[^"]*"/)[0];
  assert(!resultsContainer.includes('is-locked'), '结果页不应带禁用标记');
  const names = (html) => [...html.matchAll(/class="site-name">([^<]+)</g)].map((match) => match[1]);
  const icons = (html) => [...html.matchAll(/<img src="([^"]+)" alt="" class="site-icon"/g)].map((match) => match[1]);
  assert(JSON.stringify(names(empty)) === JSON.stringify(names(results)), '空页与结果页的入口顺序应一致');
  assert(JSON.stringify(icons(empty)) === JSON.stringify(icons(results)), '空页与结果页的图标应一致');
});

test('被拒页保留禁用入口并说明原因', () => {
  const html = result.fetch('a'.repeat(600));
  assert(/<div class="container[^"]*\bis-locked\b/.test(html), '被拒页应保留禁用入口');
  assert(html.includes('role="alert"'), '被拒页应保留原因容器');
  assert(!html.includes('href="https://www.google.com/search?q='), '被拒页入口不应带链接');
});

test('入口按综合、社区、影音、动漫、漫画分组', () => {
  const html = result.fetch('正常关键词');
  const sections = [...html.matchAll(/<section class="engine-row"><h2 class="engine-group-title">([^<]+)<\/h2><div class="sites">([\s\S]*?)<\/div><\/section>/g)];
  const grouped = sections.map(([, title, body]) => [title, [...body.matchAll(/class="site-name">([^<]+)</g)].map(m => m[1])]);
  const expected = [
    ['综合', ['Google', 'DuckDuckGo', 'Bing', '搜狗']],
    ['社区', ['V2EX · Google', 'SOV2EX', '小红书']],
    ['影音', ['YouTube', '哔哩哔哩', '豆瓣']],
    ['动漫', ['AGE', '樱花动漫', '樱之空动漫', 'OmoFun']],
    ['漫画', ['漫画柜']],
  ];
  assert(JSON.stringify(grouped) === JSON.stringify(expected), `分组或归属不对：${JSON.stringify(grouped)}`);
  assert(grouped.flatMap(([, names]) => names).length === 15, '15 个入口都要保留');

  // V2EX 仍用 Google 图标时，和 Google 入口只差名字；图标必须指向 v2ex.com
  const community = sections.find(([, title]) => title === '社区');
  const v2exCard = community ? (community[2].match(/<a class="site"[^>]*>.*?V2EX · Google.*?<\/a>/s) || [''])[0] : '';
  assert(v2exCard.includes('https://www.v2ex.com/favicon.ico'), 'V2EX 入口应换 v2ex.com 图标');
});

test('结果页默认隐藏当前搜索行', () => {
  const html = result.fetch('正常关键词');
  assert(/id="currentSearchDisplay"[^>]*style="[^"]*display:\s*none/.test(html), '应默认隐藏当前搜索行');
});

test('历史面板预置默认隐藏的清空按钮', () => {
  const html = result.fetch('');
  assert(/id="clearHistoryBtn"[^>]*hidden/.test(html), '历史面板应有清空入口');
});

// 设计稿新增：站点索引用一张卡包住 5 行分组，最近站点行由客户端填充
test('站点索引是单张卡片，含一行默认隐藏的最近站点', () => {
  const html = result.fetch('');
  assert(html.includes('class="index-card"'), '应有站点索引卡片');
  assert(html.includes('id="recentSites"'), '应预置最近站点行');
  assert(/id="recentSites"[^>]*hidden/.test(html), '最近站点行默认隐藏');
  assert(html.includes('id="recentSitesList"'), '最近站点行应有列表容器');
  assert(html.includes('class="error-icon"'), '错误提示应带图标');
});

// 最近站点由客户端渲染，服务端必须把可重建的站点清单交给客户端
test('客户端配置包含可重建入口的站点清单', () => {
  const html = result.fetch('');
  const match = html.match(/<script type="application\/json" id="client-config">([\s\S]*?)<\/script>/);
  assert(Boolean(match), '应内联客户端配置');
  const config = JSON.parse(match[1]);
  assert(Array.isArray(config.sites) && config.sites.length === 15, '客户端配置应含 15 个站点');
  assert(config.sites.every((site) => typeof site.key === 'string' && site.key), '每个站点应有稳定 key');
  const google = config.sites.find((site) => site.name === 'Google');
  assert(google && google.key === 'google', 'Google 的稳定 key 应为 google');
  assert(google && google.url.includes('%s'), '站点应带 URL 模板');
  assert(google && google.icon.startsWith('https://'), '站点应带图标地址');
});

test('每个入口都带稳定的站点标识，供最近使用记录', () => {
  const html = result.fetch('正常关键词');
  const sites = [...html.matchAll(/<a class="site"[^>]*data-site="([^"]+)"/g)].map((match) => match[1]);
  assert(sites.length === 15, `15 个入口都应带 data-site，实际 ${sites.length}`);
  assert(new Set(sites).size === 15, 'data-site 应唯一');
  assert(sites.includes('google'), 'data-site 应使用稳定 id，而不是显示名');
  assert(!sites.includes('Google'), '不应拿显示名当最近使用的键');
});

// 架构不变量：零构建、零依赖、单文件产物、客户端不 import 也不复制服务端校验
test('零构建与零依赖：package.json 不含外部依赖或构建脚本', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const deps = Object.keys(pkg.dependencies || {});
  const devDeps = Object.keys(pkg.devDependencies || {});
  assert(deps.length === 0, `不应引入 dependencies，实际：${deps.join(', ')}`);
  assert(devDeps.length === 0, `不应引入 devDependencies，实际：${devDeps.join(', ')}`);
  assert(!pkg.scripts?.build, '不应引入打包 build 脚本');
});

test('产物是单文件自包含 HTML，不加载外部脚本或样式表', () => {
  for (const html of [result.fetch(''), result.fetch('正常关键词'), result.fetch('<script>')]) {
    assert(!/<script\b[^>]*\bsrc\s*=/i.test(html), '产物不应引用外部 <script src>');
    assert(!/<link\b[^>]*\brel\s*=\s*["']stylesheet["']/i.test(html), '产物不应引用外部样式表');
  }
});

test('client.js 遵循文本内联与安全 DOM 约束', () => {
  assert(!/^\s*(import|export)\s/m.test(clientSource), 'client.js 以文本内联，不能使用 ES import/export');
  assert(!/\beval\s*\(|new\s+Function\b|document\.write\s*\(/.test(clientSource), 'client.js 不得使用 eval/Function/document.write');
  const innerHtmlWrites = [...clientSource.matchAll(/\.innerHTML\s*=\s*([^;\n]+)/g)].map((m) => m[1].trim());
  for (const rhs of innerHtmlWrites) {
    assert(rhs === "''" || rhs === '""', `client.js 仅允许用 innerHTML 清空，发现写入：${rhs}`);
  }
  assert(!/\.outerHTML\s*=/.test(clientSource), 'client.js 不得写入 outerHTML');
  assert(!/\/<script/i.test(clientSource), 'client.js 不应复制服务端 XSS 正则校验');
});

test('结果页外链与外链图标均带安全属性', () => {
  const html = result.fetch('正常关键词');
  const activeLinks = [...html.matchAll(/<a class="site"([^>]*)>/g)];
  assert(activeLinks.length === 15, `结果页应有 15 个站点链接，实际 ${activeLinks.length}`);
  for (const [, attrs] of activeLinks) {
    assert(attrs.includes('target="_blank"'), '外链应在新标签打开');
    assert(attrs.includes('rel="noopener noreferrer"'), '外链应带 rel="noopener noreferrer"');
  }
  const icons = [...html.matchAll(/<img\b[^>]*class="site-icon"[^>]*>/g)].map((m) => m[0]);
  assert(icons.length > 0, '应渲染站点图标');
  for (const img of icons) {
    if (!img.includes('src="data:image/')) {
      assert(img.includes('referrerpolicy="no-referrer"'), `外链图标应带 referrerpolicy="no-referrer"：${img}`);
    }
  }
});

// Worker 入口接缝：响应头与 HTML 完整挂载
await testAsync('worker.fetch 为首页、结果页与被拒页挂载完整安全响应头', async () => {
  const expectedHeaders = getSecurityHeaders();
  for (const query of ['', '?q=Cloudflare%20Workers', '?q=%3Cscript%3E']) {
    const response = await worker.fetch(new Request(`https://so.example/${query}`));
    assert(response.status === 200, `预期 200，实际 ${response.status} (${query})`);
    assert(
      response.headers.get('content-type') === 'text/html;charset=UTF-8',
      `content-type 不匹配：${response.headers.get('content-type')}`
    );
    for (const [key, value] of Object.entries(expectedHeaders)) {
      assert(response.headers.get(key) === value, `响应头 ${key} 不匹配 (${query})`);
    }
    const body = await response.text();
    assert(body.includes('<!DOCTYPE html>'), `响应体应为完整 HTML (${query})`);
  }
});

finish('结果页渲染测试完成');

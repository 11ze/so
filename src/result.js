import config from './config.js';
import {
  escapeHtml,
  escapeHtmlAttribute,
  escapeJsonForScript,
  validateAndCleanKeyword,
  isValidUrl,
  encodeUrlParam,
  isValidIconUrl,
} from './utils/security.js';
import templateSource from './template.html';
import stylesSource from './styles.css';
import clientSource from './client.js';

// 单遍填充模板槽位：函数替换的返回值不会被再次扫描，
// 所以用户文本和内联资产里的 {{xxx}} 字面量都不会被二次展开，与填充顺序无关
function fillSlots(html, slots) {
  return html.replace(/\{\{(\w+)\}\}/g, (match, slot) => (Object.hasOwn(slots, slot) ? slots[slot] : match));
}

// 处理图标的函数(增强安全性)
function getIconHtml(icon) {
  if (typeof icon !== 'string' || icon.trim() === '') {
    return '';
  }

  // 验证图标 URL 是否安全 - 使用配置中的参数
  if (!isValidIconUrl(icon, { maxDataUriSize: config.validation.maxDataUriSize })) {
    return '';
  }

  // 检查是否是base64图片
  if (icon.startsWith('data:image/')) {
    return `<img src="${escapeHtmlAttribute(icon)}" alt="" class="site-icon" loading="lazy" onerror="this.classList.add('error')">`;
  }

  // 否则作为URL处理(添加 referrerpolicy 防止信息泄露)
  return `<img src="${escapeHtmlAttribute(icon)}" alt="" class="site-icon" loading="lazy" onerror="this.classList.add('error')" referrerpolicy="no-referrer">`;
}

// 引擎清单的常量部分（图标校验/转义、名称转义、URL 校验）只需算一次，每请求只拼 URL。
// 编码后的关键词只含安全字符，不改变 URL 结构，所以校验结果与关键词无关
const BUTTON_PARTS = config.urls
  .filter(resource => resource.url && typeof resource.url === 'string')
  .map(resource => {
    const valid = isValidUrl(resource.url.replace('%s', 'x'));
    if (!valid) {
      console.warn(`Invalid URL in config: ${resource.name}: ${resource.url}`);
    }
    const name = typeof resource.name === 'string' ? resource.name : '';
    const key = typeof resource.id === 'string' && resource.id.trim() !== '' ? resource.id.trim() : name;
    const icon = typeof resource.icon === 'string' && resource.icon.trim() !== '' ? resource.icon.trim() : '';
    const iconValid = icon !== '' && isValidIconUrl(icon, { maxDataUriSize: config.validation.maxDataUriSize });
    return {
      urlTemplate: resource.url,
      valid,
      key,
      name,
      icon: iconValid ? icon : '',
      iconHtml: getIconHtml(icon),
      nameHtml: escapeHtml(name),
      group: typeof resource.group === 'string' && resource.group.trim() ? resource.group.trim() : '其他',
    };
  });

// 最近使用由客户端重绘，服务端把能重建入口的清单交给它（稳定 id、名称、URL 模板、图标）
const CLIENT_SITES = BUTTON_PARTS
  .filter(part => part.valid)
  .map(part => ({ key: part.key, name: part.name, url: part.urlTemplate, icon: part.icon }));

// 组装期常量槽：内联样式 + 内联客户端脚本 + 配置数据岛（零构建单文件产物，见 docs/adr/0001）
const ASSEMBLY_SLOTS = {
  styles: stylesSource,
  client_script: clientSource,
  client_config: escapeJsonForScript({
    title: config.title,
    maxHistoryItems: config.validation.maxHistoryItems,
    maxQueryLength: config.validation.maxQueryLength,
    sites: CLIENT_SITES,
  }),
};

// 每组的卡片串：空态与结果页共用同一份顺序、图标和名字，只有卡片是否可点不同
function buildGroups(cardFor) {
  const groups = new Map();
  for (const part of BUTTON_PARTS) {
    if (!part.valid) continue;
    if (!groups.has(part.group)) groups.set(part.group, []);
    groups.get(part.group).push(cardFor(part));
  }
  return [...groups]
    .map(
      ([group, cards]) =>
        `<section class="engine-row"><h2 class="engine-group-title">${escapeHtml(group)}</h2><div class="sites">${cards.join('')}</div></section>`
    )
    .join('\n');
}

// 可点与禁用只差 href：共用一份入口结构，避免两处各写一遍图标/名字/标识
function siteCard(part, href) {
  const linkAttrs = href
    ? `href="${escapeHtmlAttribute(href)}" target="_blank" rel="noopener noreferrer"`
    : 'aria-disabled="true"';
  return `<a class="site" ${linkAttrs} data-site="${escapeHtmlAttribute(part.key)}">${part.iconHtml}<span class="site-name">${part.nameHtml}</span></a>`;
}

function activeCard(part, encodedKeyword) {
  return siteCard(part, part.urlTemplate.replace('%s', encodedKeyword));
}

// 空态入口：去掉 href 就不会被点开、也不进 Tab；aria-disabled 说明它尚未可用
function lockedCard(part) {
  return siteCard(part, '');
}

// 与关键词无关，模块加载时算一次
const LOCKED_GROUPS_HTML = buildGroups(lockedCard);

// 空页槽位：首页与「被拒绝」页只差 error
const EMPTY_SLOTS = {
  title: config.title,
  container_class: ' is-locked',
  search_class: '',
  error_class: '',
  button_list: LOCKED_GROUPS_HTML,
  current_search: '',
  // 布局归 CSS（.current-search 默认 flex），空页才需要内联隐藏
  current_search_style: 'display: none;',
  keyword: '',
  error: '',
};

// 空关键词页（首页）在模块加载时预渲染
const EMPTY_HTML = fillSlots(templateSource, { ...ASSEMBLY_SLOTS, ...EMPTY_SLOTS });

// 被拒绝的查询：仍返回空页，但把原因写在页面上，避免用户只看到静默回首页。
// 被拒页沿用空页的禁用入口：错误原因之外，布局与空态一致
function renderRejected(errorText) {
  return fillSlots(templateSource, {
    ...ASSEMBLY_SLOTS,
    ...EMPTY_SLOTS,
    search_class: ' has-error',
    error_class: ' show',
    error: escapeHtml(errorText),
  });
}

export default {
  fetch(searchText) {
    // 验证和清理搜索关键词 - 使用配置中的参数
    const validationResult = validateAndCleanKeyword(searchText, {
      maxLength: config.validation.maxQueryLength,
      minLength: config.validation.minQueryLength,
      allowEmpty: true,
    });

    // 使用验证和清理后的关键词
    const keyword = validationResult.valid ? validationResult.cleaned : '';
    if (!keyword) {
      // 被拒（超长/非法字符）时带原因，纯空输入才走无提示的空页
      return validationResult.valid ? EMPTY_HTML : renderRejected(validationResult.error);
    }

    // 使用安全的 URL 编码
    const encodedKeyword = encodeUrlParam(keyword);

    const buttonList = buildGroups((part) => activeCard(part, encodedKeyword));

    const keywordHtml = escapeHtml(keyword);
    return fillSlots(templateSource, {
      ...ASSEMBLY_SLOTS,
      title: config.title + ' - ' + keywordHtml,
      container_class: '',
      search_class: '',
      error_class: '',
      button_list: buttonList,
      // label/keyword 双 span 结构在模板里，槽位只传转义后的关键词
      current_search: keywordHtml,
      // 输入值等于已提交值时不重复显示；客户端在输入偏离后放开
      current_search_style: 'display: none;',
      keyword: escapeHtmlAttribute(keyword),
      error: '',
    });
  },
};

export default {
  title: 'so',

  // 验证配置 - 统一管理所有验证参数
  validation: {
    maxQueryLength: 500, // 搜索关键词最大长度
    minQueryLength: 0, // 搜索关键词最小长度
    maxHistoryItems: 50, // 搜索历史最大记录数
    maxDataUriSize: 100 * 1024, // 图标 data URI 最大大小 (100KB)
  },

  // icon 可以是 URL 或 base64
  // id 是可选的稳定标识：改 name 时最近使用记录不会丢；不写则退回用 name
  urls: [
    {
      id: 'google',
      name: 'Google',
      url: 'https://www.google.com/search?q=%s',
      icon: 'https://www.google.com/favicon.ico',
      group: '综合',
    },
    {
      id: 'duckduckgo',
      name: 'DuckDuckGo',
      url: 'https://duckduckgo.com/?q=%s&ia=web',
      icon: 'https://duckduckgo.com/favicon.ico',
      group: '综合',
    },
    {
      id: 'bing',
      name: 'Bing',
      url: 'https://www.bing.com/search?q=%s',
      icon: 'https://www.bing.com/favicon.ico',
      group: '综合',
    },
    {
      id: 'sogou',
      name: '搜狗',
      url: 'https://www.sogou.com/web?query=%s',
      icon: 'https://www.sogou.com/favicon.ico',
      group: '综合',
    },
    {
      id: 'v2ex-google',
      name: 'V2EX · Google',
      url: 'https://www.google.com/search?q=site:v2ex.com/t%20%s',
      icon: 'https://www.v2ex.com/favicon.ico',
      group: '社区',
    },
    {
      id: 'sov2ex',
      name: 'SOV2EX',
      url: 'https://www.sov2ex.com/?q=%s&ref=opensearch',
      icon: 'https://www.v2ex.com/favicon.ico',
      group: '社区',
    },
    {
      id: 'youtube',
      name: 'YouTube',
      url: 'https://www.youtube.com/results?search_query=%s',
      icon: 'https://www.youtube.com/favicon.ico',
      group: '影音',
    },
    {
      id: 'xiaohongshu',
      name: '小红书',
      url: 'https://www.xiaohongshu.com/search_result?keyword=%s&source=web_explore_feed',
      icon: 'https://www.xiaohongshu.com/favicon.ico',
      group: '社区',
    },
    {
      id: 'bilibili',
      name: '哔哩哔哩',
      url: 'https://search.bilibili.com/all?keyword=%s',
      icon: 'https://www.bilibili.com/favicon.ico',
      group: '影音',
    },
    {
      id: 'age',
      name: 'AGE',
      url: 'https://www.agedm.io/search?query=%s',
      icon: 'https://www.agedm.io/favicon.ico',
      group: '动漫',
    },
    {
      id: 'yinghua',
      name: '樱花动漫',
      url: 'https://www.yinhuadm.xyz/vch/%s.html',
      icon: 'https://www.yinhuadm.xyz/favicon.ico',
      group: '动漫',
    },
    {
      id: 'skr2',
      name: '樱之空动漫',
      url: 'https://www.skr2.cc/vodsearch/-------------/?wd=%s',
      icon: 'https://www.skr2.cc/favicon.ico',
      group: '动漫',
    },
    {
      id: 'omofun',
      name: 'OmoFun',
      url: 'https://omofun.in/vod/search.html?wd=%s',
      icon: 'https://omofun.in/favicon.ico',
      group: '动漫',
    },
    {
      id: 'douban',
      name: '豆瓣',
      url: 'https://www.douban.com/search?q=%s',
      icon: 'https://www.douban.com/favicon.ico',
      group: '影音',
    },
    {
      id: 'manhuagui',
      name: '漫画柜',
      url: 'https://www.manhuagui.com/s/%s.html',
      icon: 'https://cf.mhgui.com/images/show/logo_mini.gif',
      group: '漫画',
    },
  ],
};

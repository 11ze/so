# so

基于 Cloudflare Workers 的搜索入口聚合站：一次输入，选一个站点继续搜。

线上实例：<https://so.wangze.tech>（已接入 Workers Builds，推送 `main` 自动部署）。

## 自部署

```bash
git clone https://github.com/11ze/so.git
cd so
npx wrangler deploy
```

修改 `src/config.js` 的 `urls` 即可自定义搜索引擎。

![创建 Worker](./images/1.png)
![在线编辑代码并部署](./images/2.png)
![部署成功，拿到访问地址](./images/3.png)
![Worker 设置页](./images/4.png)

## 开发与测试

```bash
npm run dev
npm test
```

需要 Node 22+ 与本机 Chrome（找不到默认路径时用 `CHROME_PATH` 指定）。

## 安全与许可

漏洞反馈：[GitHub Issues](https://github.com/11ze/so/issues) · 许可证：[MIT](LICENSE)

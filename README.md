# Whistler Blackcomb ⛷️ 3D 滑雪地图

Whistler Blackcomb 双山 3D 地图：真实地形、808 条雪道（按难度着色）、全部缆车
（实线=开放、虚线淡红=未开放，名字后带官方公布的排队分钟）、雪况热力图层、
五档实时天气（晴/多云/阴/雪/大雪驱动天空与降雪粒子），以及今日/明日选山推荐
（BC 时间 15:30 雪场关闭后自动切明日推荐）。

纯静态站点，托管在 GitHub Pages，数据全自动更新，不需要自建服务器：

| 数据 | 来源 | 更新方式 |
| --- | --- | --- |
| 地形 / 雪道 / 缆车线 | AWS Terrain Tiles 高程 + OpenStreetMap | 打包在页面里（`src/assets/`） |
| 天气 / 雪况 / 明日预报 | Open-Meteo | 浏览器打开页面时直连（CORS 允许），开着页面定时刷新 |
| 缆车状态 / 排队分钟 | 官方 lift board（经 status.live 转发布） | 页面打开/刷新时经 Cloudflare Worker 代理（`cloudflare-worker.js`，边缘缓存 4 分钟）实时获取；代理失败时回退读 `public/data/lift-status.json` |

天气和缆车都不需要后台刷新：没人打开页面就不用刷，有人打开就是实时数据。
缆车名单不允许浏览器直连（status.live 没有 CORS 头），所以页面经一个
Cloudflare Worker 代理（`https://wb-lifts.keemenliu.workers.dev/`，代码在
`cloudflare-worker.js`）转发，打开和刷新时直接拿最新名单，边缘缓存 4 分钟
防刷源站。GitHub Actions 的定时抓取保留为回退：代理连不上时页面读它写的
`public/data/lift-status.json`。

## 部署到 GitHub Pages

1. 在 GitHub 新建仓库（建议名 `whistler-blackcomb`，**Public**——免费账号的
   Pages 和 Actions 无限分钟都需要公开仓库），把本目录全部文件推到 `main` 分支。
2. 仓库 **Settings → Pages → Build and deployment → Source** 选
   **GitHub Actions**。
3. 打开 **Actions** 标签页，如提示启用 workflows 就点启用。推送会自动触发
   `Deploy to GitHub Pages`，部署完页面在
   `https://<你的用户名>.github.io/whistler-blackcomb/`。
4. 在 Actions 里手动跑一次 **Update lift status**（Run workflow）确认回退用的
   缆车数据文件抓取和部署都通。之后它每 15 分钟自动跑：抓缆车 → 提交数据
   文件 → 重新部署（只是代理的回退，不再是页面缆车数据的主来源）。

注意两个 GitHub 的规则（已在 workflow 里处理）：

- 用 `GITHUB_TOKEN` 提交的 commit **不会**触发其他 workflow，所以缆车 workflow
  在同一次运行里自己完成部署，不能指望数据提交去触发部署 workflow。
- 定时任务只在默认分支上跑，且 GitHub 的 cron 是尽力而为、可能晚几分钟甚至
  被丢弃——这正是缆车主数据改走 Cloudflare 代理的原因；它现在只维护回退
  数据文件，晚跑或漏跑不影响页面实时性。公开仓库 60 天无活动会停用定时
  任务（每 15 分钟的数据提交本身就是活动）。

## 本地开发

```bash
npm install
npm run dev          # 本地预览
npm run build        # 构建到 dist/
npm run fetch-lifts  # 手动抓一次缆车状态到 public/data/lift-status.json
```

## 数据说明与准确度

- 雪道是 OSM 中心线（不是雪道面），宽度按难度示意；长度/落差/坡度/坡向由
  高程模型计算。地形是约 35m 网格的真实高程，垂直放大 1.3 倍便于阅读。
- 雪质（粉雪/冰/普通/没雪）和选山推荐是模型推断：Open-Meteo 冻结线、新雪、
  降雨、分海拔气温/雪深合成坡向推算，不是雪面实测。
- 排队分钟只显示官方公布的值，没公布的不估算；代理和回退数据都拿不到、
  或数据超过 35 分钟没更新时，页面暂按未开放显示并注明，不拿旧等待冒充实时。
- 出发前请以 Whistler Blackcomb 官方雪报和巡逻队标识为准。

数据来源：© OpenStreetMap contributors（ODbL）· AWS Terrain Tiles / Mapzen ·
Open-Meteo · status.live 转发布官方缆车名单。

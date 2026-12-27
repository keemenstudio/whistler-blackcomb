# Whistler Blackcomb ⛷️ 3D 滑雪地图

Whistler Blackcomb 双山 3D 地图：真实地形、808 条雪道（按难度着色）、全部缆车
（实线=开放、虚线淡红=未开放，名字后带官方公布的排队分钟）、雪况热力图层、
五档实时天气（晴/多云/阴/雪/大雪驱动天空与降雪粒子），以及今日/明日选山推荐
（BC 时间 15:30 雪场关闭后自动切明日推荐）。

纯静态站点，托管在 GitHub Pages，数据全自动更新，不需要任何服务器：

| 数据 | 来源 | 更新方式 |
| --- | --- | --- |
| 地形 / 雪道 / 缆车线 | AWS Terrain Tiles 高程 + OpenStreetMap | 打包在页面里（`src/assets/`） |
| 天气 / 雪况 / 明日预报 | Open-Meteo | 浏览器打开页面时直连（CORS 允许），开着页面定时刷新 |
| 缆车状态 / 排队分钟 | 官方 lift board（经 status.live 转发布） | GitHub Actions 每 15 分钟抓取，写成 `public/data/lift-status.json` 并重新部署 |

天气不需要后台刷新：没人打开页面就不用刷，有人打开就是实时数据。缆车名单
不允许浏览器直连（status.live 没有 CORS 头），所以才用 Actions 定时抓成静态
数据文件，页面读文件即可，缆车状态最多延迟约 15 分钟。

## 部署到 GitHub Pages

1. 在 GitHub 新建仓库（建议名 `whistler-blackcomb`，**Public**——免费账号的
   Pages 和 Actions 无限分钟都需要公开仓库），把本目录全部文件推到 `main` 分支。
2. 仓库 **Settings → Pages → Build and deployment → Source** 选
   **GitHub Actions**。
3. 打开 **Actions** 标签页，如提示启用 workflows 就点启用。推送会自动触发
   `Deploy to GitHub Pages`，部署完页面在
   `https://<你的用户名>.github.io/whistler-blackcomb/`。
4. 在 Actions 里手动跑一次 **Update lift status**（Run workflow）确认缆车
   抓取和部署都通。之后它每 15 分钟自动跑：抓缆车 → 提交数据文件 → 重新部署。

注意两个 GitHub 的规则（已在 workflow 里处理）：

- 用 `GITHUB_TOKEN` 提交的 commit **不会**触发其他 workflow，所以缆车 workflow
  在同一次运行里自己完成部署，不能指望数据提交去触发部署 workflow。
- 定时任务只在默认分支上跑，且 GitHub 的 cron 是尽力而为、可能晚几分钟；
  公开仓库 60 天无活动会停用定时任务（每 15 分钟的数据提交本身就是活动）。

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
- 排队分钟只显示官方公布的值，没公布的不估算；缆车数据文件超过 35 分钟
  没更新时，页面暂按未开放显示并注明，不拿旧等待冒充实时。
- 出发前请以 Whistler Blackcomb 官方雪报和巡逻队标识为准。

数据来源：© OpenStreetMap contributors（ODbL）· AWS Terrain Tiles / Mapzen ·
Open-Meteo · status.live 转发布官方缆车名单。

<!-- Muse PR workflow test -->

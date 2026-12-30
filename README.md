# Release Radar · GitHub 版本监控台

自动盯住你关注的 GitHub 项目，一有新 Release 就提醒，不用每天挨个打开仓库页。

深色工业仪表盘风格，PC / 移动端自适应，中英双语，零第三方依赖，支持本地直接运行和 Docker Compose 部署。

## 特性

- **自动检测**：定时轮询 GitHub Releases API；首次添加只建立版本基线，不会把旧版本误报为更新；断网或限流时保留上次缓存。
- **主动提醒**：站内警报条与未读徽章、浏览器桌面通知、企业微信 / 钉钉 / Slack / Bark / 自定义 JSON Webhook。
- **信息完整**：Release Notes 渲染、构建产物下载列表（文件大小与下载次数）、星标热度刻度、检测历史时间线。
- **集中管理**：分组、搜索、状态筛选、排序、列表 / 卡片视图（视图选择持久化）、忽略指定版本、预发布版开关、单项目立即检查。
- **双语与响应式**：简体中文 / English 在设置中切换并持久化；PC 为完整表格通道，手机为紧凑卡片 + 底部快捷栏。
- **零依赖**：仅使用 Node.js 内置模块，无需 `npm install`、无需构建工具。
- **部署灵活**：本地 `npm start`，或用官方 Node 镜像 + 目录挂载的 Docker Compose，服务器不用装 Node。

## 快速开始（本地）

需要 Node.js ≥ 18：

```bash
npm start
```

打开 <http://127.0.0.1:3377/> 即可。首次启动会预置 6 个示例仓库（VS Code、Node.js、Docker Compose、Homebrew、Tailwind CSS、Vite），可在面板中随时移除或添加自己的项目。

支持环境变量：`PORT`（默认 `3377`）、`HOST`（默认 `127.0.0.1`）。

## Docker Compose 部署（推荐用于服务器）

不需要构建镜像、不需要在服务器安装 Node 环境：官方镜像 `node:22.14.0-alpine` + 挂载项目目录。

```bash
# 上传 release-radar-deploy.tar.gz 到服务器并解压
tar xzf release-radar-deploy.tar.gz
cd deploy
chmod +x start.sh
./start.sh
```

完整配置、更新、备份、Nginx 反代与排障说明见 [deploy/DEPLOY.md](deploy/DEPLOY.md)。

## 设置项

| 设置 | 说明 | 默认值 |
|---|---|---|
| 自动检查间隔 | 1 ~ 1440 分钟 | 15 分钟 |
| GitHub Token | 匿名额度 60 次/小时；配置只读 Token 后提升到 5000 次/小时 | 空 |
| Webhook 地址 | 发现新版本时自动推送 | 空 |
| 启动时立即检查 | 服务启动就跑一轮检测 | 开启 |
| 浏览器桌面通知 | 需首次在设置中点「测试通知」授权 | 开启 |
| 界面语言 | 简体中文 / English | 简体中文 |
| 默认视图 | 列表 / 卡片，切换后自动保存 | 列表 |

Token 与 Webhook 地址仅保存在本机 `data/config.json`，不会回显到页面，导出配置时也会自动清空（Webhook URL 自带设备密钥，等同于凭证）。

## Webhook 推送格式

按 URL 自动识别平台：

| URL 特征 | 推送格式 |
|---|---|
| `qyapi.weixin.qq.com` | 企业微信 Markdown |
| `oapi.dingtalk.com` | 钉钉 Markdown |
| `hooks.slack.com` | Slack text |
| URL 含 `bark` 或带 `type=bark` 参数 | Bark：`{ title, body, url, group, sound }`，点击通知直达 Release |
| 其他 | 自定义 JSON：`{ title, text, event }` |

设置弹窗里的「测试 Webhook」按钮会保存当前输入框地址并立即推送一条示例消息，用来验证连通性；「测试通知」只测浏览器桌面通知。

## REST API

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/state` | 获取完整状态（统计、仓库、历史、限流、设置） |
| `GET` | `/api/health` | 健康检查 |
| `POST` | `/api/repos` | 批量添加仓库（支持 `owner/repo` 与 GitHub 链接） |
| `PATCH` | `/api/repos/:id` | 修改分组 / 忽略版本 / 预发布开关 |
| `DELETE` | `/api/repos/:id` | 移除监控及对应历史 |
| `POST` | `/api/check` | 立即检查全部或单个仓库（可传 `{ "id": "..." }`） |
| `POST` | `/api/read` | 标记已读（`{ "all": true }` 或 `{ "id": "..." }`） |
| `PATCH` | `/api/settings` | 更新设置并立即重排检查计划 |
| `POST` | `/api/webhook/test` | 向已配置的 Webhook 推送一条测试消息 |
| `GET` | `/api/export` | 导出配置（已剔除 Token 与 Webhook 地址） |

## 目录结构

```
.
├── README.md                  # 项目说明
├── CONTRIBUTING.md            # 开发与提交约定
├── LICENSE                    # MIT 许可证
├── .gitignore                 # 排除运行数据、Token、.env 与临时产物
├── package.json
├── server.js                  # 零依赖 Node.js HTTP 服务与定时轮询
├── public/                    # 原生前端
│   ├── index.html
│   ├── style.css
│   ├── app.js
│   ├── i18n.js                # 中英双语词典
│   ├── favicon.svg
│   └── manifest.json
├── deploy/                    # 可直接上传服务器的 Compose 部署包
│   ├── docker-compose.yml
│   ├── .env.example
│   ├── start.sh
│   ├── DEPLOY.md
│   └── app/                   # 代码副本（空 data/ 挂载点）
└── data/                      # 本地运行数据（不提交）
    ├── config.json            # 仓库列表与设置，可能含 GitHub Token
    └── state.json             # 版本缓存、已读状态、发布历史
```

## 提交到 GitHub

```bash
git init
git status                     # 确认没有 data/、.env、Token 等敏感文件
git add .
git commit -m "feat: Release Radar GitHub 版本监控台"
git remote add origin https://github.com/<你的账号>/<仓库名>.git
git branch -M main
git push -u origin main
```

`.gitignore` 已排除本地 `data/`、`.env`、`demos/`、`.workbuddy/` 和打包产物；提交前仍建议再跑一次 `git status` 复核。

## 常见问题

**GitHub API 限流，提示约几分钟后恢复？**
匿名请求上限 60 次/小时，额度用尽时 `server.js` 会读取 GitHub 响应头 `x-ratelimit-reset`，把下一次检查临时安排在额度恢复后补查一次，之后恢复按设定间隔执行。填一个只读 Token 可基本避免。

**设了 1440 分钟间隔，为什么下次检查显示几分钟后？**
同上，属于限流恢复补查，不是设置失效；状态栏会明确标注「额度恢复后补查」。

**服务器在国内，容器访问 GitHub 超时？**
先按 [DEPLOY.md](deploy/DEPLOY.md) 的排障命令测连通性。当前代码使用 Node 原生 `fetch`，不读取 `HTTP_PROXY` / `HTTPS_PROXY`；若需普通 HTTP 代理，需要自行接入代理 agent。

**桌面通知没有弹出？**
浏览器需要授权一次：打开「设置 → 测试通知」并允许通知权限。

**Webhook / Bark 收不到推送？**
先点「设置 → 测试 Webhook」：若提示失败，会直接给出 HTTP 状态码或平台返回的业务错误码（如 `errcode`、`code`）；钉钉自定义机器人需选「关键词」并填 `GitHub`（不支持加签）；飞书等平台需经自建中转适配。

## 开发

见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## License

MIT

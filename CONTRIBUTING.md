# 开发与提交约定

## 本地开发

```bash
npm start        # 启动服务，默认 http://127.0.0.1:3377/
```

零第三方依赖，无需安装 npm 包。修改 `public/` 下的静态文件后刷新页面即可（`Cache-Control: no-cache`）；修改 `server.js` 需要重启服务。

## 目录职责

| 路径 | 职责 |
|---|---|
| `server.js` | HTTP 服务、GitHub 轮询、版本判定、限流退避、Webhook、持久化 |
| `public/` | 原生 HTML / CSS / JS 前端与双语词典 `i18n.js` |
| `deploy/` | Docker Compose 部署包（不构建镜像，直接挂目录） |
| `deploy/app/` | 与根目录代码同步的部署副本；每次改代码后需同步并重新打包 |
| `data/` | 运行态数据，**禁止提交** |

## 提交前检查

```bash
# 1. 语法检查
node --check server.js && node --check public/app.js && node --check public/i18n.js && bash -n deploy/start.sh

# 2. 部署配置校验（如本机有 Docker）
(cd deploy && docker compose config --quiet)

# 3. 同步部署副本并重新打部署包
cp server.js package.json deploy/app/
cp public/* deploy/app/public/
tar czf release-radar-deploy.tar.gz deploy
diff -q server.js deploy/app/server.js && diff -q public/app.js deploy/app/public/app.js

# 4. 敏感信息复核（匹配真实凭证，避免文档中的 webhook 字样误报）
git status --short
git diff --cached | grep -iE 'ghp_|github_pat_|webhook/send\?key=|robot/send\?access_token=|hooks\.slack\.com/services/|bark\.[^/]+/[A-Za-z0-9]{16,}' || true
```

**绝不能提交**：`data/config.json`、`data/state.json`、`.env`、任何真实 Token 或 Webhook 地址。

## 提交信息规范

采用 Conventional Commits 前缀，中文描述：

| 前缀 | 用途 |
|---|---|
| `feat:` | 新功能 |
| `fix:` | 修复缺陷 |
| `docs:` | 文档变更 |
| `style:` | 视觉 / 样式调整 |
| `refactor:` | 不改变行为的代码重构 |
| `chore:` | 部署配置、脚本、依赖等杂项 |

示例：`fix: 补全中文空状态文案`、`feat: 增加 Docker Compose 部署包`。

## 发布前同步清单

- `server.js`、`package.json`、`public/*` 与 `deploy/app/` 完全一致
- `release-radar-deploy.tar.gz` 已按最新代码重新打包
- README 与 `deploy/DEPLOY.md` 中的配置项、API、端口绑定与目录结构与实际代码一致
- `git status` 中无 `data/`、`.env`、Token 等敏感内容

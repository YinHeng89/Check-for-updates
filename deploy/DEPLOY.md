# Release Radar · Docker Compose 部署手册

一个不构建镜像、不安装 Node 环境的部署方案：直接运行官方 `node:22.14.0-alpine` 镜像，把宿主机项目目录挂载到容器 `/app`。代码和数据都在宿主机，改代码重启容器即生效。

## 1. 目录结构

```
deploy/
├── docker-compose.yml     # 核心配置：官方镜像 + 目录挂载
├── .env.example           # 环境变量模板
├── .env                   # start.sh 首次运行自动生成（不要提交到 Git）
├── start.sh               # 一键初始化并启动
├── DEPLOY.md              # 本手册
└── app/                   # 应用代码（挂载到容器 /app）
    ├── server.js
    ├── package.json
    ├── public/
    │   ├── index.html
    │   ├── style.css
    │   ├── app.js
    │   ├── i18n.js
    │   ├── favicon.svg
    │   └── manifest.json
    └── data/              # 运行时自动生成 config.json / state.json
```

只需把整个 `deploy/` 目录上传到服务器（例如 `/opt/release-radar`），无需 Dockerfile、无需 `npm install`。

## 2. 快速部署

```bash
# 1. 上传并进入目录
scp -r deploy/ root@服务器IP:/opt/
ssh root@服务器IP
cd /opt/deploy

# 2. 一键启动（自动写 .env、对齐目录权限、拉镜像、起容器）
chmod +x start.sh
./start.sh

# 3. 验证
curl http://127.0.0.1:3377/api/health
# 正常返回 {"ok":true,...}
```

浏览器打开 `http://服务器IP:3377/`。如果 `RR_BIND` 保持默认 `127.0.0.1`，只能本机或经反代访问，见第 7 节。

## 3. 配置说明（.env）

| 变量 | 默认值 | 说明 |
|---|---|---|
| `RR_BIND` | `127.0.0.1` | 宿主机监听地址。公网直开可改 `0.0.0.0`，但更推荐保持 `127.0.0.1` + Nginx 反代 |
| `RR_PORT` | `3377` | 宿主机访问端口 |
| `PUID` / `PGID` | 当前用户 | 容器运行用户 ID，必须与宿主机 `app/` 目录属主一致，否则写 `data/` 会 403 |
| `TZ` | `Asia/Shanghai` | 容器时区 |

修改 `.env` 后执行 `docker compose up -d` 生效。

**为什么不用改代码**：`server.js` 已支持 `HOST` / `PORT` 环境变量，且 `DATA_DIR` 基于 `__dirname`；compose 里传 `HOST=0.0.0.0`，挂载 `./app:/app`，数据与代码自然持久化。

## 4. 常用运维命令

```bash
docker compose up -d          # 启动
docker compose down           # 停止并移除容器（数据保留在 app/data）
docker compose restart        # 重启
docker compose ps             # 查看状态
docker compose logs -f        # 跟踪日志
docker compose logs --tail=100 # 查看最近 100 行
```

日志已限制单文件 5MB、最多 3 份，不会撑爆磁盘。

## 5. 更新代码

代码在宿主机，不涉及镜像重建：

```bash
# 从本地同步（在本地机器执行）
scp server.js package.json root@服务器IP:/opt/deploy/app/
scp public/* root@服务器IP:/opt/deploy/app/public/

# 在服务器重启容器
ssh root@服务器IP 'cd /opt/deploy && docker compose restart'
```

## 6. 迁移本机已有数据与备份

**迁移本机监控列表**：把本机 `data/config.json` 拷到服务器 `app/data/`（首次启动前或先停容器），重启即可沿用已添加的仓库、分组、设置与历史。注意 `config.json` 里可能含 GitHub Token，传输时用 scp，别放公开位置。

**备份**（只需备份 `data/`）：

```bash
tar czf rr-backup-$(date +%F).tar.gz -C /opt/deploy/app data
```

**恢复**：先 `docker compose stop`，解包覆盖 `app/data/`，再 `docker compose start`。

## 7. 公网访问与安全

面板设置里可保存 GitHub Token 与 Webhook，不要裸奔公网。推荐反代 + 基础认证 + HTTPS：

```nginx
server {
    listen 443 ssl;
    server_name radar.example.com;
    # ssl_certificate /path/fullchain.pem;
    # ssl_certificate_key /path/privkey.pem;

    auth_basic "Release Radar";
    auth_basic_user_file /etc/nginx/.htpasswd;

    location / {
        proxy_pass http://127.0.0.1:3377;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }
}
```

生成账号密码：`htpasswd -c /etc/nginx/.htpasswd admin`。

## 8. 排障清单

| 现象 | 排查 |
|---|---|
| 映射端口后访问 Connection refused | 确认 compose 里 `HOST: 0.0.0.0` 存在；检查 `RR_BIND`、防火墙与安全组 |
| 页面打不开但容器在跑 | `docker compose logs --tail=50`；`curl http://127.0.0.1:3377/api/health` |
| 写配置报权限错误 | `PUID/PGID` 与 `app/` 属主不一致，执行 `chown -R $PUID:$PGID app` 后重启 |
| 一直提示 API 限流 | 匿名额度 60 次/小时，在「设置 → GitHub Token」填只读 Token 提升到 5000 次/小时 |
| 容器访问 GitHub 超时 | 国内服务器先测连通性：`docker compose exec release-radar node -e "fetch('https://api.github.com/rate_limit').then(r=>console.log('HTTP',r.status)).catch(e=>console.log('ERR',e.message))"`。当前代码用 Node 原生 fetch，不读 `HTTP_PROXY`，如需普通 HTTP 代理需改代码 |

## 9. 什么时候才需要封装镜像

当前方案适合单机、快速改版、目录直挂。若以后要部署多台、内置代理配置，或只想挂载 `data/` 而把代码打进镜像，再写 Dockerfile 不迟；现有 compose 文件只需把 `image:` 换成 `build: .` 即可平滑过渡。

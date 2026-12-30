#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

if ! command -v docker >/dev/null 2>&1; then
  echo "错误：未检测到 docker，请先安装 Docker 与 Docker Compose 插件"
  exit 1
fi

# 首次运行生成 .env，并写入当前用户 UID/GID，避免容器写 data/ 出现权限问题
if [ ! -f .env ]; then
  cp .env.example .env
  if [ -n "${SUDO_UID:-}" ]; then
    _uid="$SUDO_UID"; _gid="$SUDO_GID"
  else
    _uid="$(id -u)"; _gid="$(id -g)"
  fi
  grep -vE '^(PUID|PGID)=' .env > .env.tmp
  printf 'PUID=%s\nPGID=%s\n' "$_uid" "$_gid" >> .env.tmp
  mv .env.tmp .env
fi

_puid="$(grep '^PUID=' .env | cut -d= -f2)"
_pgid="$(grep '^PGID=' .env | cut -d= -f2)"
_port="$(grep '^RR_PORT=' .env | cut -d= -f2)"

mkdir -p app/data
chown -R "$_puid:$_pgid" app
echo "容器用户 PUID:PGID = ${_puid}:${_pgid}"
echo "app/data 属主 = $(stat -c '%u:%g %a' app/data 2>/dev/null || stat -f '%u:%g %Lp' app/data)"

docker compose pull
# 必须 force-recreate：修改 .env 中 PUID/PGID 后，restart 不会重建容器的 user 字段
docker compose up -d --force-recreate
docker compose ps
echo ""
echo "Release Radar 已启动：http://127.0.0.1:${_port}/"

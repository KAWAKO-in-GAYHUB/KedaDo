#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

echo "==> 1. 拉取最新代码..."
git fetch --depth 1 origin main
git reset --hard origin/main

echo "==> 2. 重新构建并重启服务（保留 .env 与数据卷）..."
docker compose up -d --build

echo "==> 3. 清理悬空旧镜像..."
docker image prune -f

echo "==> 升级完成，当前容器状态："
docker compose ps

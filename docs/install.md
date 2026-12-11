# 安装与部署

宝拓 AI 创作工作台当前交付形态为独立 Web 应用，通过 Docker Compose 自托管；不需要安装 DeepSeek Harness 或 Electron。

## Docker Compose

准备 Docker Engine 与 Docker Compose v2：

```bash
git clone https://github.com/baotuo88/baotuo-gongzuotai.git
cd baotuo-gongzuotai
cp .env.example .env
```

在 `.env` 中设置 `PAIPIANGE_ADMIN_PASSWORD`（至少 12 位）、`PAIPIANGE_SESSION_SECRET`（至少 32 个随机字符），并生成独立备份密钥：`node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"`，将输出填入 `PAIPIANGE_BACKUP_KEY`。妥善保管该密钥；丢失后加密备份无法恢复。然后：

```bash
docker compose pull
docker compose up -d
```

服务默认映射到本机 `127.0.0.1:3033`（容器内部仍使用 8080）。远程使用时应由 HTTPS 反向代理提供 TLS，并将 `PAIPIANGE_COOKIE_SECURE=true`。SQLite、上传素材、导出与备份保存在 `paipiange-data` 命名卷。

容器通过 `/healthz` 执行 Docker 健康检查。查看服务状态和日志：

```bash
docker compose ps
docker compose logs -f paipiange
```

仓库主分支和版本标签由 GitHub Actions 构建并发布 GHCR 镜像。Compose 默认使用 `ghcr.io/baotuo88/baotuo-gongzuotai:latest`；首次推送后需等待 GitHub Actions 发布成功，再执行 `docker compose pull`。

## 本地 Node 运行

需要 Node.js 20 或更高版本、pnpm 9，以及 `better-sqlite3` 所需的本机编译工具链。

```bash
pnpm install
pnpm build
```

设置 `PAIPIANGE_ADMIN_PASSWORD`、`PAIPIANGE_SESSION_SECRET`、`PAIPIANGE_BACKUP_KEY` 后运行 `pnpm start`。运行服务需要可写的数据目录；视频渲染还需要 Chromium/Chrome 与 FFmpeg，可通过 `PAIPIANGE_BROWSER_PATH` 指定浏览器路径。

## 模型服务

首次登录后在设置中心添加 OpenAI 兼容文本/图片后端。模型 API Key 保存在服务端 SQLite 配置内，不会返回给浏览器。使用 ComfyUI 时，服务端必须能访问配置的 ComfyUI 地址；同机 ComfyUI 在 Compose 中可用 `http://host.docker.internal:8188`。

## 备份与升级

升级前创建应用备份或备份 Docker 卷；发布新镜像后运行 `docker compose pull && docker compose up -d`。SQLite 与媒体文件在卷内，重建容器不会清除它们。新应用备份使用 AES-256-GCM 加密；恢复时必须提供创建该备份时对应的 `PAIPIANGE_BACKUP_KEY`。旧版 `.sqlite` 备份仍兼容恢复，但未加密；修改密钥不会重加密既有备份。恢复应用内备份后按提示重启服务。

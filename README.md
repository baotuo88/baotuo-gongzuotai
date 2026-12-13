# 宝拓 AI 创作工作台（paipiange）

独立部署的本地优先 AI 内容创作 Web 工作台，支持文章与标题、图片、公众号图文、手绘漫画、童话书、素材管理、发布准备及本机视频渲染。无需 DeepSeek Harness；模型 API 在登录后的设置中心配置，密钥保存在服务器私有数据目录。

## 快速部署

需要 Docker Engine 与 Docker Compose v2。

```bash
git clone https://github.com/baotuo88/baotuo-gongzuotai.git
cd baotuo-gongzuotai
cp .env.example .env
```

编辑 `.env`，设置至少 12 位的 `PAIPIANGE_ADMIN_PASSWORD`、至少 32 位随机的 `PAIPIANGE_SESSION_SECRET`，并用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` 生成 `PAIPIANGE_BACKUP_KEY`。备份密钥必须单独安全保存；丢失后加密备份无法恢复。首次推送后，等待 GitHub Actions 发布镜像，然后拉取并启动：

```bash
docker compose pull
docker compose up -d
```

默认仅监听 `127.0.0.1:3033`（容器内部仍使用 8080）。在服务器部署时建议放在 HTTPS 反向代理后；配置代理启用 TLS 后，在 `.env` 设置 `PAIPIANGE_COOKIE_SECURE=true`。数据存于 Docker 命名卷 `paipiange-data`，升级或重建容器时不会随容器删除。若接入部署在宿主机上的 ComfyUI，容器内可使用 `http://host.docker.internal:8188`。

容器提供 `/healthz` 健康检查。首次启动完成后可用 `docker compose ps` 确认服务状态；日志可用 `docker compose logs -f paipiange` 查看。

Compose 使用 `ghcr.io/baotuo88/baotuo-gongzuotai:latest`。每次发布新版本后运行 `docker compose pull && docker compose up -d` 更新。

## 配置模型 API

首次登录后，进入设置中心添加文字、图片或语音服务，填写服务地址、密钥与模型名称。文字模型可使用 OpenAI 兼容接口（包括 Muse2API 对话）；图片模型支持 OpenAI 兼容接口或 Muse2API 异步任务模式。Muse2API 需自行部署并在表单中选择对应接口协议；参考图编辑暂由 OpenAI 兼容编辑端点或 ComfyUI 处理。密钥只发送到后端，并保存在私有 SQLite 配置中；不要放进 `.env`、浏览器代码、镜像或 Git 仓库。ComfyUI、自定义 TTS 与公众号能力可按各自服务情况配置。

使用远程文字或图片服务时，提示词、文章素材或图片会发送到你所配置的服务端；请先确认该服务的隐私与保留策略。Muse2API 仅接入对话与图片，不参与视频生成；视频仍由本机 Chromium / ComfyUI 出帧与 FFmpeg 本地合成。

视频出片在容器内由 Chromium 与 FFmpeg 本地渲染。它需要足够的 CPU、内存和临时磁盘空间；ComfyUI 图片出帧则需要容器能够访问所配置的 ComfyUI 服务。模型 API 或 ComfyUI 的网络可达性取决于容器所在网络。

## 本地开发

```bash
pnpm install
pnpm build
PAIPIANGE_ADMIN_PASSWORD='at-least-12-characters' PAIPIANGE_SESSION_SECRET='at-least-32-random-characters-here' pnpm start
```

Vite 开发服务器只用于页面调试；完整运行需先构建并启动独立 Node API 服务。构建和验证：

```bash
pnpm typecheck
pnpm test
pnpm build
```

直接启动服务需设置 `PAIPIANGE_ADMIN_PASSWORD`、`PAIPIANGE_SESSION_SECRET`、`PAIPIANGE_BACKUP_KEY`，然后运行 `pnpm start`。生产容器还包含 Chromium、FFmpeg 与 Linux 版 SQLite 原生模块。

## 架构

- `src/client`：React 单页 Web 客户端。
- `src/server`：独立 HTTP 服务、管理员会话和 OpenAI 兼容文本模型适配。
- `src/host`：可复用的存储、业务服务和 API 路由实现；已通过独立 Node 服务装配，不再加载 Harness 插件生命周期。
- `/data`：SQLite、素材、导出和备份的持久化目录。
- GitHub Actions：运行检查并构建容器；主分支推送及版本标签构建后发布 GHCR 镜像。

管理员密码提供单实例访问门槛，并非多租户账号系统。公开部署前必须配置 HTTPS、可靠备份及防火墙；不建议把服务端口直接暴露到公网。

## 隐私与安全

新生成的 SQLite 快照使用 AES-256-GCM 加密；旧 `.sqlite` 快照仍可恢复但未加密。恢复加密快照需要创建该快照时的 `PAIPIANGE_BACKUP_KEY`，修改密钥不会自动重加密旧快照。禁止提交 API Key、Access Token、Cookie、个人信息、创作内容、数据库、上传素材和备份。仅将脱敏示例配置纳入仓库；提交前检查暂存区和待提交文件。详见 [AGENTS.md](./AGENTS.md) 与 [SECURITY.md](./SECURITY.md)。

## 许可证

本项目为 MIT 许可证。随仓库分发的第三方视频引擎及素材遵循各自的许可，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

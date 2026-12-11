# 架构说明

宝拓 AI 创作工作台是一个单实例、自托管 Web 产品。前端由浏览器加载；独立 Node 服务托管静态页面、提供 API、管理登录会话并装配创作服务。应用不依赖 DeepSeek Harness、Cordis 或 Electron。

```text
浏览器（React SPA）
   │ 同源 /api/paipiange.* + HttpOnly 签名会话
   ▼
独立 Node HTTP 服务（src/server）
   ├─ 管理员登录与 API 会话校验
   ├─ OpenAI 兼容文本模型适配器
   └─ 业务 API 与任务队列（复用 src/host）
         ├─ SQLite + 私有媒体/导出/备份目录
         ├─ OpenAI 兼容图片、ComfyUI、TTS、公众号服务
         └─ Chromium + FFmpeg 本地视频渲染
```

## 主要目录

- `src/client/`：React 页面、样式和 Host API 客户端封装。
- `src/server/`：独立 HTTP 入口、管理员会话、静态资源托管和 OpenAI 兼容文本模型实现。
- `src/host/api/routes/`：按创作、生成、素材、发布、漫画、故事书等领域拆分的 API 路由。
- `src/host/storage/`：SQLite 数据库、迁移、Repository、备份和路径边界校验。
- `src/host/queue/`：可持久化生成任务及重启恢复。
- `src/host/imagegen/`、`textgen/`、`videogen/`、`comicgen/`、`storybook/`：业务生成和媒体服务。
- `src/host/videoEngine/`：随容器分发的本地视频引擎源码及模板。

## 服务启动

`src/server/index.ts` 创建 SQLite 存储和 `SettingsRepository`，从服务端读取文本后端密钥并构造 `OpenAiLlmService`。随后调用业务装配入口，注入一个 Node HTTP 路由载体、会话信任校验和模型服务。路由注册保持 Fetch `Request`/`Response` 约定，因此领域 API 可以复用既有测试与实现。

登录使用 `PAIPIANGE_ADMIN_PASSWORD` 验证密码；会话为带 HMAC 签名的 HttpOnly、SameSite Strict Cookie。业务路由由 Host connection 适配层统一验证会话。未登录只允许登录、会话状态、静态登录页面及不泄露数据的 `/healthz` 存活检查。生产部署需通过 HTTPS 反向代理并启用 Secure Cookie。

## 模型配置与数据

管理员在设置页添加 OpenAI 兼容的文本/图片后端。密钥只提交到同源服务端 API，保存于 `app_settings` 的私有 SQLite 文件，客户端使用脱敏投影。ComfyUI、TTS、公众号等服务也通过各自设置配置。

`PAIPIANGE_DATA_DIR` 指定数据根目录；Docker Compose 将其挂载为持久化卷。数据库、媒体、上传、导出、备份都留在卷内。新建数据库快照用独立的 `PAIPIANGE_BACKUP_KEY` 进行 AES-256-GCM 加密；旧 `.sqlite` 备份兼容读取但不加密。备份密钥丢失会导致新格式快照不可恢复，轮换密钥也不会自动重加密历史文件。活动数据库及其他数据仍依赖主机磁盘与数据卷权限保护；备份加密不替代磁盘加密。

## 视频渲染

容器在 Linux Node 中构建匹配 ABI 的 `better-sqlite3` 原生模块。运行镜像安装 Chromium 与 FFmpeg；本地视频链路由模型编写动画内容、无头浏览器逐帧渲染，再经 FFmpeg 合成。ComfyUI 出帧需要容器网络可达模型服务。视频任务应限制并发并预留 CPU、内存与临时磁盘。

## 验证

```bash
pnpm typecheck
pnpm test
pnpm build
docker compose build
```

Docker 镜像带有 `/healthz` 健康检查；CI 会构建并启动镜像，验证健康检查、登录和受保护 API。UI 验收覆盖 1280×774、窄屏与减少动画模式。涉及服务认证、密钥配置或容器构建时，还需做独立服务端到端检查。

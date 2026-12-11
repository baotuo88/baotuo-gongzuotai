# 常见问题排查

宝拓 AI 创作工作台是独立的自托管 Web 应用。安装和升级请先看[部署文档](./install.md)。

## 页面无法打开

- 查看服务状态：`docker compose ps`。
- 查看启动日志：`docker compose logs --tail=200 paipiange`。
- 检查 `.env` 中管理员密码至少 12 位、会话签名密钥至少 32 位，并确认服务端口未被占用。
- Compose 启动还要求 `PAIPIANGE_BACKUP_KEY` 为独立的 64 位十六进制密钥；可用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"` 生成。
- Compose 默认只监听本机 `127.0.0.1:3033`；容器内部端口仍为 8080。远程访问请通过 HTTPS 反向代理，并设置 `PAIPIANGE_COOKIE_SECURE=true`。

## 登录失败或登录后反复退出

- 确认登录密码与 `.env` 中 `PAIPIANGE_ADMIN_PASSWORD` 一致。
- 检查代理是否转发 Cookie；启用 Secure Cookie 后必须通过 HTTPS 访问。
- 登录尝试连续失败会触发短时限速；等待限速窗口结束后再试。
- 修改 `PAIPIANGE_SESSION_SECRET` 会使现有会话失效，需要重新登录。

## 模型连接或生成失败

- 在「设置中心 → 后端管理」检查 API 地址、模型名和密钥，并使用连接测试。
- 确认容器可访问该 API 地址；使用同机 ComfyUI 时，可将地址设为 `http://host.docker.internal:8188`。
- 模型 API 密钥保存在服务端数据卷内，不要写进镜像、浏览器配置或仓库文件。

## SQLite 或原生模块错误

- 官方镜像在 Linux 构建阶段编译匹配的 SQLite 原生模块。自定义镜像需在与运行镜像相同的 Node、系统和 CPU 架构中编译。
- 本地 Windows 开发需要安装 Node.js 对应的 C++ 构建工具后重新安装依赖；没有原生模块时，数据库相关测试无法运行。
- 升级前备份数据卷；遇到数据库错误时先停止写入并备份整个数据目录，再进行恢复或排查。

## 视频无法导出

- 确认已配置可用的文字模型，或为 ComfyUI 引擎配置了可访问的图片模型服务。
- 检查容器中的 Chromium 和 FFmpeg 是否可用，并为渲染预留足够内存、CPU 和临时磁盘空间。

## 数据迁移与恢复

SQLite、素材、导出和备份位于 `paipiange-data` Docker 命名卷。重建容器不会清除此卷。升级或迁移前先停止服务并备份数据卷；不要直接删除卷来处理启动问题。

新格式 `.sqlite.enc` 备份恢复失败时，确认 `.env` 中仍配置创建该备份时的 `PAIPIANGE_BACKUP_KEY`，并确认文件未被截断或修改。密钥不会存入数据库，无法通过重置管理员密码找回。旧 `.sqlite` 备份不使用该密钥，但文件本身未加密。

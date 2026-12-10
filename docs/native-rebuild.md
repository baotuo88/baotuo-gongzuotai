# SQLite 原生模块与容器构建

项目使用 `better-sqlite3`。与旧桌面插件不同，独立 Web 容器运行在标准 Linux Node.js ABI 下，不使用 Windows/macOS Electron 二进制。

正式 Docker 构建在 Linux Node 22 build stage 中安装编译工具、构建 SQLite 原生模块，并将该平台的二进制随 Web 服务打包；运行 stage 使用相同 Node 主版本加载它。请不要把 Windows 或 Electron ABI 的 `.node` 文件复制进 Linux 镜像。

本地开发环境由 `src/host/storage/nativeBinding.ts` 优先尝试当前平台的内置二进制，再回退到 npm 开发依赖中的标准 Node 原生模块。首次在 Windows 源码环境运行数据库测试时，如果没有匹配 ABI 的预编译包，需安装 Visual Studio C++ Build Tools，或在 Linux/macOS 开发环境运行数据库测试。

构建容器：

```bash
docker compose build --no-cache
```

如原生模块加载失败，检查 Node 主版本是否一致、build stage 是否完成 `better-sqlite3` 编译，以及 `lib/native/linux-<架构>/better_sqlite3.node` 是否存在。不要提交本地编译生成物或用户数据库。

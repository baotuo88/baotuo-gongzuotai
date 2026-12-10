# 拍片哥工作台 · AI 专属童话书 P0–P2 验收记录

> 记录日期：2026-12-08 | 分支：`feat/storybook` | 范围：P0 + P1 + P2（**P3 未开发**）

## 1. 构建与自动化回归基线

- **数据库迁移**：`v8 → v9`（P0 基础表与私有资产隔离）→ `v10`（P1 页面版本历史、导出记录、页码重排支持）→ `v11`（P2 双语译文、逐页音频缓存、阅读进度、私有音频用途与 `translation/narration` 任务关联）。真实临时 SQLite 升级测试验证原有创作、任务、模板、发布历史与外键约束完整保留。
- **`pnpm typecheck`**：通过（exit 0）。
- **`pnpm test`**：通过（exit 0），**60 个测试文件全部通过，514 项通过，1 项跳过**（跳过项为 Windows 非提权环境创建文件 symlink 权限限制；目录 junction 越界检查通过）。
- **`pnpm build`**：通过（exit 0），预览产物 `dist/` 与 DeepSeek Harness 原生插件产物 `lib/index.js` + `lib/client.js` 均构建成功。

## 2. 分阶段验证证据

### P0 — 核心生成闭环

- **已完成并验证**：
  - 共享预设/校验、SQLite v9、乐观锁仓库、Harness 鉴权 API、侧栏与首页独立入口、授权指纹与撤回取消、角色锁定/解锁与原照用途隔离、故事分镜严格 schema 校验与至多 1 次自动修复、每页独立持久化队列任务（图片并发上限 2）、任务完成回填与启动 reconcile、日志恢复定位、隐私边界。
  - **P0-27 实机无头浏览器验证**：使用真实本地 Host + `dist/` 与本机 `msedge.exe`（CDP）实测在线创建童话书，检查 `1280×774`、`390×844`、`375×812` 三个视口：均零横向溢出、全部可见按钮高度 ≥ 44px、窄屏三分区切换生效、键盘焦点可达、`prefers-reduced-motion: reduce` 生效、零控制台错误与未捕获异常。
  - **本机 DeepSeek Harness 同步与真实生图实测（2026-12-08）**：
    - 已将最新构建产物（`lib/`、`locale/`、`package.json`）同步至本机 `dsh` 顶层目录及 `.pnpm` 真实加载目录并重启 `DeepSeek Harness`（5 个进程运行中），实机数据库 `~/.dsh/paipiange/paipiange.sqlite` 自动完成 `v11` 迁移。
    - 经用户授权，在隔离临时工作区调用用户已配置的 OpenAI 兼容图片模型 `gpt-image-2.5-flare` 完成 2 张实机生图（未修改生产库，未记录任何 URL/凭据）：
      1. 角色设定图（`storybook.character.generate`）：成功，耗时 `21.2s`，产出 `1,447,604 B` PNG，温暖水彩全身像，无文字/水印/多余人物。
      2. 参考图编辑验证（`storybook.reference.verify`，携带第 1 张角色图调用 `/images/edits`）：成功，耗时 `21.2s`，产出 `1,434,953 B` PNG，`imageCapability.verified = true`；视觉抽检确认脸型、棕色短发、暖黄贝雷帽、薄荷绿背带裙、白衬衫与棕色小靴高度一致且无文字。
- **待实机 / 付费预算确认项（未用 Mock 冒充）**：
  - `P0-09`：已通过签名/10MB/4096px/Electron `nativeImage` 重编码净化逻辑与单测，尚待在已安装 DeepSeek Harness 界面内实测上传真实带 EXIF/GPS 照片并确认清除。
  - `P0-28`：本次严格遵循用户 1–2 张预算仅验证了角色图 + 参考图 `/images/edits`（共 2 张）；完整的 8/12 页全书真实生成、封面 + 至少 4 页跨场景人物一致性抽检及生成中重启恢复待后续放开预算时补充。

### P1 — 编辑、管理、统一排版与 PDF / HTML / ZIP 导出

- **已完成并验证**：
  - 作品库封面缩略图、派生状态、书名/主角昵称搜索、4 种排序、分页、独立副本复制（不复制原照与旧任务）、软删回收站、恢复与永久清理（含引用保护、任务 payload/result 脱敏及导出文件清理）。
  - 单页标题/正文 700ms 串行防抖自动保存（不失效插画）、乐观锁 409 冲突保留草稿、页面历史版本（每页最多保留 20 版并统计存储占用）一键恢复、正文页上移/下移重排、插入新页与删除页（封面固定第 0 页，删除自动取消关联任务）。
  - 统一排版模型（`src/shared/storybook/layout.ts`）：4:5 竖版（160×200mm）与方形（200×200mm）、单页与双页对页预览、中英字数统计、自适应字号与溢出预警。
  - **真实 PDF / HTML / Markdown / ZIP 导出实测**：复用本机 `msedge.exe` 无头 CDP + 环回 CSP（`script-src 'none'`）+ 仓库内置 SIL OFL 1.1 中文字体（`NotoSansSC-VF.woff2` / `SourceHanSerifSC-Heavy.woff2`）实测导出 **12 页正文 + 封面 = 恰好 13 页**真实中文 PDF（`%PDF-` 头、`/Type /Page` 计数 = 13），离线 HTML 与完整 ZIP 均不含原照、角色设定图、内部素材 ID 或外部 URL；缺页默认 422 阻止并支持显式草稿包。

### P2 — 翻页阅读器、有声绘本与中英双语

- **已完成并验证**：
  - 电子翻页阅读器（`StorybookReader.tsx`）：默认封面起读、单页/双页对页切换、键盘（`←/→/Home/End/Space/Esc`，不抢占输入控件）、触控滑屏、全屏、减少动画、邻页图片按需预加载、阅读进度持久化、退出释放音频资源；音频需用户主动点击、翻页停播、可选自动连播且末页停止、旧版音频绝不冒充当前版本。
  - 持久化 `TaskKind = 'audio'` 贯通数据库、队列（并发上限 2）、任务 API、生成日志筛选与恢复，不伪装成图片或视频。
  - **真实本地 TTS 引擎实测**：`WindowsSapiTtsProvider` 在本机离线调用系统语音 `Microsoft Huihui Desktop`（`zh-CN`）与 `Microsoft Zira Desktop`（`en-US`），实测产出合法 RIFF/WAVE 音频与真实时长，并验证跨语言音色硬拦截；同步复用 `ttsService.ts` 封装 `EdgeOnlineTtsProvider`（明确标注在线非离线并强制 `allowRemote` 授权）。
  - 中英双语翻译与失效隔离：`StorybookTranslationService.ts` 复用文字后端、严格校验 `pageId`/语言/安全文本；支持直接编辑译文（仅失效该语言音频，不改原文与插画）；修改原文同时标记译文与原语音频过期。
  - **双语 PDF 与离线有声 ZIP 实测**：实测生成 9 页中英双语 PDF（封面 + 8 正文）与离线有声双语 ZIP（含 `book.pdf`、`index.html`、`story.md`、`manifest.json`、`images/`、`audio/zh-CN/`、`audio/en-US/` 及语言切换控件），零外部 `http(s)://` 请求。

## 3. 遗留未验证项与 P3 门禁结论

- **未验证项**：
  1. 在已安装的 DeepSeek Harness 桌面端界面内实测真实照片上传与 `nativeImage` EXIF/GPS 清除（`P0-09`）。
  2. 完整 8 页与 12 页真实文字/图生图全书端到端生成、跨场景封面 + 4 页人物一致性人工抽检及生成中重启（`P0-28`）。
  3. macOS 平台的 PDF 与语音引擎实机验证（当前仅在 Windows 11 实机完成）。
- **是否允许进入 P3**：**否**。待上述实机与全书模型验收补齐并勾选 `P0-09`、`P0-28`、`P0-29`、`P2-14` 后，再启动 P3（MP4 动画绘本、批量定制订单、实体印刷模板）。当前仓库**未实现任何 P3 代码**。

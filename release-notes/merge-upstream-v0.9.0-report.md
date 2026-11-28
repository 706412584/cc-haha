# Merge Report — upstream v0.8.0 → v0.9.0 into Code Council

> 本报告记录本地合并验证，不代表发布。三组审查已完成；Windows 全量套件的基线差异见下文，远程门禁以 fork PR 为准。

## 合并边界

- fork 基线：`aef45738b`（v0.9.8 + PR #196 跨端 runtime 采纳）。
- 上游基线：`686f02f7c`（v0.8.0，本地 tag `upstream-v0.8.0`）。
- 上游目标：`a091cc8e6`（v0.9.0，本地 tag `upstream-v0.9.0`）。
- 合并基 `git merge-base` = `686f02f7c`，与上游 v0.8.0 tip 完全重合。
- 上游增量：41 个提交（含 5 个 merge），745 个文件，约 +94,520 / −5,400。
- fork 增量（自 v0.8.0）：1,225 个文件（560 新增 / 661 修改 / 4 删除）。
- 合并分支：`merge/upstream-v0.9.0`。

## 上游 v0.9.0 主要内容

- **Antigravity CLI (ACP) 集成**：服务端/桌面/H5/移动端接入本地 Antigravity CLI、原生 Composer、AskUserQuestion、mid-turn steering、Native Swarm、AGY slash 技能。
- **内置 Browser Use**：工作区/系统浏览器接管、按 Tab 隔离、BrowserActivityCard。
- **桌面 UI 重构 + V6C 纯中性主题**：globals.css token 重写、EmptySession/ActiveSession/Settings 改造。
- **订阅用量组件**：`usage-widget-preload.ts`、`usageWidgetWindow.ts`、官方用量服务。
- **云协议扩展**：Gemini / Vertex / Bedrock Converse / Azure OpenAI 端点与转换。
- **移动端 / H5**：workflow 查看、对话式提示词优化、Android 应用内 OTA。
- 索引：`SESSION_SUMMARY_PARSER_VERSION` 14 → 15（entry.type 兜底 role，触发重建）。

## 冲突与解算

55 个内容冲突文件 + 1 个 add/add（`release-notes/v0.9.0.md`）全部解算，`git diff --diff-filter=U` 为空，714 个暂存 TS/TSX 文件解析零诊断。

处置原则与结果：

- **保 fork**：`README.md`、`README.zh-CN.md` 与第一父提交逐字节一致；`release-notes/v0.9.0.md` 保留 fork 历史版本；不提交本地打包产生的 `preview-agent.js` 差异。
- **融合主题**：保留 11 套主题及启动背景映射。white/dark 跟随上游中性配色，其余 9 套补齐 `--cc-paper`、`--cc-paper-rgb`、`--cc-user-msg`，防止暗色主题的消息气泡回退到白底。
- **融合**：`desktop/package.json`（Code Council 品牌/`706412584` publish/`@ngrok/ngrok` external/plugin-seed + 上游 usage-widget-preload 与 `build:preview-agent`；lint 采用上游 eslint+tsc）。
- **chatStore**：保留 fork 思考增量分段缓冲（`PendingThinkingSegment`/`flushPendingThinkingDelta`），删除上游同名字符串缓冲，把上游新增调用点（sendMessage、tool_use_complete、message_complete、user_message 重放、status、content_start）改为 fork 接口；批处理测试按 fork 50ms 全缓冲语义改写。
- **服务端 Stop 逻辑**：保留 fork latch/instanceId 强制终止链，加入上游 `providerId !== ANTIGRAVITY_PROVIDER_ID` 守卫；imports 取并集。
- **服务端会话/代理**：接受上游 helper 重构（`resolveEntryMessageRole`、`SessionMetadataPatch`、云协议 handler），回植 fork 字段与缓存/裁剪/透传。
- **i18n**：5 份 locale 取键并集，保留 fork 文案与上游新键；键漂移与 main 一致（未新增漂移）。

## 合并过程中修复的真实缺陷

- `src/server/proxy/handler.ts`：`dispatchUpstream` 丢失 `async`，函数体含上游新增 `await`，导致 Bun 解析错误并连带 10+ server 测试失败。已补回。
- `desktop/src/components/controls/ModelSelector.tsx`：合并丢失 `SegmentedControl`、`Switch`、`ChevronRight`、`ShieldCheck` 导入及 `permissionModeLabel`/`onOpenPermissions` props。已补回（65 例绿）。
- `desktop/src/components/chat/StreamingIndicator.tsx`：fork 的“重试已等待时长”只落进 escalated 分支，quiet 分支丢失。已补回（38 例绿）。
- `desktop/src/components/chat/MessageList.test.tsx`：保留上游同步断言但丢了 fork `waitFor`（50ms 缓冲）。已改等待（308 例绿）。
- `desktop/src/pages/settings/ProviderSettings.test.tsx`：上游 Gemini/Vertex/Bedrock/Azure 新测试按 fork 文案适配（69 例绿）。
- `desktop/src/components/activity/SessionActivityPanel.tsx`：上游 `useEffect` 位于提前 return 之后，eslint `rules-of-hooks` 报错；上移 hook，行为不变。

- **Antigravity 生命周期**：补上进程 `instanceId`。ACP 回合中追加消息原先被 fork 的通用 CLI 注入提前截走；现在由当前 ACP 回合处理 steering，不替换回合所有者。Stop 向 ACP 发送正常取消，只有普通 CLI 的延迟强杀才排除 ACP。Linux 实测修复前 22/24、修复后 24/24，涵盖 Swarm 停止与恢复。
- **Android OTA**：客户端、桌面代下载和 Android 原生 URL 校验均指向 fork；没有放宽允许的 APK 路径。服务端更新 URL 测试先红后绿。
- **桌面细节**：恢复模型选择器权限入口及流式思考光标；9 套主题补齐语义色；费用面板按服务端毫秒契约显示（125,500ms 显示为 `2m 06s`）。清除历史重试的跨测试干扰，不靠固定延时或降低断言。

## fork 保护清单

按 `docs/FORK_CUSTOMIZATIONS.md` 对照，区分源码核对与运行测试：

- **A/B 品牌与 Provider**：两份 README 与第一父 blob 相同；英文版只增 ACP 说明；保留 Code Council 品牌、5 个 `deprecated` 墓碑、空 `featured` 集合与无推广的接口 AI。保留 xhigh、relay 重试、双向 thinking、OAuth 环境、自定义请求头保存与探针。
- **C/D 存储与断流**：保留 v9 幂等迁移、12MiB 历史、原子写恢复、增量 inspection、超限尾部 runtime 回读；保留流重试预算、耗时横幅、5 分钟权限清理、请求头透传、fable 回退、轮换与裁剪。
- **E/F 桌面与服务端**：保留经典主题、Office、文件树、图片标注、编排开关、MCP 热注入、权限重放、H5 隧道、停止栅栏和实例身份。跨端 runtime 采纳的回归测试仍在。
- **G/H 保删除与功能项**：未复活 `searchContentCommitWorker`、ToolSearch 强制启用或已撤销的 pending tool UI；合并不删除 fork 子系统。此清单不是所有功能已经真机验收的声明。

## 验证

- 服务端（分文件、沙箱、每文件 240s 上限）：
  - 通过：`sessionService.sessionListPerformance/metadata/runtimeSelection`、`providerModelCatalog`、`historyTrim`、`persistence-upgrade`、`conversationService.teamWorkers/migration`、`handlerTurnLimit`、`handlerUserAgentPassthrough`、`handlerUpstreamFailure`、`providers`（247 例）、`websocket-handler`（176 例）。
  - 与 main 基线一致的环境性失败（非回归）：`teams`（2 例，时序）、`sessions`（4 例，Windows 深路径/MAX_PATH）、`skills`（1 例，二进制 spawn）。
  - 合并独有 1 例：上游 Antigravity 会话测试断言 `C:/...` vs Windows `C:\...`，属上游按 Linux 编写，平台性差异。
  - Windows 的原生 `agy` 测试夹具只写 `#!/bin/sh` 包装器和 POSIX PATH。相同代码在 WSL Ubuntu 使用原生 Bun：ACP 24/24；普通 CLI 停止、重复停止和替换进程的 WebSocket 套件在 Windows 176/176。
  - Windows 全量 `check:server` 未完成：`traceCapture.bounds`、`imageDownload`、`execPromptHook`、`teleport/api` 长时间未退出；分文件结果不能替代全量 Linux CI。
- **桌面**：ESLint、`tsc --noEmit`、生产构建及 `dist/m` 的 H5 导出通过。Vitest 实际收集 783 个受 Git 跟踪的文件；分片和二分后 782 个产出结果，首次合计 12,785 通过、67 失败、12 跳过。另一个 `electron/services/dataMigration.test.ts` 单跑也会终止 Windows worker（fork 池 IPC 关闭；线程池退出码 `0xC0000409`）；第一父上得到相同原生退出码，不将此文件计为通过。
- **桌面 A/B**：相同 Windows 和依赖下，第一父归档复验，67 个失败中有 62 个在基线上同文件、同名用例亦失败。其余 5 个（思考光标 1、ACP 编排帧 2、Provider POST mock 2）均已修复并重跑通过；另修复了基线中工作流按钮标签及文档懒加载跨平台断言各 2 项。未改 CI 排除项，不宣称本地全绿。
- **针对性复验**：`chatStore` 与费用面板 462/462、聊天块与 Activity 84/84、Provider/ACP/文档懒加载 27/27、移动端及服务端 OTA 21/21。没有执行 Android 真机安装或 Kotlin 原生测试。
- **三组审查**：服务端发现的 ACP 进程身份和时长单位、桌面聊天发现的权限入口、页面/构建发现的主题 token 已处理。white/dark 采用上游视觉，四个经典主题保留。跨端广播未携带 `thinkingEnabled` 的后续工作未混入本次合并。

### 首轮远端 CI 回报

移除 `conversationService.ts` 中 5 个无引用的图片生成环境常量导入（实际配置仍由 `providerRuntimeEnv.ts` 管理）；移动端动画测试使用真实的纯数据调色板；`/goal` 回归测试不再清空不存在的模型能力缓存（fork 每次读取当前 provider 环境）。动画与死导入检查 29/29，Linux `/goal` 10/10；未更改断言或跳过列表。CLI core 标签仍按仓库的维护者审批流程处理。

> 注：本机根 `node_modules` 原本为空，桌面 tsc 因无法解析 `zod/v4`、`@modelcontextprotocol/sdk` 报错；执行 `bun install --frozen-lockfile` 后通过，属本地环境补齐，不影响仓库内容。

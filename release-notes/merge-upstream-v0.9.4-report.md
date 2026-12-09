# Merge Report — upstream v0.9.0 → v0.9.4 into Code Council

> 本报告记录本地合并与验证，不代表发布。Windows 全量套件的基线差异见下文；远程门禁以 fork PR 为准。

## 合并边界

- fork 基线：`90ad88728`（release/v0.9.9 分支顶端 = desktop 0.9.12；`main` 落后该线 27 个提交，无独有内容，本轮以 release/v0.9.9 为基线）。
- 上游目标：`b99ac357c`（v0.9.4，mobile 0.1.10；本地 tag `upstream-v0.9.4`——fork 自己的 `v0.9.4` tag 同名不同物，fetch 拒绝后按惯例取独立名）。
- 合并基 `git merge-base` = `a091cc8e6`（= 本地 `upstream-v0.9.0`，与上一轮合并的边界完全衔接）。
- 上游增量：101 提交（90 非合并），780 文件，约 +100,875 / −4,459。（勘误：早前把 `2276d91ab`/`fdec0f3da` 等 6 个提交当作「上游同 SHA 回流」，实际它们只存在于 fork 的 v0.8.0/v0.9.0 合并线与 fork 自己的 v0.9.4 tag——不在上游 `b99ac357c` 的历史里。上游 101 提交全部是新内容；fork 基线已含的相同功能（历史分页、会话轮换、store 恢复）在合并时按内容对齐，不产生二次冲突。）
- 合并分支：`merge/upstream-v0.9.4`。冲突 95 个文件（merge-tree 预演与实际完全一致）。

## 上游 v0.9.1→v0.9.4 主要内容（剔除回流后的新面）

- **独立服务端部署 / 远程桌面模式**（#2070 + `2529ff693`/`ce2883fdd`）：Docker/install.sh/一键配对、Cloudflare Tunnel host 模式、远程浏览器实时视图、ServerConnectionSettings 页。
- **Theme DIY 换肤**（#2069 等 7 提交）：自然语言主题、皮肤包、独立窗口、Antigravity 支持。
- **会话置顶**（#2076）、**任务完成提示音**（#2095）、**模型选择器键盘导航 + 选中回输入框**（#2108）、**中键关闭标签**（#2022/#2011）。
- **详细活动显示模式**（#2119/#2124）：activityDisplayModeStore（compact/detailed），ActivityGroup/ThinkingBlock/ToolCallGroup 按模式切换展开与预览。
- **#2103**：autoCompact 百分比阈值（`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` + provider 级 `autoCompactPercent`）+ 出站会话 ID 隔离（`requestSessionIdentity.ts`：querySource/agentId 派生 UUIDv5；`x-cc-haha-trace-session-id` 内部头）。
- 其余：Agent Teams 修复链、Magpie 对齐（`2eb1c0af6`，含 `getMagpieState`/批量导入 API）、shell stdin 死锁与 win32 tree-kill（`c0dd6d0f5`）、跨 provider plan 审批权限模式同步（`995eab2d7`）、退出登录后 AskUserQuestion 卡片重开修复（#2123）、README 赞助位（ModelGo，fork 剔除）。

## 冲突与解算

95 个内容冲突文件全部解算，`git diff --diff-filter=U` 为空。

处置原则与关键融合：

- **保 fork**：README/desktop README/package.json（品牌与版本 0.9.12）、四个 release-notes add/add（v0.9.1~v0.9.4 为 fork 同名发布史）、tray/menu/notificationSmoke/title 的 Code Council 字样、index.html CSP 与 title、`untranslatedText` 白名单、shell.ts 的 async Windows 安全路径（`assertLocalWindowsPath`/`assertSafeWindowsPath`/deps 注入，与上游同步版 `normalizeRevealPath` 冲突时全保 fork）、`writeIndex` 的 `writeJsonFileAtomic`、`writeFileAtomic`（desktopUiPreferences）、`PROVIDER_ENV_KEYS` 体系（fork 的 `isManagedProviderEnvKey` 中央清单 + `CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` 并入 `PROVIDER_MANAGED_ENV_VARS`）、`mergeActiveProviderManagedEnv`（保留 fork 索引读取 + 上游 desktop-OAuth 早退守卫合并进函数体）。
- **融合**（双方语义都保留的典型）：
  - `$SESSION_ID` × #2103：上游在 CLI 侧派生 per-agent/aux 出站 ID（`X-Claude-Code-Session-Id` 变派生值），fork 的 `forwardClientHeaders` 继续以入站会话 ID 替换占位符——两个机制位于不同层、互不覆盖，合并即融合；sessionRotation 状态按派生 ID 键控（每子流独立 25 次上限）。
  - ThinkingBlock：detailed 模式走上游 #2119 语义（live 展开、settle 折成 preview 行、#2084 的 `useLayoutEffect` 同步 pin 与 `useScrollEdgeFade`）；compact 模式走 fork 硬 pin（live 展开 + `thinkingAutoCollapse` 设置）。`defaultExpanded = isDetailed ? (isDetailed && isActive) : (!thinkingAutoCollapse || isActive)`。
  - ActivityGroup：`collapsed = pinnedCollapsed ?? !(isLive || isDetailed)`（fork live-open ∪ 上游 detailed-open）；桌面表头 live-label 仅在 detailed 或折叠态显示（fork：展开的 compact run 行里已有步骤名，表头不重复）；手机 sheet 分支保持上游恒显。
  - ToolCallGroup：fork `useEdgeAutoExpanded` 保留为主展开机制（`initiallyExpanded` 并入 isDetailed）；上游 `useExpandableCardState` 未被引用故删除；预览 modal 融合 fork 20k 截断体 + 上游 scrollFade/resolvePreviewImageSrc/InlineImageGallery。
  - Sidebar：整取上游 sidebarTransition 双层动画 + 置顶 + 左右侧栏结构，回植 Code Council wordmark ×2、GitHub 706412584 ×2；会话卡片右键菜单/批量导出/复制路径（fork 硬 pin）自动保留。
  - ws/handler：fork 的 admission 队列 Antigravity steering（`trySteerAntigravityPrompt`）保留，上游 handleUserMessage 主体内的重复内联 steering 块删除（fork 入口先执行且 delivery 守卫已在）；`restartSessionWithRuntimeConfig` 同时保留 fork 的 idle 广播与上游的 `permission_mode_changed` 广播；`#2098` 的 turnSettled 注册时机取上游。
  - conversationService：`cancelAutoQuestionAnswer` 取上游 `hadActiveDeadline` 条件 + 保留 fork `armQuestionDeadline` 重挂；Antigravity 启动去重（上游带 worktree 支持的分支已自动合入，删除 fork 旧分支，保留 prompt 解析）。
  - publicAccess（server/electron）：fork 的 `proxyMode`（隧道代理隔离硬 pin）与上游 quiet/`confirmOriginVerified` 融合为并集；`RemoteAccessDiagnosticContext` 类型取 `{ attemptId; quiet?; proxyMode? }` 并集。
  - i18n：键并集、fork 文案优先；上游 `launchAtLogin`/`preventSleep` 键与 fork 已有同名（引号形态不同）撞键——去重保留 fork 行。
  - ModelSelector：上游键盘导航 IIFE/orchestrator 组（`Network` 图标、`completeModelSelection` 回焦）与 fork 权限入口、`isOpenAIFormatSavedProvider` Fast 开关、`openAIFastMode` 保留分支并存。
- **取上游**：sessionService 的 `deleteSession`/`deleteSessionFile`（多文件互斥 + 置顶清理 + `antigravityAppendTargets`，回植 fork `invalidateReadCache`）；`getSessionTitleMetadata` 新 API；InspectionFoldState 增加 `nativeSessionId` 字段与续读（fork fold-seed 机制不变）；`e8b3c536a` 远程服务端整块（router/index/adapters/mcp/skills 的上游新端点并集 fork 端点）。
- **剔除**：ModelGo sponsor preset（`944ba5e11`，B 节去广告策略）+ 其两处测试；`ATLAS` 墓碑 `deprecated: true` 采纳（上游主动下架，与 fork 策略一致）。

## 合并过程中修复的真实缺陷

- `AskUserQuestion.test.tsx`：两侧 suite 拼接丢失 `it.each` 的 `finally`/闭合链（顶层 describe 少 2 层闭合）——恢复完整闭包链。
- `skills.ts`：`installCatalogSkill`/`uploadSkill` 两个函数被 git 误配对成一块（fork 的 catalog 安装体挂在上游 uploadSkill 签名下）——两函数按各自基线重建。
- `mcp.ts`/`adapters.ts`/`print.ts`/`updater.ts`/`main.ts` 等 12 处拼接丢换行/括号（混合 CRLF/LF 环境下字符串 replace 极易漏）——逐一按字节级修复并过 `bun build --no-bundle` 语法门。
- `capabilities.ts`：上游 validator 块插入导致 `booleanPayload`/`hasOnlyKeys` 重复声明——去重。
- `composerAttachments.ts`：`filesToComposerAttachments` 双实现（上游带 `withDesktopImagePreviews` 版保留，fork 旧版删除）。
- `chatStore.ts`：`DisplayAttachmentRef` import 与 fork 本地类型撞名（保留本地）、`getDisplayAttachmentPreviewUrl` 死函数删除。
- `useCapabilityMenu.ts`：fork `isDesktop`（browserUse 桌面守卫）定义与 `getDesktopHost` import 丢失——回植。
- `H5AccessSettings.tsx`：块1 取上游时误删 fork `h5AccessApi`/`H5Tunnel*`/`findCloudflareTunnelToken` import——回植；早前一次门控插入位置错误（import 区）——移除。
- 品牌链接：`ServerSetupGuideModal`/`remoteBrowserInstallCommand`/`markdown.test`/`urlBoundary.test` 的 NanmiCoder/cc-haha URL 全部改指 `706412584/cc-haha`（上游新功能的部署指南对 fork 用户无效）。

## fork 保护清单（按 docs/FORK_CUSTOMIZATIONS.md）

- **A 品牌**：两份 README 与第一父一致；wordmark「Code Council」×2（Sidebar 分层结构内）；GitHub 链接全库 `706412584/cc-haha`（含新增的部署指南/远程浏览器安装命令）；Android OTA 三锚点上游未动。
- **B Provider**：6 个 deprecated 墓碑（+上游新增 atlascloud）；接口AI 无广告可选；ModelGo 剔除、`featuredIds === []`；xhigh/relay 重试/`thinking` 透传/探针身份（`probeClientHeaders`/15s 超时/customHeaders）/$SESSION_ID 占位符派生/身份模板下拉/热刷新全部存活（四套测试 41 例绿）。
- **C 存储**：fold-seed 增量 inspection（含 `nativeSessionId` 扩展）、12MiB、`invalidateReadCache`（含批量 append 路径）、`sourceAnchors` 缓存失效、超限尾部 runtime 回读。
- **D 断流**：流重试预算/横幅、轮换（`SESSION_LIMIT_ERROR_CODE`）、历史裁剪（`TURN_LIMIT_ERROR_CODE`/`trimHistoryForTurnLimit`）、auto-compact（`maybeAutoCompactAfterTurnLimitError` 3 处引用）。
- **E 桌面**：聊天记录区可见性全套（ActivityGroup/MessageList/ThinkingBlock 390 例绿）、`useEdgeAutoExpanded`、`thinkingAutoCollapse` 开关、Oniguruma、Material Symbols、`var(--chat-content-max-width)`、图片标注流、四套经典主题。
- **F/G**：MCP 热注入/权限重放/H5 隧道（proxyMode + quiet 融合验证）；未复活任何保删除项。

## 验证（本地 Windows）

- **桌面**：`tsc --noEmit` 全量通过（0 错误）。测试：ThinkingBlock 17、ActivityGroup 34、活动可见性全套（ActivityGroup+MessageList+ThinkingBlock+ToolCallGroup+images+rerender）390/390、composerAttachments/AskUserQuestion/generalSettings/Sidebar.test/ModelSelector.test/ProvidersSettings.test 通过。
- **服务端**（bun test 分文件）：sessionRotation+handlerUserAgentPassthrough+clientIdentityTemplates+requestSessionIdentity 41；historyTrim+handlerTurnLimit+conversationService.autoCompact 42；provider-presets 28（删 ModelGo 用例）；providerModelCatalog 52（同）；sessionService.metadata+sessionHistoryContext 20——全绿。
- **语法门**：全部解算过的服务端文件过 `bun build --no-bundle`。
- 本地 `bunx tsc`（7.0.2）对根 tsconfig 报 TS5102/bun-types——基线同样报，属本地工具链版本噪音，非合并回归；以 desktop tsc + 分文件语法门 + 测试为准。
- **未跑**：Windows 全量 `check:server`（基线已知 4 个长尾不退出文件）、桌面全量 783 文件收集、ACP 夹具 POSIX 套件、远程 CI。待 PR 门禁。
- 已知环境性限制沿用 v0.9.0 合并报告（teams/sessions/skills 的 Windows 基线失败项未复验）。

## 后续

- PR `merge/upstream-v0.9.4` → fork 主仓库，CI（Linux）为远程门禁。
- FORK_CUSTOMIZATIONS.md 需补登：`requestSessionIdentity` 融合语义（上游 #2103 派生 ID × fork 占位符派生互不覆盖）、ActivityGroup/ThinkingBlock 的 detailed/compact 双语义、Sidebar 分层结构内的 wordmark 位置更新、部署指南 fork 链接。
- 上游 `e8b3c536a` 引入的 server deploy 目录与 `034c81275` 品牌文案（`bin/cc-haha` 别名、用户可见 cc-haha 文案）未逐字审——发布前抽检用户可见字符串。

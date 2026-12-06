# Fork 定制清单（Code Council Customizations Inventory）

> **用途**：上游合并时对照的唯一权威清单。每项含文件锚点与验证方法。
> **维护规则**：新增 fork 定制时同步登记；合并报告（`release-notes/merge-upstream-vX-report.md`）的「保护清单」节按本清单生成；发现合并丢失后必须把该项的锚点回填本清单。
> **最后核对**：2026-12-01（v0.9.9 发布准备期：补登 0.9.9 的 fork 修复与新功能，B/C/E/F 节标「v0.9.9」的各行）；此前 2026-11-21（fork v0.9.1 基线与上游 v0.7.9 合并，本地验证细节见本轮合并报告）

## 使用方法（每轮上游合并）

1. 合并前：`git diff <merge-base> main -- <锚点文件>` 生成 fork 侧基线快照。
2. 冲突解决时：逐项核对下表锚点，取向三类——**保 fork** / **取上游+回植 fork 点** / **保删除（不复活上游功能）**。
3. 合并后审查：按「验证」列逐项跑 grep/测试；任何一项丢失立即 `fix(merge)` 并回填本清单。
4. CLAUDE.md 的 7 条硬 pin 是本清单的子集（标记 ★）。

---

## A. 品牌与链接（硬 pin ★）

| 定制 | 锚点 | 验证 |
| --- | --- | --- |
| ★ README.md / README.zh-CN.md 永不被上游覆盖（Code Council 品牌、定制节、fork 链接） | `README.md`、`README.zh-CN.md`、`README.en.md` | `git diff <merge-base> main -- README.md README.zh-CN.md` 预期仅 fork 侧有改动；冲突一律取 fork |
| README.en.md 跟随上游内容性更新（上游英文版）：头部 NanmiCoder 徽章链接、上游自有赞助横幅（v0.7.5 Modelflare）**豁免/保留**；去广告锚点仅限 providerPresets.json；tokenUsage 分享图默认署名须指向 fork repo | `README.en.md`、`desktop/src/features/tokenUsage/useActivityProfile.ts:13` | `grep -c NanmiCoder README.en.md` 与 fork HEAD 计数一致即可；`grep 706412584 useActivityProfile.ts` 应为 1 |
| ★ Code Council wordmark | `desktop/src/components/layout/Sidebar.tsx:1146`（`Code <span>Council</span>`；AppShell.tsx 无 Council 字样，2026-10-28 核实） | grep `Council` Sidebar.tsx |
| ★ 全库 GitHub 链接指向 `706412584/cc-haha` | 全库 | `grep -rn "NanmiCoder/cc-haha\|anthropics/claude-code" --include="*.md" --include="*.ts"`（排除 node_modules/release-notes 历史报告）应为 0 |

Android OTA 的三处仓库锚点必须一起核对：移动端 `mobile/src/core/androidUpdateModel.ts`、代下载服务 `src/server/services/mobileUpdateService.ts`、Android 原生 `UpdaterUrlPolicy.kt` 的清单地址和 APK 路径白名单。三者都必须指向 `706412584/cc-haha`，不得放宽原生仓库校验。

## B. Provider 体系

| 定制 | 锚点 | 验证 |
| --- | --- | --- |
| ★ preset 墓碑：teamorouter / xuanshuapi / fennoai / qiniuai / shengsuanyun `deprecated: true` | `src/server/config/providerPresets.json` | python json 解析列 deprecated id，应为上列 5 个 |
| 接口AI（jiekouai）可选、无广告 | `providerPresets.json:147` | 无 `deprecated`、无 `featured`、无推荐码 |
| 去广告策略：上游赞助位剔除（aruhub 无 sponsor 星标；opencode-go 无 `?ref=`） | `providerPresets.json` | grep `?ref=`、`Sponsor`、`aria-label="Sponsor"` 为 0；`featuredIds === []`（`desktop/src/config/providerPresets.test.ts`） |
| 中性 promoText 保留（zhipu 邀请链接、LM Studio/Ollama 配置说明） | `providerPresets.json:67,441,460` | 合并 diff 审查时不误删 |
| ★ relay 重试：`get_channel_failed` + `api_error` 5xx | `src/services/api/withRetry.ts:294-298,1087,1095` | grep `get_channel_failed` 非零；`withRetry.test.ts` 对应用例绿 |
| ★ `thinking` 透传（reasoning_content / reasoning 双向） | `src/server/proxy/transform/openaiChatToAnthropic.ts:35-37`、`anthropicToOpenaiChat.ts` | grep `reasoning_content`；上游合并不得条件化该透传 |
| ★ `xhigh` 推理档（K3/兼容模型），含 ultracode/max 档位 | `src/commands/effort/effort.tsx:30`、`src/server/services/providerRuntimeEnv.ts`（grep `xhigh_effort`） | ModelSelector / ReasoningEffortPopover 测试绿 |
| Provider 运行时环境官方账号分支（OpenAI/Grok OAuth runtime env） | `src/server/services/providerRuntimeEnv.ts` | grep `buildOpenAIOfficialRuntimeEnv`、`buildGrokOfficialRuntimeEnv` |
| Provider compat/thinking 徽章 + media proxy 步骤标签 | `desktop/src/pages/settings/ProviderSettings.tsx` | 合并 diff 目视 |
| Provider 编辑面板自定义请求头 textarea（写入 `env.ANTHROPIC_CUSTOM_HEADERS`,可覆盖 UA)；非默认服务商与新建表单只显示该服务商自己的请求头，不回落到共享 `settings.json`（那里是默认服务商的） | `desktop/src/pages/settings/ProviderSettings.tsx`(`readCustomHeadersFromSettingsJson` / `updateSettingsJsonCustomHeaders`；合并共享设置处 `if (!writesManagedSettings) delete cleanedEnv.ANTHROPIC_CUSTOM_HEADERS`) | `ProviderSettings.test.tsx`「provider custom request headers editor」7 例绿;5 份 locale 同步 `settings.providers.customHeaders*` |
| `SavedProvider.customHeaders` 持久化到 provider 数据（非默认 provider 也能存;`buildProviderManagedEnv` 写回 env 防 sync 覆盖) | `src/server/types/provider.ts`(3 处 schema)、`src/server/services/providerRuntimeEnv.ts`(return 末尾)、`desktop/src/types/provider.ts`(3 处) | `provider-runtime-env.test.ts` 3 例新测试绿 |
| ★ 探针携带 `customHeaders`：测试连接 / 获取模型直连上游（不经 proxy），白名单网关（agentrouter、xingchiapi）否则对**探测**假 401 而真实聊天正常；用户头覆盖 preset 头，凭据与 BLOCKED 头始终后写 | `src/server/proxy/upstreamHeaders.ts`(`parseCustomHeaderLines`)、`src/server/services/providerService.ts`(`testProviderConfig`/`fetchUpstreamModels`)、`src/server/services/providerModelCatalog.ts`(`fetchProviderModels`)、`desktop/src/pages/settings/ProviderSettings.tsx`(`handleTest`/`handleFetchModels`/`savedConfigUnchanged`) | `providerService.test.ts`「testProviderConfig custom headers」4 例、`providerModelCatalog.test.ts`「forwards the provider customHeaders…」、`upstreamHeaders.test.ts`「resolveUpstreamHeaders」绿 |
| ★ 探测请求默认带 Claude Code 客户端身份（v0.9.9，2026-12-01）：「测试连接」「获取模型」直连上游，原先不带任何身份，实际 UA 是 `Bun/x.y.z`，被只服务编程客户端的网关拒绝（星驰 Claude 模型回 403 `client_not_allowed`「本站 Claude 模型仅支持 Claude Code 客户端使用」；其 OpenAI 端点回「本站仅支持编程客户端使用」），而真实聊天正常。现在打底带 `User-Agent: claude-cli/<版本> (external, cli)` 与 `x-app: cli`；Claude 格式的「测试连接」请求体再带一句 system 身份前缀——星驰过了 UA 之后还查请求体，只补 UA 仍 403，`system` 里有 Claude Code 身份块之一才放行（tools、metadata、thinking、`max_tokens`、其他头都不影响；2026-12-01 实测）。优先级：默认身份 < preset 头 < 用户 `customHeaders` < 凭据。**不带计费归因块**（`x-anthropic-billing-header`，里面的 `cch` 是 CLI 逐请求签发的客户端校验令牌，探测不伪造） | `src/server/proxy/upstreamHeaders.ts`(`probeClientHeaders` / `probeSystemBlocks`)、`src/server/services/providerService.ts`(`testProviderConfig` 的 `declaredHeaders`、`buildDirectTestRequest` 的 anthropic 分支、`testProxyPipeline` 的 Anthropic 直发分支、`fetchUpstreamModels`)、`src/server/services/providerModelCatalog.ts`(`fetchProviderModels`)、`src/utils/userAgent.ts`(`getClaudeCliUserAgent`)、`src/constants/claudeCodeCompatibility.ts`(`CLAUDE_CODE_SYSPROMPT_PREFIX` 等三个前缀；`constants/system.ts` 从这里取) | `providerService.test.ts`「testProviderConfig client identity」4 例 +「fetchUpstreamModels client identity」1 例、`upstreamHeaders.test.ts`「probe identity」2 例、`providerModelCatalog.test.ts`「presents the CLI as the client…」、`http.test.ts`「getClaudeCliUserAgent」绿；grep `probeClientHeaders` 在 providerService.ts 应为 3 处（1 处 import、2 处调用） |
| 测试连接超时 15 秒（v0.9.9，2026-12-01）：直连探测与 proxy 管线两步各自最多 15s，不再沿用 `aiRequestTimeoutMs`（首 token 预算，默认 600s）。编辑弹窗的「测试连接」和服务商列表卡片的「测试」走同一个服务端函数；前端请求超时是 120s，不受影响。「获取模型」一直是 15s（`FETCH_TIMEOUT_MS`） | `src/server/services/providerService.ts`(`CONNECTIVITY_PROBE_TIMEOUT_MS`；`testConnectivity` / `testProxyPipeline` 的 `AbortSignal.timeout` 与超时文案) | `providerService.test.ts`「gives up after 15 seconds…」「the proxy-pipeline step gets the same 15 seconds」绿；grep `aiRequestTimeoutMs` 在 providerService.ts 应只剩 `fetchUpstreamModels` 的 2 处与 1 处注释 |
| ★ 请求头客户端身份模板下拉（v0.9.9 后，2026-12-04）：编辑弹窗请求头区新增「客户端身份」下拉，一键填入 Claude Code CLI 或 Codex CLI 的整套身份头（zzzcoding 系网关查 `originator`+`X-Codex-Beta-Features`，缺了 403 "only allows Codex official clients"）。模板是纯填表助手不持久化，Codex 的 `session_id` 每次应用生成一次并随服务商保存；`User-Agent` 必须与 CLI 同大小写（否则 SDK 会把两个 UA 用 ", " 拼接而不是替换） | `src/shared/clientIdentityTemplates.ts`(`CLAUDE_CODE_IDENTITY_HEADERS`/`codexIdentityHeaders`/`detectIdentityTemplate`)、`desktop/src/pages/settings/ProviderSettings.tsx`(`identityTemplate`/`handleIdentityTemplateChange`)、5 份 locale `settings.providers.identityTemplate*` | `clientIdentityTemplates.test.ts` 5 例、`ProviderSettings.test.tsx` 身份模板 4 例绿 |
| ★ 服务商请求头回合前热更新（v0.9.9 后，2026-12-04）：保存服务商 `customHeaders` 后，绑定该服务商的运行中 CLI 会话在下一回合开始前收到 `update_environment_variables` 更新 `ANTHROPIC_CUSTOM_HEADERS`（与 API key 轮换同机制）；CLI 每次模型请求重建 API 客户端并读 process.env，无需失效缓存。空串=清除。前提修复：`ANTHROPIC_CUSTOM_HEADERS` 加入 `PROVIDER_MANAGED_ENV_VARS`（`managedEnvConstants.ts`），防共享 settings.json 的激活服务商旧值覆盖 spawn env——此前非激活服务商的会话启动即被覆盖回旧请求头 | `src/server/services/conversationService.ts`(`SessionProcess.providerCustomHeaders`、`refreshProviderCredentialsBeforeTurn` 的 headersChanged 分支)、`src/utils/managedEnvConstants.ts`(`PROVIDER_MANAGED_ENV_VARS` 含该键) | `conversationService.providerCredentials.test.ts`「saved custom headers…」「clearing custom headers…」「a headers edit alone…」「CLI environment update replaces the client identity…」4 例、`managedEnv.test.ts`「does not let settings replace host-owned provider custom headers」绿 |
| ★ 换模型状态反馈（v0.9.11，2026-12-04）：`restartSessionWithRuntimeConfig` 成功/失败路径的 `status:idle` 与错误改用 `sendToSession` 广播（此前只发 `sendMessage(ws)` 给发起切换的连接，重连窗口收不到、spinner 永远「思考中」——「暂停→换模型→继续卡死」报障的一半）；用户回合在 `waitForRuntimeConfigHandlers` 前若检测到 runtime 切换在途（`runtimeConfigHandlerPromises`/`runtimeTransitionPromises` 命中）及两个 `waited` 重发点发 `verb: 'Switching model'`，前端 `StreamingIndicator` 经 `serverVerb.Switching model` 翻译显示「正在切换模型」 | `src/server/ws/handler.ts`(`restartSessionWithRuntimeConfig` 的 sendToSession、`handleUserMessage` 的 Switching model 分支、`waitForRuntimeTransitionBeforeUserTurn` 两处 verb)、5 份 locale `serverVerb.Switching model` | `runtimeSwitchStatus.test.ts` 2 例（idle 广播到非发起端、切换等待期间 verb 且 swap 落定后回合继续）绿；`runtimeRestartCleanup.test.ts` 19 例回归绿 |

## C. 会话存储 / 索引 / 历史

| 定制 | 锚点 | 验证 |
| --- | --- | --- |
| localIndex schema：fork 列（`thinking_enabled` 等）与上游列分叉时落在双方都空出的版本号；`is_team_worker` = v7，`openai_fast_mode` = v8（fork），`agent_profile` = v9（2026-10-28 v0.7.5 合并落号，双方 v8 均被占用） | `src/server/services/localIndex/migrations.ts:3,179,207` | `LOCAL_INDEX_SCHEMA_VERSION` 与列守卫（`hasColumn` 幂等） |
| boundedSessionHistory 12MiB 上限 + slimOversizedEntry | `src/server/services/boundedSessionHistory.ts:23,188` | grep `HISTORY_RETAINED_RECORD_BYTES` |
| sessionService.appendJsonlEntry：保留 fork `invalidateReadCache`，不做双写 | `src/server/services/sessionService.ts` | grep `invalidateReadCache`；确认无重复 appendFile |
| 会话右键菜单 Export JSONL / Copy path / Show in folder + 批量导出；与上游 Markdown 导出并存 | `desktop/src/components/layout/Sidebar.tsx` | `Sidebar.test.tsx` 与 `sessionMarkdown.test.ts` |
| 会话列表索引水合并发与 inspection 增量折叠：按文件路径缓存、stat/provider revision 作签名，追加只扫描新字节；OpenAI 当前账号窗口仍参与缓存签名 | `src/server/services/sessionService.ts`（`hydrateIndexedSession`、`readInspectionSnapshotForSession`、`inspectionSnapshots`） | `sessionService.sessionListPerformance.test.ts`、`sessionService.metadata.test.ts`、`session-context-provider-usage.test.ts` |
| 超限 transcript（> `SESSION_INDEX_MAX_SOURCE_BYTES` 256MB，源以 `pending` 停在上限）列表 runtime 回读：`hydrateIndexedSession` 先 `overlayUnindexedRuntime`，从 `indexedBytes` 往后反向读末尾 session-meta 覆盖 provider/model/effort/thinking/fastMode，按路径增量缓存；否则桌面端 `syncFromSessions` 会把旧模型盖回并在重连时写回 | `src/server/services/localIndex/sourceTailRuntime.ts`、`sessionService.ts`（`overlayUnindexedRuntime`）、gateway `getSourceProgress`（`sessionIndex.ts`、`coordinator.ts`） | `sourceTailRuntime.test.ts`、`project-session-history.test.ts` 的 `overlays runtime metadata from the unread tail of a pending source` |
| 断电恢复：原子写入 fsync + snapshot，损坏 Provider 索引先从快照恢复身份，再写 settings owner，最后升级 schema | `src/server/storage/atomicWrite.ts`、`managedSettingsService.ts`、`persistentStorageMigrations.ts` | `atomicWrite*.test.ts`、`persistence-upgrade.test.ts` 的恢复与子代理 owner 用例 |
| 历史上下文缓存失效（v0.9.9，2026-11-29）：会话文件被清空或原地缩短/重写后，缓存复用前先校验来源身份（大小与首尾锚点），不再沿用旧偏移——否则分页加载返回 409；空快照正确初始化，不再反复重建；已缓存会话的热读取排在扫描队列之外，冷历史扫描不会阻塞其他已缓存会话，单飞（single-flight）保留 | `src/server/services/sessionHistoryContext.ts`(`sourceAnchors`、`validate`、`rewrittenGrowth`) | `sessionHistoryContext.test.ts` 14 例、`sessionHistoryRecovery.test.ts` 25 例绿；grep `sourceAnchors` 非零 |

## D. 中转/断流韧性

| 定制 | 锚点 | 验证 |
| --- | --- | --- |
| 流断线重试墙钟预算 `CLAUDE_STREAM_TRANSIENT_RETRY_BUDGET_MS`（默认 60s）；watchdog 默认 4 次，transport/transient 沿用 API 默认 10 次，Codex tool-input watchdog 最多 1 次（v0.9.1 基线即如此） | `src/services/api/withRetry.ts:439-443`、`src/services/api/streamRetry.ts:83` | grep `getStreamTransientRetryBudgetMs`；`streamRetry.test.ts` 绿 |
| 流断线重试横幅（kind-specific 文案 + data-retry-kind） | `desktop/src/components/chat/StreamingIndicator.tsx` | grep `data-retry-kind` |
| `PENDING_PERMISSION_DISCONNECT_CLEANUP_MS` 保 5 分钟（上游为自动回答提到 31 分钟） | `src/server/ws/handler.ts:196` | grep 该常量 |
| Relay 透传 `User-Agent`（不剥 `claude-cli/...`,上游如星驰有客户端白名单） | `src/server/proxy/handler.ts:502`(`isInternalClientHeader` 不再匹配 user-agent) | `handlerUserAgentPassthrough.test.ts` 绿;opencode-go preset 仍可被 upstreamHeaders 覆盖 UA |
| 跨协议路径同样透传客户端身份（`openai_chat`/`openai_responses`/`gemini` 曾从空对象构造上游头,出站 UA 退化成 `Bun/x.y.z`;Anthropic 专有头与 `x-stainless-*` 仍丢弃） | `src/server/proxy/handler.ts`(`forwardClientHeaders(incomingHeaders, true)`) | `handlerUserAgentPassthrough.test.ts` 的跨协议用例绿;本地网关 `127.0.0.1:6789/panel/#logs` 应显示 `claude-cli/2.1.288 (external, cli)` |
| Stale-modelId guard（persisted 模型已不在任何槽位时回退 main,防上游 404）——**必须含 fable 槽**,回退值必须带 `[1m]` 标记,否则 catalog 解析抛 `SESSION_MODEL_UNAVAILABLE` | `src/server/ws/handler.ts`(`Stale-modelId guard` + `applyModel1mSupport`) | `websocket-handler.test.ts` 的 `stale runtime modelId guard` 两例绿;上游无此 guard |
| Relay 会话 ID 轮换（2026-11-21）：relay 按会话计数满 100 次返回 `400 session_request_limit_exceeded` 时，proxy 自动把发给上游的会话 ID 轮换为 `原ID-r{n}` 并重试一次，CLI 无感续跑。触发三重门槛：仅 upstreamHeaders 模板含 `$SESSION_ID` 的 preset（如 opencode-go）+ 恰为 400 + body 含精确错误码；轮换 ID 成功过→计满后继续轮换，从未成功就被拒→永久禁用该会话轮换（防按账号计数的 relay 双倍流量）；本地 trace/prompt cache 始终用原 ID；TTL 6h、每会话上限 25 次轮换、全局 1000 会话 | `src/server/proxy/sessionRotation.ts`（新文件）、`src/server/proxy/handler.ts`（`dispatchUpstream` 闭包 + 轮换重试块 + `markUpstreamSessionSuccess`） | `sessionRotation.test.ts` 12 例绿（含无关 400 不误伤、无模板不触发、禁用收敛三例）；grep `SESSION_LIMIT_ERROR_CODE`、`templateCarriesSessionId` 非零；上游无此机制 |
| Relay 历史裁剪（2026-11-25）：relay 返回 `400 session_turn_limit_exceeded` 时，proxy 按错误文案选择裁剪口径——"已满 20 轮对话"只数 `message` user 项（工具结果与 assistant 不计），裁到 19 条真实 user；"模型已回复超过 200 轮"实际按请求历史体积（实测 805KB 纯历史通过、带 tools/instructions 时 829-835KB 拒绝，约 20 万 token 级），按 250KB 模型可见文本（UTF-8 字节，含 base64 媒体）预算保留**最新**工具调用/结果与首条任务锚点（2026-11-25 深夜星驰把 200 轮口径收紧为 100 轮：实测 381KB 通过、572KB 拒绝，150 组工具调用被报成 105 轮——计数是按体积折算，不是项数）。窗口外活动压缩为 `Compacted earlier activity`（工具名/参数/结果前 500 字符，上限 32KB，不再整段丢弃）；窗口外真实用户指令合并为 `Earlier user instructions`（最多 64 条、每条 300 字符、上限 16KB，并过滤 task-notification/skill/local-command 等系统注入），防止模型丢失授权/任务切换而"失忆"；最新单条消息带超大截图时把媒体降级为占位而不是丢弃整轮；窗口内 tool_use 与 tool_result **双向**完全配对（孤立结果与无结果的调用都移除，否则 Anthropic/Responses 上游拒绝）；`system`/`tools` 等非 messages 字段不动；裁剪后重试一次。**预算可覆盖**：provider 的 `turnLimitTrimBytes`（providers.json）> settings.json 的 `env.CLAUDE_PROXY_TURN_LIMIT_BUDGET_BYTES`（桌面端 Settings→设置 JSON；每次拒绝时重读文件，改完下一次请求即生效）> 进程环境变量同名 > 默认 250KB。星驰再改阈值时改配置即可、无需新包。与会话 ID 无关（原/随机 `prompt_cache_key` 结果一致），轮换 ID 对其无效 | `src/server/proxy/historyTrim.ts`（新文件）、`src/server/proxy/handler.ts`（`dispatchUpstream` 增加 requestBody 参数 + turn-limit 重试块） | `historyTrim.test.ts` 26 例、`handlerTurnLimit.test.ts` 5 例绿；proxy 全套 254 pass；grep `TURN_LIMIT_ERROR_CODE`、`trimHistoryForTurnLimit` 非零 |
| 会话恢复中断通知明确主会话可用（2026-11-25）：应用/安装重启导致 session recovery 时，未完成的后台子代理会被标记 failed 并投递 task-notification；原文案只写 "interrupted during session recovery"，模型会误判为整个执行环境被暂停而停止操作工作区。修复后 error 与 notification summary 明确 "the main session and workspace are available; do not treat this as an environment pause. Re-run the subtask if it is still needed." | `src/tasks/LocalAgentTask/LocalAgentTask.tsx`（`restoreAgentRuntimeSnapshot` 的 interrupted task error 与 inbox notification） | `src/tools/AgentTool/agentToolUtils.test.ts` 的 "marks orphaned running Agents interrupted" 用例断言新文案；该文件 1 个预存在失败（`keeps start, progress, and terminal owned…`，与本次无关，stash 后同样失败） |
| 轮数上限自动压缩（v0.9.11，2026-12-04；12-06 扩展）：回合死于 relay 的 `400 session_turn_limit_exceeded` 或通用上下文超限（`prompt_too_long` / "exceeds the context window"，本地估算滞后于线上体积——4df73097 会话实证）时（proxy 的裁剪重试救不了持久化历史），conversationService 自动注入一回合合成 `/compact`，会话原地续跑而不是卡死等用户手动压缩。错误以两种形态到达 SDK——assistant 消息（`isApiErrorMessage: true`，真实星驰转录验证的常见形态）与 `is_error` result 帧——两种都匹配。**默认开启**；服务商可在 providers.json 设 `autoCompactOnTurnLimit: false` 单独关闭（schema `SavedProviderSchema.autoCompactOnTurnLimit`，create/update API 均透传，null 删除恢复默认）。每会话 5 分钟防抖（`AUTO_COMPACT_DEBOUNCE_MS`），压缩本身救不了的 cap 不会无限循环触发；触发后首轮的 turn-limit 错误气泡被改写为安静的系统提示（`rewritePendingAutoCompactError`，压缩结果帧到达即恢复），CLI 通过 `CC_HAHA_AUTO_COMPACT_AT` env 标记把边界打成 auto（显示「自动压缩」而非「手动压缩」，Pre/PostCompact hook 同步 auto trigger） | `src/server/services/conversationService.ts`（`maybeAutoCompactAfterTurnLimitError` + `lastAutoCompactAt` + `handleSdkPayload` 接线）、`src/server/types/provider.ts`（schema）、`src/server/services/providerService.ts`（透传） | `conversationService.autoCompact.test.ts` 8 例绿（assistant 形态触发、result 形态触发、其他 API 错误不触发、服务商 opt-out、防抖）；grep `maybeAutoCompactAfterTurnLimitError` 非零 |

## E. 桌面 UX（fork-only / 改上游）

| 定制 | 锚点 | 验证 |
| --- | --- | --- |
| 四套经典主题（classic-white / classic-light / eye-care / classic-dark）与新增上游主题并存；CSS、启动脚本、主题集合、Agent Office 映射同时覆盖 | `desktop/src/theme/globals.css`、`desktop/index.html`、`desktop/src/types/settings.ts`、`desktop/src/components/agentOffice/officeTheme.ts` | `globals.test.ts`、`paletteSurfaces.test.ts`（11 套主题的表面取自自身色阶，且每套调色板块都到达根元素）、`uiStore.test.ts`、`generalSettings.test.tsx`、`officeTheme.test.ts` |
| 主题表面取自各自色阶（v0.9.9，2026-11-30）：上游把侧栏、选中标签、输入框、弹层等「框架」表面写死成默认主题的颜色，非默认主题（如 ink-blue）下显示成中性灰；改为每套主题的框架表面都从自身色阶取。同时修复 `white` 主题因样式表注释破损而丢失整块调色板变量。默认 `dark` 主题取值不变 | `desktop/src/theme/globals.css` | `paletteSurfaces.test.ts` 绿：每套主题「reads its wall, raised and glass fills off its own ramp」，以及「closes every comment where it opens」（样式表注释在开处闭合，防 `white` 调色板再丢） |
| 流式代码高亮引擎（v0.9.9，2026-11-30）：`CodeViewer` 的 Shiki 运行时改用 Oniguruma/WASM 引擎（动态加载 `createOnigurumaEngine` 与 `shiki/wasm`），Prism 回退保持不变。上游默认的 JavaScript 正则引擎在流式输出嵌套结构体（如 Go）时长时间回溯，阻塞渲染进程十多秒 | `desktop/src/components/chat/CodeViewer.tsx`（`loadShikiRuntime`：`engine: await createOnigurumaEngine(import('shiki/wasm'))`） | `CodeViewer.test.tsx` 9 例绿（含回归例）；grep `createOnigurumaEngine` 在 CodeViewer.tsx 非零、`createJavaScriptRegexEngine` 应为 0 |
| 手动 compact 动作（ContextUsage 弹出层 → `/compact` 走消息链） | `desktop/src/components/chat/ContextUsageIndicator.tsx:511-517` | grep `handleCompact` |
| Composer 能力菜单三个编排开关（coordinator / solo / re pipeline） | `desktop/src/components/chat/capabilityMenuModel.ts:60-63,451` | grep `toggleCoordinator`、`setPipeline` |
| ToolCallGroup：useEdgeAutoExpanded 边缘触发自动展开、isStreaming 状态、media-gen 内联画廊、20k 预览截断 | `desktop/src/components/chat/ToolCallGroup.tsx:81` | grep `useEdgeAutoExpanded` |
| 图片标注流：ImageAnnotationModal + authedImage 鉴权 fetch + annotate-and-ask 预填 + `-annotated.png` 兄弟路径过滤 | `desktop/src/components/chat/ImageAnnotationModal.tsx:4`、`desktop/src/components/chat/ChatInput.tsx:1217` | grep `fetchServerImageBlobUrl`、`-annotated.png` |
| Agent Office 入口：TabBar Building2 按钮 + AppShell modal + OFFICE_TAB_PREFIX 不算 session tab | `desktop/src/components/layout/TabBar.tsx`、`desktop/src/stores/tabStore.ts` | grep `OFFICE_TAB_PREFIX` |
| TabBar：双箭头槽位 unmount、滚轮横滚、team-member activity 守卫 | `desktop/src/components/layout/TabBar.tsx` | 合并 diff 目视 + TabBar 相关测试 |
| Material Symbols 字体类（自托管 woff2，防 21 个图标 span 渲染原始文本） | `desktop/src/theme/globals.css:4-12` | grep `material-symbols-outlined.woff2` |
| 文件树右键 WorkspaceFileTreeMenu + WorkspaceEditableFile（上游已删，fork 保留） | `desktop/src/components/workbench/WorkspaceFileTreeMenu.tsx`、`WorkspaceEditableFile.tsx` | 文件存在 + 对应测试绿 |
| 电源能力检测多层防御：Win32 probe 全 false 时回退 `powercfg /a` 解析；`idlePower.refresh` 在 capabilities 为 false 时先调 `refreshCapabilities` 重试；`idlePowerHost` 把 probe 错误写入诊断日志 | `desktop/electron/services/idlePowerPlatform.ts`(`detectPowerCapabilitiesViaPowercfg`)、`idlePower.ts`(`refresh` 开头)、`idlePowerHost.ts`(`onError` / `refreshCapabilities`) | `idlePowerPlatform.test.ts` 36 例绿（含 3 例回退）;`idlePower` 全套 88 例绿 |
| 聊天内容列宽 `var(--chat-content-max-width)`（不得回退到上游 800px 硬编码） | `desktop/src/components/chat/BackgroundTasksBar.tsx`、`SessionTaskBar.tsx` | grep `max-w-\[900px\]` 应为 0 |
| 设置 → 系统提示词页：主系统提示词**替换**（`--system-prompt-file`，与编排提示词的 append 通道区分）+ 载入内置默认快照 | `desktop/src/components/settings/SystemPromptSettings.tsx`、`src/server/api/system-prompt.ts`、`src/server/services/systemPromptPreferencesService.ts`、`src/constants/prompts.ts`（`getStaticSystemPromptSnapshot`）、`src/server/services/conversationService.ts`（`resolveSystemPromptFile`） | grep `resolvedSystemPromptPath`、`getStaticSystemPromptSnapshot`；`system-prompt.test.ts`、`system-prompt-api.test.ts`、`SystemPromptSettings.test.tsx` 绿。注意：上游合并时 `getStaticSystemPromptSnapshot` 是加法导出，若丢失则「载入内置默认」按钮静默为空 |

| 跨端 runtime 采纳：收到移动端/CLI 或服务端回滚发起的 `runtime_config_applied`（不带 `requestedConfig`）时，若本端选择已确认（非 pending）则采纳并 settle，否则桌面 UI 停在旧模型；本端有待确认的乐观选择时仍忽略，避免自己的请求被先到的广播打回 | `desktop/src/stores/chatStore.ts:6370-6401`（`adoptsRemoteSelection`）、`desktop/src/stores/sessionRuntimeStore.ts`（`isRuntimeSelectionPending`） | `chatStore.test.ts` 的 `adopts a runtime applied by another client when…`（2 例）与 `keeps a pending local runtime choice…` 用例绿 |
| 设置 JSON 自动回填密钥时排除 CLI 占位符（`proxy-managed` / `dummy`）：编辑 provider 对话框的 Settings JSON 会把 `env.ANTHROPIC_API_KEY` 回填到密钥表单，而走 proxy 的 provider 的 env 本来就是 `proxy-managed`；不排除则保存会用占位符覆盖 provider 真实 key | `desktop/src/pages/settings/ProviderSettings.tsx`（`CLI_MANAGED_API_KEY_PLACEHOLDERS` 与自动回填分支） | `ProviderSettings.test.tsx` 的 "does not copy the CLI proxy placeholder into the provider key field" 用例绿 |
| 聊天记录区运行中可见性（2026-11-30 用户验收 0.9.9 时提出）：① 活动组运行中默认展开（每条思考、编辑、命令各占一行，单步不自动铺开详情），回合推进后折成摘要，读者点击才固定开合；② 回合进行期间始终显示状态行「思考中/运行中」（转圈 + 底边线 + 耗时 + token），不因末尾是工具组而被压掉；③ 展开状态下表头显示整段摘要（带微光），不重复最后一条步骤 | `desktop/src/components/chat/ActivityGroup.tsx`（`pinnedCollapsed ?? !isLive`、`collapsed && showsProgress && liveStep`、`soleStepOpensWithDetail`）、`desktop/src/components/chat/MessageList.tsx`（`showsTurnStatusLine`：`tool_executing` 或无思考块的 `thinking` 即显示）、`desktop/src/components/chat/StreamingIndicator.tsx`（`turn-status-indicator` 的 `LoaderCircle` + `border-b`） | `ActivityGroup.test.tsx`「plays open while live…」「stays open across the gaps…」、`ActivityGroup.images.test.tsx`、`ActivityGroup.rerender.test.tsx`、`MessageList.test.tsx`「plays a live run open…」「keeps the turn status line under a tool group…」、`StreamingIndicator.test.tsx` 绿；grep `hasLiveActivityStrip`、`pinnedCollapsed ?? true` 均应为 0。来源：上游 #2049（`e033c8d02`）改成「运行中也折叠」并在末尾为工具组时抑制状态行，v0.9.0 合并时按上游取了；工具刚返回、模型还没开始下一段输出时两头都不显示 |
| 设置 → 通用「自动折叠思考内容」开关（关闭 = 思考内容默认展开；写 `thinkingAutoCollapse`） | `desktop/src/pages/settings/GeneralSettings.tsx`（「启用思考模式」下方的 `SettingsSwitchRow`）；store 的 `setThinkingAutoCollapse`、服务端持久化、五语言文案 `settings.general.thinkingAutoCollapse` 一直都在 | `generalSettings.test.tsx`「keeps the thinking auto-collapse switch…」绿；grep `setThinkingAutoCollapse` in `GeneralSettings.tsx` 应非零。v0.8.0 合并时丢失（v0.7.13 仍在），2026-11-30 恢复 |
| 编辑服务商弹窗的「自定义请求头」默认折叠（v0.9.9，2026-12-01）：折叠时标题下显示「未设置」或「已设置 N 个请求头」，点击展开才出现文本框；多数服务商不需要填（探测默认已带客户端身份，见 B 节） | `desktop/src/pages/settings/ProviderSettings.tsx`（`showCustomHeaders`、`customHeaderCount`）；五语言 `settings.providers.customHeadersNone` / `customHeadersCount` | `ProviderSettings.test.tsx`「keeps the headers editor collapsed until asked for」「counts the saved headers on the collapsed summary」绿；该 describe 其余用例都先点开折叠再读文本框 |

## F. 服务端行为

| 定制 | 锚点 | 验证 |
| --- | --- | --- |
| media-gen 配置保存后热刷新：`PUT /api/plugins/media-gen/config` 保存后对所有活跃会话发 `reload_plugins`（每个最多等 15s），CLI 重新加载插件/MCP 并重建 `MEDIA_GEN_PROVIDERS_JSON`，新增/修改 provider 无需重启应用 | `src/server/api/plugins.ts`（media-gen config PUT + `refreshSession`）、`src/server/services/sessionComponentReloadService.ts` | `plugins.test.ts` 的 "PUT saves providers and refreshes running sessions so they apply without restart" 用例绿 |
| media-gen 图片协议自适应（v0.9.9，2026-11-29）：图片协议与返回格式可配置，质量、背景、输出格式、压缩、seed 等作为显式参数；遇到明确的格式校验拒绝时最多协商一次传输格式，不改 prompt、模型、尺寸等创作参数；噜皮（Lupi）异步图片任务与只读的 `query_image_task` 恢复查询，已受理或受理状态未知时不重复提交；插件版本 1.0.1 | `plugins/media-gen/mcp/media-gen-server.mjs`、`plugins/media-gen/.claude-plugin/plugin.json`、`plugins/media-gen/skills/media-api/SKILL.md`、`plugins/media-gen/agents/media-gen-agent.md`、`src/server/services/mediaGenConfigService.ts`（`imageProtocol` / `imageResponseFormat`）、`desktop/src/components/plugins/PluginConfigModal.tsx` | `plugins/media-gen/mcp/media-gen-server.test.mjs` 79 例、`src/server/__tests__/plugins.test.ts` 42 例、`PluginConfigModal.test.tsx` 16 例绿；grep `query_image_task` 在 media-gen-server.mjs 非零 |
| 权限请求重放 replayPendingPermissionRequests | `src/server/ws/handler.ts:917,5623` | grep 该函数 |
| MCP 会话热注入（handleToggle/Save/Reconnect/Refresh 传 activeSessionId）+ McpToolsTab + marketplace 浏览 | `desktop/src/pages/McpSettings.tsx:708` | grep `McpToolsTab` |
| Plugins 推荐目录 + URL 安装 + Configure 按钮（空列表不 early-return） | `desktop/src/components/plugins/PluginList.tsx:38-48` | grep `CATALOG_DESC_KEY`；`pluginsSettings.test.tsx` 绿 |
| Skills 推荐目录节 + 空已安装列表不 early-return | `desktop/src/components/skills/SkillList.tsx` | `skillsSettings.test.tsx` 绿 |
| chatStore 冷恢复对账 `applyKnownStoppedTasks(killStaleRunningTasks(..., confirmedActiveTaskIds), sessionId)`（loadHistory 与 reloadHistory 两分支都要） | `desktop/src/stores/chatStore.ts:4622,4753,5006,8028` | grep `applyKnownStoppedTasks` 应 ≥3 处 |
| fork 的 stop/disconnect 边界（与上游 #1501 进程回收共存）：stop settlement/输出栅栏、进程 `instanceId` 防误杀、上游自主前台 epoch 兼容 | `src/server/services/conversationService.ts`、`src/server/ws/handler.ts` | `websocket-handler.test.ts` 的重复停止、自主续跑、进程替换用例 |
| 团队中断计划恢复与 runtime-control 共存：仅本次人工确认的 resume 可在身份/revision 校验后重新授权 control；普通暂停团队追加成员不得绕过门禁 | `src/server/services/teamPlanService.ts`、`teamPlanRuntime.ts` | `teamPlanService.test.ts`、`teamPlanRuntime.resumeControl.test.ts` |
| H5 隧道：保留 named tunnel 独立域名、Token 本地格式验证、quick 新建入口隐藏及 Cloudflare/Pinggy 诊断链 | `desktop/src/pages/settings/GeneralSettings.tsx`、`desktop/electron/services/serverRuntime.ts` | `generalSettings.test.tsx`、`serverRuntime.test.ts`、`cloudflareTunnel.test.ts` |
| H5 隧道网络与全局 AI 代理隔离（v0.9.9，2026-11-29）：隧道有独立的「跟随全局 / 直连」策略（`proxyMode`：`follow_global` / `direct`），同时作用于 Cloudflare 建链和公网可达性检查；旧配置默认继续跟随全局，不改变 AI 请求的全局代理，失败时不自动绕过代理 | `desktop/electron/services/publicAccess.ts`、`src/server/services/remoteAccessConnectivity.ts`、`src/server/publicAccess.ts`、`desktop/src/lib/desktopHost/publicAccessConfiguration.ts`、`desktop/src/pages/settings/PublicAccessSettings.tsx`（均含 `proxyMode` / `follow_global`） | `electron/services/publicAccess.test.ts` 77 例、`electron/services/publicAccessDiagnostics.test.ts` 5 例、`remoteAccessConnectivity.test.ts` 15 例、`PublicAccessSettings.test.tsx` 65 例、`publicAccessConfiguration.test.ts` 22 例绿。`src/server/publicAccess.test.ts` 本机 70 例通过、2 例既有失败（「paired phone voice input…」「from the LAN only the signed address lookup…」，2026-12-01 在未改动的基线上同样失败） |

在 Antigravity ACP 上，回合中追加消息必须由原回合处理 steering，不得进入普通 CLI 的 `sendMessage` 注入分支。Stop 的 provider 守卫仅排除普通 CLI 的强杀定时器，不能排除 ACP 的 `sendInterrupt`。同时跑 `antigravity-acp.test.ts`（POSIX 夹具）和 `websocket-handler.test.ts` 验证这条边界。

## G. 保删除项（上游功能，fork 主动移除——合并时**不要复活**）

| 已删项 | 处理 |
| --- | --- |
| `searchContentCommitWorker.ts`（+test） | fork 已改投影器架构；上游对该文件的修改一律弃用 |
| 上游 #823 ToolSearch 强制启用 | revert 状态保持（commit `34aa9d710`） |
| 上游 #703/#707/#712/#751 pending tool UI | 同上 |
| 上游 #1513/#1514 会话标签条/侧聊 | 跟随上游 revert；fork 的 TabBar 双箭头行为保留 |
| AruHub sponsor 星标、上游新增 featured 推广位 | 按 B 节去广告策略剔除 |

## H. README「Customizations」节的功能级大项（面向用户的描述，锚点从略）

provider preset UI、IM 适配器（adapters/：telegram/feishu/slack/钉钉/企微/QQ/微信/WhatsApp）、定时任务（cron GUI）、Agent Teams + REST/WebSocket API、Shiki 高亮、react-diff-viewer-continued diff、折叠工具组、`@` 文件搜索、i18n（5 locale：en/zh/jp/kr/zh-TW 同步）、自托管字体、Esc 暂停尊重、后台代理完成 file_edits 忠实上报、冷重连停止稳定、协调者/Solo/RE 编排模式、团队共享记忆、团队中断恢复、H5 手机隧道（cloudflared 零安装 + Pinggy 回退）、本地语音听写、媒体生成 media-gen 插件、spark2-gamedev 插件。

> 功能级大项的详细实现锚点分散在各子系统；合并时以上面 A–G 的文件级锚点为准逐项核对。

---

## 附：历史丢失记录（fix(merge) 提交索引）

| 上游版本 | 恢复提交 | 丢失内容摘要 |
| --- | --- | --- |
| v0.6.1 | `06323c8d9`、`e1a2ac947` | JSONL 双写缺陷、冷恢复对账丢失、MCP 路由/projectHistory init |
| v0.6.6 | `e702f1e0e`、`f4cd90e4b` | pre-plan 权限模式持久化等 |
| v0.6.7 | `54954f5ea`、`541d52bf3`、`6b666b33a`、`74748173b`、`bacb15961`、`373d07534`、`2bc81c086`、`f32f4cf3d` | desktop/server 回归、元数据折叠、单候选短路、side-chat 守卫 |
| v0.6.8 | `4e43df3a2` | 上游行为回补 |
| v0.7.0 | `ecaa96936`、`c29485c35`、`468e72936`、`e5799b053`、`eebdd53d7` | 4 轮：图标类名、图片标注、wordmark、Office 入口、右键菜单、TabBar、Plugins/MCP 页、流重试预算、12MiB 上限、checkpoint 预算守卫 |
| v0.7.1 | `24e0773fb`、`ab8748ac4`、`079f29423`、`a93071240`、`c139268a6`、`1b2a52170` 等 | 停止路径半合并、openAIFastMode 折叠、limiter 门控 |
| v0.8.0 | 2026-11-30 恢复（0.9.9 发布准备期，E 节「自动折叠思考内容」行） | 设置页「自动折叠思考内容」开关（store、持久化、文案都在，只丢了设置行；直到用户在 0.9.9 里找它才发现） |

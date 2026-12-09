---
name: media-api
description: >-
  media-gen 工具协议参考。用于客观选择工具并映射 provider、模型、图片尺寸、视频时长、图生视频和视频扩展参数；不修改用户 prompt 或补充创意内容。
---

# Media API 协议参考

本 skill 只提供协议事实和确定性参数映射。不得扩写、翻译或优化用户 prompt，除非用户明确要求。

## 通用选择

- `generate_image`：文生图。
- `edit_image`：编辑已有图片。
- `query_image_task`：只查询已受理的噜皮任务；不创建任务。
- `generate_video`：文生视频或图生视频。
- `edit_video`：按 prompt 修改已有 Grok MP4。
- `extend_video`：延长已有 Grok MP4。
- `list_providers`：查看 provider 索引、默认模型与能力。
- `list_models`：从 provider `/models` 查询模型。

`provider_index` 是当前排序下的 0-based 索引；`provider_id` 是不受排序影响的稳定 ID。两者同时提供时必须指向同一 provider。`model` 覆盖必须与其中一个 provider 选择器同时使用。显式选择 provider 后不跨 provider fallback；未显式选择时，图片工具只在已启用且配置了对应图片模型的 provider 间 fallback，视频工具始终要求显式 provider。

每类工具使用独立默认模型：`generate_image` → `imageGeneration`、`edit_image` → `imageEditing`、`generate_video` → `videoGeneration`、`edit_video` → `videoEditing`、`extend_video` → `videoExtension`。显式 `model` 优先。

## 图片动态参数与安全兜底

生成与编辑共用以下参数，可按网关文档或明确错误调整，不凭模型名猜协议：

- `response_format: auto | b64_json | url`、`image_protocol: auto | openai | lupi`；本次明确值优先于 provider 的 `imageProtocol` / `imageResponseFormat`，再使用已确认协议默认。
- `quality` 保留网关原始字符串；`background: auto | transparent | opaque`、`output_format: png | jpeg | webp`、`output_compression: 0–100`、`seed`、`negative_prompt` 原样透传。`transparent` 与 `background` 冲突会拒绝，不偷偷覆盖。
- `extra_body` 是最多 16 KiB、5 层、128 项的普通 JSON 扩展；不得覆盖专用字段，不得携带凭据、headers、URL、endpoint 或文件路径。编辑时对象/数组变为 JSON 字段，标量变为字符串。
- `omit_parameters` 可显式省略 schema 列出的非必需默认参数；与本次显式输入冲突会拒绝。
- `parameter_fallback: auto | off`：auto 只在 HTTP 400/422 明确拒绝传输格式时最多协商一次，结果报告实际参数与原因；off 不协商。不会批量删除参数，不会改 prompt、model、尺寸、数量、透明或质量要求。
- 不能自动调整的拒绝以 `rejected_parameter`、`supported_values`、`suggested_arguments` 返回。改变创作规格仍需用户同意。provider 兼容记录只存进程内且区分精确模型、生成/编辑和来源；`list_providers` 可查看 declared / observed / heuristic。
- 图片默认总截止时间 300 秒，`timeout_seconds` 必须大于 0、不超过 1800；覆盖提交、正文、查询及下载。连接中断、超时或服务器错误不能证明任务未受理，禁止据此重提或切换 provider。未显式 provider 时也仅在明确未受理的拒绝后 fallback。

### 噜皮异步图片

- 已确认 hostname `image.mlgb7.com` 或显式 Lupi 配置采用噜皮协议，不把其他中转站当作噜皮。
- 创建仍使用配置 base URL 下的 `/images/generations` 或 `/images/edits`。Lupi 默认 `response_format=url`，生成默认 `async:true`；编辑可返回同步或异步结果。
- 同一任务的传输格式协商复用 `Idempotency-Key`，新任务生成新值。一旦 HTTP 202、task_id 或受理未知，禁止再次 POST，也不换站。
- 固定从配置同源根路径 `GET /api/image-tasks?ids=<task_id>` 查询，不采用响应提供的查询 URL。
- 读取真实 `items/missing_ids` 和 `id/status/terminal/results`；状态为 queued/running/success/partial_success/failed/text_review/cancelled。部分成功保留所有可用结果，不补提失败张数。
- 超时/失败/下载失败保留 `provider_id`、`task_id`、最后状态、结果与 `next_action`。用 `query_image_task` 携带原 provider 选择器和 task_id 继续；协议不明确时先按已确认文档声明 `image_protocol:lupi`，不能重新生成代替查询。
- 返回 URL 不等于文件已下载；alpha 通道存在也不等于美术质量验收通过。

## 图片生成

### OpenAI-compatible 图片 provider

使用：

- `size`：如 `1024x1024`、`1536x1024`、`1024x1536`，具体值由模型能力决定。
- `n`：生成数量。
- `transparent`：仅支持透明背景的模型可用。

### Grok Imagine 图片

模型包括 `grok-imagine-image`、`grok-imagine-image-quality`。

不要发送 `size`；使用：

- `aspect_ratio`：`1:1`、`16:9`、`9:16`、`4:3`、`3:4`、`3:2`、`2:3`、`2:1`、`1:2`、`19.5:9`、`9:19.5`、`20:9`、`9:20`、`auto`。
- `resolution`：`1k` 或 `2k`。

用户未指定比例或分辨率时不推断，交给 provider 默认值。

## 图片编辑

- 工具：`edit_image`。
- 必填：`prompt`、`image_url`。
- Grok 编辑模型：`grok-imagine-edit`。
- `image_url` 支持工具 schema 声明的 URL 或 Data URL。

## 视频生成

视频必须指定 `provider_index`。`model` 可覆盖该 provider 默认模型。

### Grok

模型：`grok-imagine-video` 及其后缀版本。

- 文生视频：`prompt`。
- 图生视频：额外传 `image_url`；已验证 JPEG Data URL 可用。
- `duration`：1–15 秒，默认 8。
- `aspect_ratio`：provider 支持的视频比例。
- `resolution`：`480p` 或 `720p`。
- 创建：`POST /videos/generations`。
- 轮询：`GET /videos/{request_id}`。

不要把 Agnes 的 `image` 字段用于 Grok。

### Agnes-compatible

- 图生视频参考图使用 `image`，不是 `image_url`。
- 可选协议字段：`mode`、`height`、`width`、`num_frames`、`frame_rate`、`num_inference_steps`、`seed`、`negative_prompt`。
- 创建：`POST /videos`。
- 轮询：`GET /agnesapi?video_id=...`。

不要把 Grok 的 `image_url` 字段用于 Agnes。

## Grok 视频编辑

工具：`edit_video`。

必填：

- `prompt`：编辑要求，保持用户原文。
- `video_url`：公网 MP4 URL 或 `video/mp4` Data URL。
- `provider_index`：Grok provider。

可选 `model` 覆盖选中 provider 的默认 Grok 视频模型。创建 endpoint 为 `POST /videos/edits`，请求体为 `model`、`prompt`、`video: { url }`；轮询复用 `GET /videos/{request_id}`。

## Grok 视频扩展

工具：`extend_video`。

必填：

- `prompt`：描述后续内容，保持用户原文。
- `video_url`：公网 MP4 URL 或 `video/mp4` Data URL。
- `provider_index`：Grok provider。

可选：

- `model`：Grok 视频模型。
- `duration`：1–10 秒，默认 6。
- `output_upload_url`：映射到 `output.upload_url`。

输入视频限制：MP4，2–30 秒。创建 endpoint 为 `POST /videos/extensions`，轮询复用 `GET /videos/{request_id}`。

## 客观性约束

- 不从主体类型推断风格或宽高比。
- 不从“好看”“高质量”等模糊要求添加模型参数以外的 prompt 内容。
- 不擅自降低分辨率、缩短时长、切换模型或 provider。
- 参数无效时报告合法值；仅传输格式可按上述证据协商，改变创作规格须用户同意后再试。

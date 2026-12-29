# 会话历史以 UIMessage 为正本

会话历史采用 AI SDK 的 `UIMessage` 格式持久化，每次调用模型前通过 `convertToModelMessages` 转换。前身项目直接存储 `ModelMessage`，因工具结果、混入的 `system` 消息及未知 part 类型多次生成非法消息，导致 provider 整次请求拒绝（见前身项目 `docs/reviews` 第 3–5 轮）。`UIMessage` 为 AI SDK 推荐的持久化格式，能够完整保留工具状态、审批信息与 `metadata`，发言人信息与中止标记亦记录于 `metadata` 中。

## Considered Options

- **`ModelMessage`**：前身项目所采用格式，虽可直接发送给模型，但其定位为模型输入格式，而非持久化记录格式。
- **自定义格式**：需自行维护至 `ModelMessage` 的转换逻辑，与 AI SDK 既有能力重复。

## Consequences

- 每次模型调用前均须执行一次异步的 `convertToModelMessages`。
- Chat SDK 的 `toAiMessages` 产出 `ModelMessage`，不能作为会话历史来源（见 ADR-0003）。

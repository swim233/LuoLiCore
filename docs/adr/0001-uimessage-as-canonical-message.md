# 会话历史以 UIMessage 为正本

> 状态：已生效

会话历史以 AI SDK 的 `UIMessage` 格式持久化，在调用模型前经 `convertToModelMessages` 转换为模型输入。若直接持久化 `ModelMessage`，在工具结果、混入的 `system` 消息及未知 part 类型等场景下曾多次产生非法消息结构，导致 provider 拒绝整次请求；而 `UIMessage` 能够完整保留工具状态、审批信息与 `metadata`（发言人信息与中止标记亦存放于此）。

## Considered Options

- **`ModelMessage`**：定位于模型输入而非持久化记录，在往返转换中容易产生非法结构。
- **自定义格式**：需要自行维护到 `ModelMessage` 的转换逻辑，属于重复实现。

## Consequences

- 每次调用模型前均须执行一次异步的 `convertToModelMessages` 转换。
- Chat SDK 的 `toAiMessages` 产出 `ModelMessage`，因此不可作为会话历史来源（见 ADR-0003）。

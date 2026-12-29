# 会话历史以 UIMessage 为正本

> 状态：已生效

会话历史以 AI SDK 的 `UIMessage` 格式持久化，调用模型前经 `convertToModelMessages` 转换为模型输入。直接持久化 `ModelMessage` 在工具结果、混入 `system` 消息及未知 part 类型上多次产生非法消息，导致 provider 拒绝整次请求；`UIMessage` 可完整保留工具状态、审批信息与 `metadata`（发言人信息与中止标记亦存于此）。

## Considered Options

- **`ModelMessage`**：定位于模型输入而非持久化记录，易在往返转换中产生非法结构。
- **自定义格式**：须自行维护到 `ModelMessage` 的转换，重复造轮子。

## Consequences

- 每次模型调用前须执行一次异步 `convertToModelMessages`。
- Chat SDK 的 `toAiMessages` 产出 `ModelMessage`，不可作为会话历史来源（见 ADR-0003）。

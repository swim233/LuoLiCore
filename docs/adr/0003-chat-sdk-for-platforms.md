---
status: 已生效
---

# 平台前端使用 Chat SDK，会话正本仍归核心

> 状态：已生效

Telegram 等平台前端采用 Vercel Chat SDK（`chat` 与 `@chat-adapter/*`），不再自行编写 grammY 接入层。Chat SDK 已覆盖轮询派发、节流编辑、媒体处理、触发判定与按会话加锁等容易膨胀的基础设施。会话正本仍由核心持有，不使用 Chat SDK 自带的线程历史：其 `toAiMessages` 会丢失工具调用信息，流式发送也仅保留正文文本。

## Considered Options

- **自写 grammY 接入层**：虽然控制力最强，但维护成本与范围膨胀风险最高。

## Consequences

- Chat SDK 默认并发策略为 `drop`（会静默丢弃生成期间到达的新消息），接入时须调整为 `queue` 或 `burst`。
- 工具进度与 reasoning 不会自动呈现在 Telegram 输出中，如需展示须另行实现。

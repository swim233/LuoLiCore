---
status: accepted（未实现，CLI MVP 之后执行）
---

# 平台前端使用 Chat SDK，会话正本仍归核心

CLI 之后的平台前端（首个为 Telegram）采用 Vercel Chat SDK（`chat` 与 `@chat-adapter/*`），不再自行编写 grammY 接入层。前身项目手写的 Telegram 接入层（涵盖轮询派发、节流编辑、媒体处理、触发判定与按 chat 加锁）是范围膨胀的主要来源之一，而 Chat SDK 已覆盖上述能力。

会话正本仍由核心维护，不使用 Chat SDK 自带的线程历史：其 `toAiMessages` 不保留工具调用信息，流式发送亦仅保留正文文本。

## Considered Options

- **自写 grammY 接入层**：前身项目方案，控制力最强，但维护成本最高。

## Consequences

- Chat SDK 默认并发策略为 `drop`，会静默丢弃回复生成期间到达的新消息，接入时须调整为 `queue` 或 `burst`。
- 工具进度与 reasoning 不会自动呈现在 Telegram 输出中，如需展示须另行实现。

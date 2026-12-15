import { zValidator } from '@hono/zod-validator';
import { Hono } from 'hono';
import { z } from 'zod';
import { invalid } from '../api.js';
import { maxAuthorChars } from '../chat.js';
import type { ErrorResponse, PluginCommandResponse } from '../types.js';
import type { PluginCommands } from './commands.js';

// 插件的指令的接口（ADR-0030，挂在 /api 下，经过访问控制），CLI 用：
// - POST /commands/:name  PluginCommandBody → PluginCommandResponse。先看正在退出（503）、有没有这条指令（404，CLI
//   照普通消息发出去），再看请求体（400）：没有的指令后面跟了很长的一段，也是 404。客户端断开就中止这条指令

/** 指令后面的文字最多多少个字符（同 Telegram 一条消息的上限） */
const maxArgsChars = 4096;

export function commandRoutes({
  commands,
  closing,
}: {
  commands: PluginCommands;
  /** 核心服务正在退出 */
  closing: () => boolean;
}) {
  const body = z.object({
    conversationId: z.string().min(1).max(200).optional(),
    author: z.string().trim().min(1).max(maxAuthorChars),
    args: z.string().max(maxArgsChars).optional(),
  });
  return new Hono().post(
    '/commands/:name',
    zValidator('param', z.object({ name: z.string().min(1).max(64) }), invalid),
    async (c, next) => {
      if (closing()) return c.json<ErrorResponse>({ error: '核心服务正在退出' }, 503);
      const name = c.req.valid('param').name.toLowerCase();
      if (!commands.has(name)) return c.json<ErrorResponse>({ error: `没有指令 /${name}` }, 404);
      await next();
    },
    zValidator('json', body, invalid),
    async (c) => {
      const name = c.req.valid('param').name.toLowerCase();
      const { conversationId, author, args } = c.req.valid('json');
      const result = await commands.run(name, {
        ...(conversationId !== undefined ? { conversationId } : {}),
        platform: 'cli',
        author,
        args: (args ?? '').trim(),
        signal: c.req.raw.signal,
      });
      if (!result.ok && result.missing) {
        return c.json<ErrorResponse>({ error: `没有指令 /${name}` }, 404);
      }
      return c.json<PluginCommandResponse>(
        result.ok
          ? { ok: true, ...(result.text !== undefined ? { text: result.text } : {}) }
          : { ok: false, error: result.error, ...(result.aborted ? { aborted: true } : {}) },
      );
    },
  );
}

import { parseCommand } from './command.js';
import type { createChatSession } from './session.js';

type Session = Pick<ReturnType<typeof createChatSession>, 'say' | 'command' | 'pluginCommand'>;

// 可能是插件的指令（ADR-0030）：/名字，后面要么没有字、要么隔着空白是参数
const pluginPattern = /^\/([A-Za-z][A-Za-z0-9_]{0,31})(?:\s+([\s\S]*))?$/;

/**
 * 处理一行输入（已去掉前后空白、不是空行）：是内置的指令（`/compact`、`/clear`）就走指令的接口；像插件的指令
 * （`/名字 参数`，名字不分大小写）就先问服务，服务没有这条指令时当消息发出去；别的当消息发出去。返回值同
 * session.say：连不上服务时为 'unreachable'
 */
export function handleLine(
  session: Session,
  text: string,
  signal?: AbortSignal,
): Promise<'done' | 'unreachable'> {
  const command = parseCommand(text);
  if (command) return session.command(command, signal);
  const plugin = pluginPattern.exec(text);
  if (plugin) {
    return session.pluginCommand(plugin[1]!.toLowerCase(), (plugin[2] ?? '').trim(), text, signal);
  }
  return session.say(text, signal);
}

/**
 * 管道输入：逐行按顺序处理，每行（消息或指令）等它结束再处理下一行，读到 EOF 或 `/exit` 结束，
 * 跳过空行。连不上服务（发不出去、流中途断了、超时）时不再处理后面的行，返回退出码 1；
 * 模型出错、指令失败照常接着下一行。返回退出码
 */
export async function runLines(
  lines: AsyncIterable<string> | Iterable<string>,
  session: Session,
): Promise<number> {
  for await (const line of lines) {
    const text = line.trim();
    if (text === '/exit') break;
    if (text && (await handleLine(session, text)) === 'unreachable') return 1;
  }
  return 0;
}

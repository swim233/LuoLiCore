import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import type { ReadStream } from 'node:tty';
import { openSqliteStorage } from '../../core/index.js';
import { dataPaths, webDbPathOf, type Env } from '../../shared/config.js';
import { lastSeqs, openWebState } from '../web-state.js';
import { hashPassword, passwordLongEnough } from './password.js';

// pnpm passwd（ADR-0034）：在服务器上设登录的密码。设了以后全部登录作废（所有设备退出）。核心服务开着时也能运行：
// web.db 是 WAL，核心服务每次请求都现查库，删掉的登录马上认不出。不发登录通知（不在核心服务的进程里）

/** 给人看的字（用户审过，见 docs/behavior/server.md「登录」） */
export const passwdTexts = {
  prompt: '新密码：',
  again: '再次输入：',
  mismatch: '两次输入不一致',
  tooShort: '密码至少 12 个字符',
  done: '密码已设置，所有设备已退出登录',
} as const;

/**
 * 存下新密码：照核心服务的规矩找 web.db（LUOLI_WEB_DB，默认在 LUOLI_DB 所在目录下）；不存在时照核心服务第一次建库的
 * 规矩建（现有会话都算已读；旧版本的也照它的规矩升级；主库还不存在时没有会话，不建主库）。换掉密码、删掉全部登录。打不开 web.db 时抛错，
 * 消息同核心服务启动时的那一句
 */
export async function savePassword(env: Env, password: string, now = new Date()): Promise<void> {
  if (!passwordLongEnough(password)) throw new Error(passwdTexts.tooShort);
  const path = webDbPathOf(env);
  const { dbPath } = dataPaths(env);
  const hash = await hashPassword(password);
  let state;
  try {
    mkdirSync(dirname(path), { recursive: true });
    state = await openWebState(path, async (platform) => {
      if (!existsSync(dbPath)) return [];
      const storage = openSqliteStorage(dbPath);
      try {
        return await lastSeqs(storage, platform);
      } finally {
        storage.close();
      }
    });
  } catch (error) {
    throw new Error(`打开网页状态库失败（${path}）：${(error as Error).message}`, {
      cause: error,
    });
  }
  try {
    state.auth.setPassword(hash, now);
  } finally {
    state.close();
  }
}

type Output = { write(text: string): unknown };

/**
 * 跑一次 pnpm passwd，返回退出码。stdin 是终端时输两遍、不回显（Ctrl+C 放弃，退出码 130）；不是终端时（脚本、测试）
 * 读一行当密码，不要第二遍、不打提示。提示和出错写 stderr，设好了的那一句写 stdout
 */
export async function runPasswd({
  env,
  stdin,
  stdout,
  stderr,
}: {
  env: Env;
  stdin: NodeJS.ReadableStream & { isTTY?: boolean };
  stdout: Output;
  stderr: Output;
}): Promise<number> {
  let password: string;
  if (stdin.isTTY) {
    const tty = stdin as ReadStream;
    const first = await readHidden(tty, stderr, passwdTexts.prompt);
    if (first === undefined) return 130;
    if (!passwordLongEnough(first)) {
      stderr.write(`${passwdTexts.tooShort}\n`);
      return 1;
    }
    const second = await readHidden(tty, stderr, passwdTexts.again);
    if (second === undefined) return 130;
    if (first !== second) {
      stderr.write(`${passwdTexts.mismatch}\n`);
      return 1;
    }
    password = first;
  } else {
    password = await firstLine(stdin);
    if (!passwordLongEnough(password)) {
      stderr.write(`${passwdTexts.tooShort}\n`);
      return 1;
    }
  }
  try {
    await savePassword(env, password);
  } catch (error) {
    stderr.write(`${(error as Error).message}\n`);
    return 1;
  }
  stdout.write(`${passwdTexts.done}\n`);
  return 0;
}

/** 读第一行（去掉行尾的 \r\n、\n）；什么都没有时是空的 */
async function firstLine(input: NodeJS.ReadableStream): Promise<string> {
  const lines = createInterface({ input, terminal: false, crlfDelay: Infinity });
  try {
    for await (const line of lines) return line;
    return '';
  } finally {
    lines.close();
  }
}

/**
 * 终端里读一行、不回显：回车结束；退格删一个字；Ctrl+U 清空；Ctrl+C、空行上的 Ctrl+D 放弃（undefined）。方向键这类
 * 转义序列、粘贴时的括号标记丢掉，其余控制字符不收
 */
function readHidden(
  input: ReadStream,
  output: Output,
  prompt: string,
): Promise<string | undefined> {
  output.write(prompt);
  return new Promise((resolve) => {
    let value = '';
    // 转义序列：ESC 之后（esc）、ESC [ 之后到结束字节（csi）、ESC O 之后的一个字（ss3）
    let state: 'text' | 'esc' | 'csi' | 'ss3' = 'text';
    const finish = (result: string | undefined) => {
      input.off('data', onData);
      input.setRawMode(false);
      input.pause();
      output.write('\n');
      resolve(result);
    };
    const onData = (chunk: Buffer | string) => {
      for (const char of String(chunk)) {
        const code = char.codePointAt(0)!;
        if (state === 'esc') {
          state = char === '[' ? 'csi' : char === 'O' ? 'ss3' : 'text';
          continue;
        }
        if (state === 'csi') {
          if (code >= 0x40 && code <= 0x7e) state = 'text';
          continue;
        }
        if (state === 'ss3') {
          state = 'text';
          continue;
        }
        if (code === 0x0d || code === 0x0a) return finish(value);
        if (code === 0x03) return finish(undefined);
        if (code === 0x04) {
          if (value === '') return finish(undefined);
          continue;
        }
        if (code === 0x7f || code === 0x08) value = [...value].slice(0, -1).join('');
        else if (code === 0x15) value = '';
        else if (code === 0x1b) state = 'esc';
        else if (code >= 0x20) value += char;
      }
    };
    input.setEncoding('utf8');
    input.setRawMode(true);
    input.on('data', onData);
    input.resume();
  });
}

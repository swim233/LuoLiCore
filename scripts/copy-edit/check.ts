/* 文案编辑器：改过字以后在后台跑类型检查。同时只跑一个，又有新的改动就停掉重来。 */
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Check } from '../../src/web/dev/copy/api.js';

const TSC = createRequire(import.meta.url).resolve('typescript/bin/tsc');
const WAIT_MS = 1000;

/** tsc 报的错：「文件(行,列): error TS1234: 说明」，下面缩进的几行是补充，不要 */
export function parseErrors(out: string): Check['errors'] {
  return [...out.matchAll(/^(\S.*?)\((\d+),\d+\): error TS\d+: (.*)$/gm)].map((m) => ({
    file: m[1]!,
    line: Number(m[2]),
    message: m[3]!,
  }));
}

export class Checker {
  private state: Check = { state: 'idle', errors: [] };
  private readonly projects = new Set(['src/web']);
  private timer?: NodeJS.Timeout;
  private child?: ChildProcess;
  /** 第几轮：停掉的那一轮不许写结果 */
  private round = 0;

  /** cache：放增量编译中间结果的目录 */
  constructor(
    private readonly root: string,
    private readonly cache: string,
  ) {}

  get(): Check {
    return this.state;
  }

  /** 这个文件改过了，等一秒再查 */
  touched(file: string): void {
    if (file.startsWith('packages/ui/')) this.projects.add('packages/ui');
    this.stop();
    this.state = { state: 'running', errors: [] };
    this.timer = setTimeout(() => void this.run(), WAIT_MS);
  }

  stop(): void {
    this.round++;
    clearTimeout(this.timer);
    this.child?.kill();
    this.child = undefined;
  }

  private async run(): Promise<void> {
    const round = this.round;
    const errors = new Map<string, Check['errors'][number]>();
    let failed = false;
    for (const project of this.projects) {
      const { code, out } = await this.tsc(project);
      if (round !== this.round) return;
      if (code === 0) continue;
      failed = true;
      const found = parseErrors(out);
      if (found.length === 0) found.push({ file: project, line: 0, message: out.trim() });
      for (const e of found) errors.set(`${e.file}:${e.line} ${e.message}`, e);
    }
    this.state = { state: failed ? 'bad' : 'ok', errors: [...errors.values()] };
  }

  private tsc(project: string): Promise<{ code: number | null; out: string }> {
    const info = join(this.cache, `${project.replaceAll('/', '-')}.tsbuildinfo`);
    const args = ['--noEmit', '-p', project, '--pretty', 'false', '--incremental'];
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [TSC, ...args, '--tsBuildInfoFile', info], {
        cwd: this.root,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      this.child = child;
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      child.on('error', (e) => resolve({ code: null, out: e.message }));
      child.on('close', (code) => resolve({ code, out }));
    });
  }
}

import { resolve } from 'node:path';
import { backupData, defaultKeepDays } from './backup-data.js';

// pnpm backup <备份目录> [--keep-days 天数]：备份主库、web.db、feeds.db、workers.db、location.db、设置文件、数据目录的
// prompts/ 和 plugins/、人设文件（见 backup-data.ts）。
// 照核心服务的规矩找这几个文件（读工作目录的 .env）。服务器上由 luoli-backup.service 每天运行一次，更新前钩子也
// 经它运行一次（deploy/）。须以运行核心服务的用户执行：以 root 运行时，SQLite 可能在数据目录里建出 root 的 -wal、
// -shm 文件，核心服务就打不开库了

const usage = '用法：pnpm backup <备份目录> [--keep-days 天数]';

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
let to: string | undefined;
let keepDays = defaultKeepDays;
for (let i = 0; i < args.length; i++) {
  const arg = args[i]!;
  if (arg === '--keep-days') {
    const value = Number(args[++i]);
    if (!Number.isInteger(value) || value < 1) fail('--keep-days 须为正整数');
    keepDays = value;
  } else if (to === undefined && !arg.startsWith('-')) {
    to = arg;
  } else {
    fail(usage);
  }
}
if (to === undefined) fail(usage);
if (process.getuid?.() === 0) fail('不可以 root 身份运行，请以运行核心服务的用户执行');

try {
  const report = await backupData({ env: process.env, to: resolve(to), keepDays });
  for (const file of report.copied) console.log(`已备份 ${file}`);
  for (const file of report.skipped) console.log(`已跳过 ${file}：文件不存在`);
  for (const name of report.pruned) console.log(`已删除超过 ${keepDays} 天的备份 ${name}`);
  console.log(`备份完成：${report.dir}`);
} catch (error) {
  fail((error as Error).message);
}

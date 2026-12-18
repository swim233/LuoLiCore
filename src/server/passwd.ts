import { runPasswd } from './auth/passwd.js';

// pnpm passwd（ADR-0034）：在服务器上设登录的密码，见 auth/passwd.ts

process.exitCode = await runPasswd({
  env: process.env,
  stdin: process.stdin,
  stdout: process.stdout,
  stderr: process.stderr,
});

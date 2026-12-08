import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    /* 一条用例的时限（默认 5 秒）：机器忙时全量跑，packages/ui 里几条遍历各种取值组合的用例会超过；单独跑最慢的一条不到 2 秒。
       这是根上唯一的一份配置，管全部测试（src、plugins、packages），没有按包另配 */
    testTimeout: 15_000,
    include: [
      'scripts/**/*.test.ts',
      'src/**/*.test.ts',
      'plugins/**/*.test.ts',
      'packages/*/src/**/*.test.ts',
      'packages/*/showcase/**/*.test.ts',
    ],
  },
});

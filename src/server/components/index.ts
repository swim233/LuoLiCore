import { avatars } from './avatars.js';
import type { Component } from './component.js';
import { titles } from './titles.js';

/** 全部组件，main.ts 和测试（test-kit.ts）用同一份。先后不要紧：各自要的东西到齐了就启动 */
export const componentList: readonly Component[] = [avatars, titles];

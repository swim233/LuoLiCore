import { avatars } from './avatars.js';
import { captions } from './captions.js';
import type { Component, PendingComponent } from './component.js';
import { contacts } from './contacts.js';
import { feeds } from './feeds.js';
import { gists } from './gists.js';
import { history } from './history.js';
import { location } from './location.js';
import { memories } from './memories.js';
import { requests } from './requests.js';
import { sendFiles } from './send-files.js';
import { tasks } from './tasks.js';
import { telegram } from './telegram.js';
import { titles } from './titles.js';
import { workers } from './workers.js';

/**
 * 全部组件，main.ts 和测试（test-kit.ts）用同一份。启动不看先后，各自要的东西到齐了就启动；发给模型的工具照这里的先后排（组件
 * 里再照组的先后），调换会改变请求的内容
 */
export const componentList: ReadonlyArray<Component | PendingComponent> = [
  avatars,
  titles,
  tasks,
  memories,
  history,
  sendFiles,
  captions,
  workers,
  location,
  // 下面的没有工具，先后没有影响
  feeds,
  requests,
  contacts,
  gists,
  telegram,
];

import type { ToolDefinition } from '../core/index.js';
import type { ConversationPlace } from './conversation-place.js';
import type { ServiceLayer } from './services/layer.js';
import type { SettingValues } from './settings/definitions.js';
import type { coreGroupIds } from './tool-names.js';
import type { SettingsToolGroup } from './types.js';

// 组件的工具怎么声明（ADR-0049）。工具写在组件的声明里，不在启动时登记：名字和开关在读设置之前就要有，发给模型的次序也不能随
// 启动的先后变。拼成清单在 toolbox.ts；组件没启动时工具留在清单和设置里，只是哪个会话都不给

/** 工具的定义里要的服务层：服务的清单（说明里列的、结果里的名称）和三个口子 */
export type ServingLayer = Pick<ServiceLayer, 'services' | 'call' | 'check' | 'readDoc'>;

/** 定义照什么写 */
export type ToolForm = {
  /** 此刻安装着的服务；一个都没有时没有 */
  readonly serving?: ServingLayer | undefined;
  /** 「测试监听」开着；关着时不给监听的部分 */
  readonly monitors: boolean;
};

/** 一组工具。组的先后、组里名字的先后就是发给模型的次序 */
export type ToolGroup = Pick<SettingsToolGroup, 'title' | 'desc' | 'needsService'> & {
  readonly id: (typeof coreGroupIds)[number];
  /** 总开关是哪一项设置，关着时这一组都不给 */
  readonly master?: 'LUOLI_MEMORY' | 'LUOLI_IMAGE_CAPTIONS' | 'LUOLI_WORKER';
  /** 可以写别的组件造的：谁造的和显示在哪一组分开 */
  readonly tools: readonly string[];
  /** worker 没有这一组 */
  readonly worker?: false;
};

/** 取组件给出的东西，工具执行时才调用。启动之前就要算出名字和说明，那时还没有 */
type Lazy<Given> = () => Given;

export type ToolDeclaration<Given> = {
  readonly groups: readonly ToolGroup[];
  /** 这个组件造的全部工具，先后不要紧（照组排） */
  define(given: Lazy<Given>, form: ToolForm): ToolDefinition[];
  /** 另有一份的：照名字换掉 define 里的，没给的不换 */
  readonly variants?: {
    /** 能分派 worker 时，她自己的（worker 的照 define） */
    dispatching?(given: Lazy<Given>, form: ToolForm): ToolDefinition[];
    /** 用合并后的那份记忆的会话（ADR-0042），她自己的 */
    sharedMemory?(given: Lazy<Given>): ToolDefinition[];
    /** 照此刻的设置，她和 worker 都换。when 为真时换 */
    readonly settings?: {
      when(values: SettingValues): boolean;
      define(given: Lazy<Given>): ToolDefinition[];
    };
  };
  /** 这个会话不给的（名字）；不知道是哪个会话时不给 conversation */
  withheld?(given: Given, conversation?: ConversationPlace): readonly string[];
  /** 只有 worker 有的：不进组，没有开关 */
  workerOnly?(given: Lazy<Given>): ToolDefinition[];
};

# @luoli/ui

洛璃网页面板组件库，涵盖设计变量、基础控件、滚动、浮层、表单控件、聊天内容与特效。采用霓虹深色配色（近黑基底，各窗口配以独立色相亮边），仅支持深色模式与桌面端 Chrome。设计背景见 [`docs/adr/0013-ui-component-library.md`](../../docs/adr/0013-ui-component-library.md)。

## 接入指南

本包不执行构建或发布，消费方直接引用源码（TypeScript 与 CSS），因此打包器须支持 `.ts`、`.tsx` 及 CSS `@import`（Vite 原生支持）。在同一 pnpm workspace 中声明依赖（本包另依赖 `@luoli/markdown` 以提供 Markdown 解析规则）：

```json
{ "dependencies": { "@luoli/ui": "workspace:*" } }
```

本包不提供总入口，按需导入子路径：

```tsx
import '@luoli/ui/styles.css';
import { Button } from '@luoli/ui/controls';

<Button variant="primary">保存</Button>;
```

消费方集成要求：

- **基础依赖**：提供 `react` 与 `react-dom`（19）。
- **样式引入与层叠**：入口引入一次 `@luoli/ui/styles.css` 并置于消费方样式之前；按需引入 `@luoli/ui/chat.css`、`@luoli/ui/fx.css`。消费方样式勿放入 `@layer`；本库样式均定义于 layer 内，层外规则天然覆盖库样式。
- **字体配置**：本库仅声明 `--ll-font-ui`、`--ll-font-mono`、`--ll-font-mono-ui`（等宽西文数字叠加界面中文字体）变量，不附带字体文件。
- **动画开关**：启动及切换设置时调用 `setMotionMode()`，依 `motionOn()` 为根元素添加 `motion` 或 `still` 类名；本库不持久化用户选择。
- **浮层挂载**：根元素须设置 `isolation: isolate`；使用 toast 时须在页面挂载一次 `<Toaster />`。
- **滚轮缓动与气泡**：启动时各调用一次 `installWheel()` 与 `installBubbleFrame()`；页面存在大型动画时通过 `busy` 传入进行状态。
- **动态与视频贴纸**：默认开箱即播。需在大动画或被遮挡期间暂停播放时，调用一次 `installPicMotion({ held })`，状态变化时调用 `refreshPicMotion()`；克隆页面作动画内容层时调用 `freezePicMotion(原件, 副本)`。

**光面**：

- 启动时调用一次 `startLitGrain()` 生成抖动噪点贴图；未调用时无抖动效果，其余行为不受影响。
- 窗口元素添加 `ll-lit` 类名，直接子元素放置 `<LitLayers />` 与 `<i class="ll-lit-line">`；自定义 `box-shadow` 须包含 `var(--ll-lit-halo)`。
- 通过 CSS 变量 `--ll-lit-hue`、`--ll-lit-x`、`--ll-lit-y`、`--ll-lit-scale` 配置光源颜色、圆心与缩放。
- 入场时添加 `data-lit-in`，瞬时高光调用 `litFlash()`；光面数量多或尺寸小时添加 `data-lit-still` 禁用光源位移。
- 整页压暗时根元素添加 `data-lit-dim` 并将 `--ll-lit-hue` 设为 `var(--ll-lit-dim-hue)`；压暗期间勿添加 `data-lit-in`。
- 对话框内置光面实现：通过 `DialogContent`、`ConfirmDialog` 的 `hue` 属性指定光色，未传时默认 `--ll-dialog-hue`，不继承所在窗口颜色。

**聊天内容**：

- 引用行经 `ChatBubble` 的 `quotes` 属性传入；助手发出的文件在 `parts` 中传入 `{ kind: 'files', … }`（类型见 `@luoli/ui/chat`）。本库仅负责渲染已准备好的文本与地址，分组与格式化由消费方完成。
- 自定义内容（如分派的 worker）可通过 `{ kind: 'node', node }` 嵌入；未执行的工具调用传入 `skipped`，并在 `label` 中填写原因。

**特效**：

- 星空特效调用 `sky.start(canvas, …)`，内部自行创建 Worker。
- 星尘特效需由消费方编写 Worker 入口文件并将消息转交给 `particleMessage`，实例化后传入 `fx.start(canvas, { worker })`。
- 环绕窗口的流光效果：窗口内放置 `<i class="ll-edge">`，触发时调用 `edgeRun(窗口)`。
- 特效画布须铺满视口，勿置于 CSS `zoom` 容器内；其余组件在缩放下可正常使用。

## 导出入口

| 入口                                        | 内容说明                                                                                                                                                                                         |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@luoli/ui/styles.css`                      | 设计变量、基础样式、三种「面」（玻璃面板 `ll-glass`、半透明面板 `ll-inset`、光面 `ll-lit`），以及控件、滚动、浮层与表单样式                                                                      |
| `@luoli/ui/controls`                        | 按钮、图标按钮、开关、分段选择、两步确认、标签、代码标签、头像、数字徽标、状态点、转圈、小箭头、提示条、空状态、骨架条、表单项、链接、标题、时间、统计格、数字滚动、能量槽、折叠、标签页、列表行 |
| `@luoli/ui/icons`                           | 自绘图标（四角星、缩小、放大、还原、拖动手柄、播放、暂停）及源自 Lucide 的通用图标                                                                                                               |
| `@luoli/ui/scroll`                          | 窗格 `Pane`（悬浮标题与输入框、上下渐变模糊）、长列表 `VirtualLog`、悬停高亮 `useGlide`、滚轮缓动 `installWheel`                                                                                 |
| `@luoli/ui/overlay`                         | 弹出框、下拉菜单、提示气泡、对话框与确认框、toast、看图层、资料卡                                                                                                                                |
| `@luoli/ui/forms`                           | 单行/密码/数字/多行输入、输入区（含紧凑单行）、下拉选择、复选框、单选、滑块、带校验表单项、列表编辑                                                                                              |
| `@luoli/ui/chat`、`@luoli/ui/chat.css`      | 聊天气泡（思考与工具折叠、引用行、发出文件）、Markdown、逐字输出与光标、正文高亮、图片与贴纸、打字指示点、终端                                                                                   |
| `@luoli/ui/layout`                          | 窗口骨架（窗口、栏、栏头）、名称与值、设置行                                                                                                                                                     |
| `@luoli/ui/accent`                          | 窗口强调色工具：`accentStyle`、使浮层继承窗口颜色的 `AccentProvider`                                                                                                                             |
| `@luoli/ui/md`                              | Markdown 纯逻辑（词法分析、单行预览），不含组件                                                                                                                                                  |
| `@luoli/ui/fx`、`@luoli/ui/fx.css`          | 星空背景、星尘粒子、环绕窗口的流光 `edgeRun`                                                                                                                                                     |
| `@luoli/ui/motion`                          | 动画开关：跟随系统、开、关                                                                                                                                                                       |
| `@luoli/ui/easing`                          | 动画曲线与时长（加载时部分项写入 CSS 变量）                                                                                                                                                      |
| `@luoli/ui/env`                             | 窄屏、指针设备与低性能环境判断（加载时读取 `window`）                                                                                                                                            |
| `@luoli/ui/slide`、`@luoli/ui/wheel`        | 平滑滚动与滚轮缓动算法                                                                                                                                                                           |
| `@luoli/ui/lit`                             | 光面两层 `LitLayers`、抖动噪点贴图 `startLitGrain`、瞬时高光 `litFlash`                                                                                                                          |
| `@luoli/ui/store`、`storage`、`url`、`util` | 极简状态库、`localStorage` 封装、网址识别与通用工具函数                                                                                                                                          |

各组件参数定义与接入方式见对应源文件顶部注释。

## 展示页

```sh
pnpm ui:dev   # 127.0.0.1:5174
```

展示页为独立开发入口，不经过面板，仅在开发期运行。新外观须先在展示页确认后再接入项目；顶栏支持切换动画开关与缩放比例。每个条目对应独立页面与哈希地址（`#button`），包含三个标签页：

- **预览**：大舞台、调节面板、用法代码与属性表；非自驱动组件由脚本演示交互。
- **代码**：引入语句、用法示例与样式片段。
- **全部状态**：按外观 × 尺寸 × 状态矩阵完整展示，用于核对视觉细节。

页面定义位于 `showcase/pages/` 下，通过 `definePage` 编写；属性名、关联条目 id 与调节项取值受类型检查，类型与默认值两列为手写内容。展示页规范见 [`docs/behavior/ui-lib.md`](../../docs/behavior/ui-lib.md)，设计决策见 ADR-0017（索引见 `docs/adr/README.md`）。

## 开发规范

- **样式分层与约束**：置于 `@layer`（`ll.tokens`、`ll.base`、`ll.controls`）内，类名以 `ll-` 为前缀、变量以 `--ll-` 为前缀；禁硬编码颜色字面值（`@property` 初始值除外）及 `!important`；悬停样式须包裹在 `@media (hover: hover)` 内；状态由 `data-*` 驱动。
- **动画与关动画**：仅使用 CSS 过渡与动画，不引入 Motion；关动画规则写于各目录 `still.css` 中，仅保留极短淡入淡出。
- **依赖与运行环境**：仅引用本包内部文件及 `package.json` 声明的依赖，不反向引用消费方代码；除 `@luoli/ui/env` 外入口加载时不访问 DOM（可在 Node 中 import，由测试守卫）。
- **文案与测试**：内置中文文案须预留可覆写属性；纯逻辑编写自动化测试（`pnpm test`），视觉与交互在展示页通过真实浏览器核验。

## 新增组件流程

1. 将组件与样式文件置于对应目录（如 `src/controls/Thing.tsx`、`src/controls/thing.css`）。
2. 在 `src/styles.css` 中 `@import` 样式文件，并在目录 `index.ts` 中导出。
3. 在展示页 `showcase/sections/` 编写全部状态区块，在 `showcase/entry-ids.ts` 登记条目 id，在 `showcase/entries.tsx` 新增清单行并挂载 `showcase/pages/` 下的页面定义。
4. 将纯逻辑抽离为独立文件并补充单元测试，最后在仓库根目录执行 `pnpm typecheck`、`pnpm lint`、`pnpm test`。

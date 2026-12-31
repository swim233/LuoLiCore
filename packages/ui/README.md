# @luoli/ui

洛璃网页面板组件库，涵盖设计变量、基础控件、滚动、浮层、表单控件与聊天内容，仅支持深色模式与桌面端 Chrome。包的边界见 [ADR-0013](../../docs/adr/0013-ui-component-library.md)，外观见 [ADR-0051](../../docs/adr/0051-web-panel-in-app-style.md)，配色、表面与动画的使用规则见 [`ui-lib.md`](../../docs/behavior/ui-lib.md)。

## 接入指南

本包不执行构建或发布，消费方直接引用 TypeScript 与 CSS 源码，因此打包器须支持 `.ts`、`.tsx` 及 CSS `@import`（Vite 原生支持）。请在同一 pnpm workspace 中声明依赖（本包另依赖 `@luoli/markdown` 以提供 Markdown 解析规则）：

```json
{ "dependencies": { "@luoli/ui": "workspace:*" } }
```

本包不提供总入口，请按需导入子路径：

```tsx
import '@luoli/ui/styles.css';
import { Button } from '@luoli/ui/controls';

<Button variant="primary">保存</Button>;
```

消费方集成要求如下：

- **基础依赖**：须提供 `react` 与 `react-dom`（版本 19）。
- **样式引入与层叠**：在入口处引入一次 `@luoli/ui/styles.css` 并置于消费方样式之前；按需引入 `@luoli/ui/chat.css`。消费方样式请勿放入 `@layer`；本库样式均定义于 layer 内，层外规则可天然覆盖库样式。
- **字体配置**：本库仅声明 `--ll-font-ui`、`--ll-font-mono` 与 `--ll-font-mono-ui`（等宽西文数字叠加界面中文字体）变量，不附带字体文件。
- **动画开关**：在启动及切换设置时调用 `setMotionMode()`，并依据 `motionOn()` 为根元素添加 `motion` 或 `still` 类名；本库不负责持久化用户选择。
- **浮层挂载**：根元素须设置 `isolation: isolate`；使用 toast 时须在页面中挂载一次 `<Toaster />`。
- **长按回车**：启动时调用一次 `installRepeatGuard()`，长按回车只触发一次；未调用时，长按会反复触发按钮与表单。
- **滚轮缓动与气泡**：启动时各调用一次 `installWheel()` 与 `installBubbleFrame()`；页面正在播放大型动画时，通过 `busy` 参数传入对应状态。
- **动态与视频贴纸**：默认自动播放。若需在大型动画或被遮挡期间暂停播放，请调用一次 `installPicMotion({ held })`，并在状态变化时调用 `refreshPicMotion()`；克隆页面作为动画内容层时，请调用 `freezePicMotion(原件, 副本)`。

**表面**：

- `ll-face` 仅绘制细边，底色由使用方设置；`ll-ctl` 用于控件，自带底色与细边；`ll-box` 用于分组，自带底色与圆角，不绘制细边。
- 置于 `--ll-l2` 底色之上的按钮须提亮一档：在容器上将 `--ll-btn-bg`、`--ll-btn-bg-hover` 设为 `--ll-chip`、`--ll-chip-hover`。

**聊天内容**：

- 引用行通过 `ChatBubble` 的 `quotes` 属性传入；助手发出的文件在 `parts` 中传入 `{ kind: 'files', … }`（具体类型见 `@luoli/ui/chat`）。本库仅负责渲染已准备好的文本与地址，数据分组与格式化由消费方完成。
- 自定义内容（例如分派的 worker）可通过 `{ kind: 'node', node }` 嵌入；对于未执行的工具调用，可传入 `skipped` 并在 `label` 中填写原因。

## 导出入口

| 入口                                                     | 内容说明                                                                                                                                                                                                                                                  |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@luoli/ui/styles.css`                                   | 设计变量、基础样式、表面（`ll-face`、`ll-ctl`、`ll-box`），以及控件、滚动、浮层、版面与表单样式                                                                                                                                                           |
| `@luoli/ui/controls`                                     | 按钮、图标按钮、开关、分段选择、两步确认、标签、代码标签、头像、数字徽标、状态点、转圈、小箭头、提示条、空状态、骨架条、表单项、链接、标题、时间、统计格、数字滚动、能量槽、折叠、标签页、列表行、选中底色 `SlideMark`、长按回车处理 `installRepeatGuard` |
| `@luoli/ui/icons`                                        | 自绘图标（四角星、缩小、放大、还原、拖动手柄、播放、暂停）及源自 Lucide 的通用图标                                                                                                                                                                        |
| `@luoli/ui/scroll`                                       | 窗格 `Pane`（悬浮标题与输入框，内容在上下边缘淡入底色）、长列表 `VirtualLog`、滚轮缓动 `installWheel`                                                                                                                                                     |
| `@luoli/ui/overlay`                                      | 弹出框、下拉菜单、提示气泡、对话框与确认框、toast、看图层、资料卡                                                                                                                                                                                         |
| `@luoli/ui/forms`                                        | 单行/密码/数字/多行输入、输入区（含紧凑单行模式）、下拉选择、复选框、单选、滑块、带校验表单项、列表编辑                                                                                                                                                   |
| `@luoli/ui/chat`、`@luoli/ui/chat.css`                   | 聊天气泡（思考与工具合并折叠、引用行、发出文件）、Markdown、逐字输出与光标、提及与网址高亮、图片与贴纸、打字指示点、终端                                                                                                                                  |
| `@luoli/ui/layout`                                       | 窗口骨架（窗口、栏、栏头）、名称与值、设置行                                                                                                                                                                                                              |
| `@luoli/ui/md`                                           | Markdown 纯逻辑（词法分析、单行预览），不含组件                                                                                                                                                                                                           |
| `@luoli/ui/motion`                                       | 动画开关：跟随系统、开启与关闭                                                                                                                                                                                                                            |
| `@luoli/ui/easing`                                       | 动画曲线与时长（加载时写入 CSS 变量），以及含文字位移使用的 `softSteps`（弹簧）、`bezierSteps`                                                                                                                                                            |
| `@luoli/ui/slide`、`@luoli/ui/wheel`                     | 平滑滚动与滚轮缓动算法                                                                                                                                                                                                                                    |
| `@luoli/ui/store`、`storage`、`url`、`util`、`clipboard` | 极简状态库、`localStorage` 封装、网址识别、通用工具函数与文字复制                                                                                                                                                                                         |

各组件的参数定义与接入方式详见对应源文件的顶部注释。

## 展示页

```sh
pnpm ui:dev   # 127.0.0.1:5174
```

展示页为独立开发入口，不经过面板，仅在开发期运行。新外观须先在展示页中确认，再接入项目；顶栏支持切换动画开关与缩放比例。每个条目对应独立页面与哈希地址（`#button`）；「基础」类（变量、刻度、面）为整页，组件条目包含以下三个标签页：

- **预览**：提供大舞台、调节面板、用法代码与属性表；非自驱动组件由脚本演示交互效果。
- **代码**：展示引入语句、用法示例与样式片段。
- **全部状态**：按外观 × 尺寸 × 状态矩阵完整呈现，用于核对视觉细节。

页面定义位于 `showcase/pages/` 下，通过 `definePage` 编写；属性名、关联条目 id 与调节项取值受类型检查约束，类型与默认值两列为手写内容。展示页规范见 [`docs/behavior/ui-lib.md`](../../docs/behavior/ui-lib.md)，设计决策见 ADR-0017（索引见 `docs/adr/README.md`）。

## 开发规范

- **样式分层与约束**：所有样式置于 `@layer`（`ll.tokens`、`ll.base`、`ll.controls`）内，类名以 `ll-` 为前缀，变量以 `--ll-` 为前缀；禁止硬编码颜色字面值（`@property` 初始值除外）及 `!important`；悬停样式须包裹在 `@media (hover: hover)` 内；组件状态统一由 `data-*` 属性驱动。
- **动画与关动画**：仅使用 CSS 过渡与动画，不引入 Motion；关动画规则编写于各目录的 `still.css` 中，仅保留极短的淡入淡出效果。
- **依赖与运行环境**：仅允许引用本包内部文件及 `package.json` 中声明的依赖，不得反向引用消费方代码；所有入口在模块加载时均不依赖 DOM（可在 Node 环境中直接导入，并由测试保障）。
- **文案与测试**：内置中文文案须预留可覆写的属性；纯逻辑模块须编写自动化测试（`pnpm test`），视觉与交互效果则在展示页中通过真实浏览器核验。

## 新增组件流程

1. 将组件与样式文件置于对应目录（例如 `src/controls/Thing.tsx` 与 `src/controls/thing.css`）。
2. 在 `src/styles.css` 中通过 `@import` 引入样式文件，并在所在目录的 `index.ts` 中导出组件。
3. 在展示页 `showcase/sections/` 中编写全部状态区块，在 `showcase/entry-ids.ts` 中登记条目 id，在 `showcase/entries.tsx` 中新增清单行并挂载 `showcase/pages/` 下的页面定义。
4. 将纯逻辑抽离为独立文件并补充单元测试，最后在仓库根目录执行 `pnpm typecheck`、`pnpm lint`、`pnpm test`。

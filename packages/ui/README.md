# @luoli/ui

洛璃网页面板的组件库：设计变量、基础控件、滚动、浮层、表单控件、聊天内容、特效。配色是霓虹（近黑的底，每个窗口一圈自己颜色的亮边），只有深色；只管桌面 Chrome。

为什么这样设计，见仓库的 `docs/adr/0013-ui-component-library.md`。

## 怎么用

这个包不构建、不发布，用它的项目直接引用源码（TypeScript 和 CSS），所以项目的打包器要能处理 `.ts`、`.tsx` 和 CSS 的 `@import`（Vite 可以）。在同一个 pnpm workspace 里把它声明成依赖（它还依赖本仓库的 `@luoli/markdown`，Markdown 的解析规则在那个包里）：

```json
{ "dependencies": { "@luoli/ui": "workspace:*" } }
```

没有总入口，用到哪个引哪个：

```tsx
import '@luoli/ui/styles.css';
import { Button } from '@luoli/ui/controls';

<Button variant="primary">保存</Button>;
```

用它的项目要自己做的事：

- 提供 `react` 和 `react-dom`（19）。
- 在入口引一次 `@luoli/ui/styles.css`，排在自己的样式前面。用到聊天内容、特效时，再引 `@luoli/ui/chat.css`、`@luoli/ui/fx.css`。
- 自己的样式不要放进 `@layer`：库的样式都在层里，层外的规则天然盖过库的。
- 字体：库只定了变量 `--ll-font-ui`、`--ll-font-mono`、`--ll-font-mono-ui`（等宽的英文数字加界面字体的中文，给要打中文的地方），不带字体文件。
- 动画开关：启动时、用户拨开关时调 `setMotionMode()`，再按 `motionOn()` 给根元素加上 `motion` 或 `still` 类。库不存用户的选择。
- 浮层：根元素加 `isolation: isolate`；用 toast 要在页面里挂一次 `<Toaster />`。
- 滚轮缓动、聊天气泡：启动时各调一次 `installWheel()`、`installBubbleFrame()`。页面里有大动画时，把「现在在不在走」经 `busy` 传给它们。
- 动态、视频贴纸：不接也能播。有要它们停下的时候（大动画、被别的东西整个盖住），调一次 `installPicMotion({ held })`，条件变了调 `refreshPicMotion()`；复制页面当动画的内容层时调 `freezePicMotion(原件, 副本)`。

光面：

- 启动时调一次 `startLitGrain()`，画抖动的噪点贴图。没调时没有抖动，其余照常。
- 窗口加 `ll-lit` 类，里面放 `<LitLayers />` 和一个 `<i class="ll-lit-line">`，都要是窗口的直接子元素。自己写 `box-shadow` 时带上 `var(--ll-lit-halo)`。
- 光的颜色、圆心、大小写在窗口的变量上：`--ll-lit-hue`、`--ll-lit-x`、`--ll-lit-y`、`--ll-lit-scale`。
- 入场给窗口加 `data-lit-in`，亮一下调 `litFlash()`，光不挪加 `data-lit-still`（一页里有很多个、或者很小的光面用）。
- 整页暗下去：根元素加 `data-lit-dim`，自己把 `--ll-lit-hue` 写成 `var(--ll-lit-dim-hue)`，暗着时别加 `data-lit-in`。
- 对话框的窗体也是光面，库自己写好了。光的颜色经 `hue` 传给 `DialogContent`、`ConfirmDialog`，不传时是 `--ll-dialog-hue`，不继承所在窗口的。

聊天内容：

- 引用行给 `ChatBubble` 传 `quotes`，她发出的文件在 `parts` 里放 `{ kind: 'files', … }`，类型在 `@luoli/ui/chat`。库只画写好的字和给的地址，怎么分组、怎么写由用的项目算好。
- 库不认识的内容（如派出的 worker）放 `{ kind: 'node', node }`，画在这一段该在的位置。没有执行的工具调用给 `skipped`，原因写进 `label`。

特效：

- 星空调 `sky.start(canvas, …)`，Worker 由库自己建。
- 星尘的 Worker 要自己写一个入口文件，在里面把消息交给 `particleMessage`，建好以后传给 `fx.start(canvas, { worker })`。
- 绕窗口一圈的流光：窗口里放一个 `<i class="ll-edge">`，要放的时候调 `edgeRun(窗口)`。
- 两块画布要铺满视口，不要放进 CSS `zoom` 里。别的组件放在缩放里照常用。

## 入口

| 入口                                        | 里面有什么                                                                                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@luoli/ui/styles.css`                      | 设计变量、基础样式，三种「面」（玻璃面板 `ll-glass`、半透明面板 `ll-inset`、光面 `ll-lit`），基础控件、滚动、浮层、表单控件的样式                                                                |
| `@luoli/ui/controls`                        | 按钮、图标按钮、开关、分段选择、两步确认、标签、代码标签、头像、数字徽标、状态点、转圈、小箭头、提示条、空状态、骨架条、表单项、链接、标题、时间、统计格、数字滚动、能量槽、折叠、标签页、列表行 |
| `@luoli/ui/icons`                           | 通用图标：手写的（四角星、缩小、放大、还原、拖动的把手、播放、暂停）和从 Lucide 抄来的（勾、叉、搜索、眼睛、加减、箭头、警告、信息、下载、各种文件等）                                           |
| `@luoli/ui/scroll`                          | 窗格 `Pane`（标题和输入框浮在内容上，上下渐变模糊）、长列表 `VirtualLog`、悬停高亮 `useGlide`、滚轮缓动 `installWheel`                                                                           |
| `@luoli/ui/overlay`                         | 弹出框、下拉菜单、提示气泡、对话框和确认框、toast、看图层、资料卡                                                                                                                                |
| `@luoli/ui/forms`                           | 单行、密码、数字、多行输入，输入区（含紧凑的一行），下拉选择、复选框、单选、滑块，带校验的表单项，列表编辑                                                                                       |
| `@luoli/ui/chat`、`@luoli/ui/chat.css`      | 聊天气泡（含思考与工具的折叠、转发与回复的引用行、她发出的文件）、Markdown、逐字输出和光标、正文高亮、图片和贴纸、打字的三个点、终端                                                             |
| `@luoli/ui/layout`                          | 窗口骨架（窗口、栏、栏头）、名称和值、设置行                                                                                                                                                     |
| `@luoli/ui/accent`                          | 换窗口的强调色：`accentStyle`、让浮层也用窗口颜色的 `AccentProvider`                                                                                                                             |
| `@luoli/ui/md`                              | Markdown 的纯逻辑（词法分析、一行预览），不带组件                                                                                                                                                |
| `@luoli/ui/fx`、`@luoli/ui/fx.css`          | 星空背景、星尘粒子、绕窗口一圈的流光 `edgeRun`                                                                                                                                                   |
| `@luoli/ui/motion`                          | 动画开关：跟随系统、开、关                                                                                                                                                                       |
| `@luoli/ui/easing`                          | 动画的曲线和时长（加载时会把其中几个写成 CSS 变量）                                                                                                                                              |
| `@luoli/ui/env`                             | 窄屏、有没有鼠标、性能低不低的判断（加载时会用到 `window`）                                                                                                                                      |
| `@luoli/ui/slide`、`@luoli/ui/wheel`        | 平滑滚动、滚轮缓动的算法                                                                                                                                                                         |
| `@luoli/ui/lit`                             | 光面的光和抖动两层 `LitLayers`、抖动的噪点贴图 `startLitGrain`、亮一下 `litFlash`                                                                                                                |
| `@luoli/ui/store`、`storage`、`url`、`util` | 极简的状态库、localStorage 的包装、网址识别、通用的小工具                                                                                                                                        |

每个组件收什么属性、怎么接，写在各自文件开头的注释里。

## 展示页

```sh
pnpm ui:dev   # 127.0.0.1:5174
```

展示页是库自己的开发入口，不经过面板，只在开发时跑。新的样子先摆在这里看，定了再用到项目里；顶栏能切动画开关和缩放。

一个条目一页、一个地址（`#button`），组件页三个标签：

- 预览：大舞台、调节的格子、用法代码、属性表。自己不会动的组件由一段脚本带着演示。
- 代码：引入、用法、样式。
- 全部状态：样子 × 尺寸 × 状态，核对样子时最全的地方。

每个组件一份手写的定义，放在 `showcase/pages/`，用 `definePage` 写。属性表的名字、相关条目的 id、调节项的值受类型检查；类型、默认值两列是手写的，查不了。

展示页的规矩见 `docs/behavior/ui-lib.md`，设计见 ADR-0017。

## 规矩

- 样式放进 `@layer`（`ll.tokens`、`ll.base`、`ll.controls`），类名以 `ll-` 开头，变量以 `--ll-` 开头。
- 样式里不写颜色字面值（颜色都起成 `tokens.css` 里的变量；`@property` 的初始值除外，规范要求写死）、不写 `!important`；悬停写在 `@media (hover: hover)` 里；变化用 `data-*` 属性。
- 关动画时的规则写在各目录的 `still.css` 里：只留很短的淡入淡出。
- 动画只用 CSS 的过渡和动画，不引 Motion。
- 只引包里自己的文件和 `package.json` 里声明的依赖；不引用它的项目的代码。库里的东西要知道项目的状态时，由项目传进来。
- 入口加载时不碰 DOM（node 里能 import），`@luoli/ui/env` 例外（加载时就读 `window`）；这一条由各入口的测试守着。
- 写死的中文都留了可以换的属性。
- 纯逻辑写自动化测试（`pnpm test`）；样子和交互在展示页上用真实浏览器看。

## 加一个组件

1. 组件文件和它的样式文件放进对应的目录（比如 `src/controls/Thing.tsx`、`src/controls/thing.css`）。
2. 样式在 `src/styles.css` 里 `@import`，组件在目录的 `index.ts` 里转出。
3. 展示页：把它的各种状态写成一块放进 `showcase/sections/`；在 `showcase/entry-ids.ts` 里加上它的 id，在条目的清单 `showcase/entries.tsx` 里加一行；再在 `showcase/pages/` 里写一份它的页面定义（照 `pages/button.tsx`），挂在清单那一行的 `page` 上。
4. 纯逻辑抽成单独的文件、写测试。
5. 在仓库根目录跑 `pnpm typecheck`、`pnpm lint`、`pnpm test`。

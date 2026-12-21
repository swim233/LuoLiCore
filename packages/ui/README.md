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
- 字体：库只定了变量 `--ll-font-ui`、`--ll-font-mono`、`--ll-font-mono-ui`（等宽的英文数字加界面字体的中文，给输入框、编辑框这类要打中文的地方），不带字体文件。
- 动画开关：启动时、用户拨开关时调 `setMotionMode()`（`@luoli/ui/motion`），再按 `motionOn()` 给根元素加上 `motion` 或 `still` 类，库的样式靠这两个类决定关不关动画。库不存储用户的选择。
- 用浮层时：根元素加 `isolation: isolate`；用 toast 要在页面里挂一次 `<Toaster />`。
- 用对话框（`DialogContent`、`ConfirmDialog`）时：窗体是光面，库自己写好了，不用另外加光和细线；要有抖动，启动时同样调一次 `startLitGrain()`（没调时窗体没有抖动，其余照常）。光的颜色经 `hue` 传给 `DialogContent`、`ConfirmDialog`（任何 CSS 颜色）：窗体的颜色不跟外面走，窗体自己定了 `--ll-lit-hue`（没传 `hue` 时是 `--ll-dialog-hue`），所以不管它画在页面最外层，还是落在某个窗口的 DOM 里（从装在窗口里的弹出框里再开的对话框），都不继承窗口的颜色；要什么颜色由用的地方经 `hue` 给。光从左上角来，不挪、不入场。整页暗下去（根元素 `data-lit-dim`）时窗体的光也收到三成，颜色想褪成灰蓝就把 `hue` 传成 `var(--ll-lit-dim-hue)`。
- 用滚轮缓动、聊天气泡时：启动时各调一次 `installWheel()`、`installBubbleFrame()`。页面里有大动画时，把「现在在不在走」经 `busy` 传给它们。
- 气泡最上面要标「转发自」「回复」时：给 `ChatBubble` 传 `quotes`（`ChatQuote[]`，一行转发、一行回复，类型在 `@luoli/ui/chat`）。库只画写好的字，来源、被回复的消息怎么变成字，由用的项目算好。
- 气泡里要画她发出的文件时：`parts` 里放 `{ kind: 'files', groups, caption?, unsent? }`（类型 `ChatFileGroup`、`ChatFile` 在 `@luoli/ui/chat`）。库不认识核心服务的数据：分组（相册、一组文件、一组音频、单独一个）、名称、一行类型和大小（「PDF · 2.4 MB」）、显示和下载的地址（没有显示用的地址就画成「未保存」的卡片，没有下载用的地址就不出下载钮）、没发出去的几行都由用的项目算好。
- 放进 CSS `zoom` 里时：悬停高亮、滚轮缓动、长列表、气泡外框的补间、「长开」的浮层量位置和大小时都除以元素实际的缩放，放在缩放里照常用。星尘、背景星空的画布要铺满视口，不要放进缩放里。
- 用特效时：星空调 `sky.start(canvas, …)`，Worker 由库自己建。星尘的 Worker 要自己写一个入口文件，在里面把消息交给 `particleMessage`，建好以后传给 `fx.start(canvas, { worker })`。绕窗口一圈的流光：窗口里放一个 `<i class="ll-edge">`，要放的时候调 `edgeRun(窗口)`。
- 用光面时：启动时调一次 `startLitGrain()`（`@luoli/ui/lit`，画抖动的噪点贴图）。窗口加 `ll-lit` 类，里面放 `<LitLayers />`（光和抖动两层）和一个 `<i class="ll-lit-line">`（里面的亮边，盖在内容上面；外面的一圈和光晕是窗口自己的阴影，要自己写 `box-shadow` 时带上 `var(--ll-lit-halo)`），这几层都要是窗口的直接子元素（入场、亮一下、暗着这些状态只管自己的直接子元素，嵌在里面的别的光面不受影响）；光的颜色、圆心写在窗口的变量上（`--ll-lit-hue`、`--ll-lit-x`、`--ll-lit-y`），窗口比卡片大很多或小很多时用 `--ll-lit-scale` 调两团光的大小；一页里有很多个、或者很小的光面（小舞台、胶囊）想让光不挪，加 `data-lit-still`（入场、亮一下、暗着照旧）。入场给窗口加 `data-lit-in`，什么时候加自己定；要光亮一下调 `litFlash()`。整页暗下去（比如面板和核心服务的连接断了）：根元素加 `data-lit-dim`，光收到三成、不再挪；颜色自己把 `--ll-lit-hue` 写成 `var(--ll-lit-dim-hue)`（灰蓝），暗着时别加 `data-lit-in`。

## 入口

| 入口                                        | 里面有什么                                                                                                                                                                                       |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@luoli/ui/styles.css`                      | 设计变量、基础样式，三种「面」（玻璃面板 `ll-glass`、半透明面板 `ll-inset`、光面 `ll-lit`），基础控件、滚动、浮层、表单控件的样式                                                                |
| `@luoli/ui/controls`                        | 按钮、图标按钮、开关、分段选择、两步确认、标签、代码标签、头像、数字徽标、状态点、转圈、小箭头、提示条、空状态、骨架条、表单项、链接、标题、时间、统计格、数字滚动、能量槽、折叠、标签页、列表行 |
| `@luoli/ui/icons`                           | 通用图标：手写的（四角星、缩小、放大、还原、拖动的把手、播放、暂停）和从 Lucide 抄来的（勾、叉、搜索、眼睛、加减、箭头、警告、信息、下载、各种文件等）                                           |
| `@luoli/ui/scroll`                          | 窗格 `Pane`（标题和输入框浮在内容上，上下渐变模糊）、长列表 `VirtualLog`、悬停高亮 `useGlide`、滚轮缓动 `installWheel`                                                                           |
| `@luoli/ui/overlay`                         | 弹出框、下拉菜单、提示气泡、对话框和确认框、toast、看图层、资料卡                                                                                                                                |
| `@luoli/ui/forms`                           | 单行、密码、数字、多行输入，输入区（含紧凑的一行），下拉选择、复选框、单选、滑块，带校验的表单项，列表编辑                                                                                       |
| `@luoli/ui/chat`、`@luoli/ui/chat.css`      | 聊天气泡（含思考与工具的折叠、转发与回复的引用行、她发出的文件）、Markdown、逐字输出和光标、正文高亮、图片、打字的三个点、终端                                                                   |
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

它是这样的（设计见 `docs/adr/0017-ui-showcase-redesign.md`）：

- 外壳的样式和字体（近黑的底、Geist）只在展示页里，不进库；外壳里的按钮、输入框、标签页用库的，分段选择和舞台上的几个小钮是外壳自己写的。
- 不带地址打开到首页：一个活的演示，六张能玩的格子。
- 一个条目一页、一个地址（`#button`），左边一列全部条目，能筛选。
- 组件页三个标签：
  - 预览：组件放大了摆在大舞台上，自己不会动的由一段脚本带着演示；下面是调节的格子、用法代码、属性表。
  - 代码：引入、用法、样式。
  - 全部状态：这个组件的各种状态（样子 × 尺寸 × 状态），核对样子时最全的地方。
- 每个组件一份手写的定义，放在 `showcase/pages/`，用 `definePage` 写，挂在清单（`showcase/entries.tsx`）里那一行上；加一个组件的条目不写定义，类型检查报错。定义里是：舞台里摆什么、能调哪些项、演示的脚本、引入和用法代码、属性表、相关条目。属性表每一行的名字由类型检查对着组件的属性类型（`propsTable<ButtonProps>`），方法表对着对象的键（`methodsTable<typeof fx, 'fx'>`），相关条目的 id、各项的名字和值的类型也受检；类型、默认值两列是手写的。
- 页面上的字照面板的写法：写短语，不写解释性的句子。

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

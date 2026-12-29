# 组件库 @luoli/ui：抽离面板组件为仓库内源码包

> 状态：已生效

为消除网页面板中分散不一致的按钮、字号与间距实现并支持未来跨项目复用，将通用视觉与交互组件抽离为仓库内源码包 `@luoli/ui`（`packages/ui/`，纳入 pnpm workspace）。桌面外壳（窗口形变、胶囊、整理、全屏）与状态徽记与面板强耦合，继续留驻面板。

## 关键设计

- **包边界与导出**：面板直接引用源码，不单独构建、不发 npm。取消单一总入口，按子路径导出（如 `@luoli/ui/controls`、`@luoli/ui/scroll`），入口加载时禁触 DOM，保障 Node 环境纯函数测试不受影响。lint 强制约束仅网页面板可引用 `@luoli/ui`，库内禁引外部业务代码。
- **样式架构**：纯 CSS 置入 `@layer`，类名前缀 `ll-`，语义设计变量前缀 `--ll-`（默认「夜蓝星空」深色方案），消费方层外样式天然优先级更高，库内**严禁 `!important`**。状态用 `data-*`，悬停包裹 `@media (hover: hover)`；基础样式与框架解耦。
- **交互与动效**：无头交互基于锁定版本的 Base UI（`@base-ui/react`），提供键盘导航、焦点管理、无障碍属性与避让定位。库内仅用 CSS 过渡、不引 Motion；动画开关（跟随系统/开/关）位于 `@luoli/ui/motion`，偏好由消费方持久化。
- **解耦契约**：与面板外壳解耦（大动画状态通过参数透传）；与 AI SDK 解耦（气泡仅收自有展示结构，映射归消费方）。星空 Worker 由库自建，星尘 Worker 由消费方传入以便与徽记复用。通用图标自 Lucide 拷贝 SVG 内联，不加图标库依赖；`pnpm ui:dev` 启动独立展示页先确认样式再迁入面板。
- **依赖边界**：`react` 为 peer 依赖，自身声明 `@base-ui/react`、`@tanstack/react-virtual`、`@luoli/markdown`（ADR-0012）与 `marked`（仅类型），不内置字体文件。

## Considered Options

- **独立建仓发布 npm / 预构建产物**：唯一消费方场景属过早投入，且增加构建等待。
- **单一总入口 / CSS Modules / Tailwind / 无 `@layer`**：分别导致 Node 测试误触 DOM、强绑定 React 构建链、重写成本高且毛玻璃仍需原生 CSS、覆盖权重恶性膨胀。
- **自写浮层交互**：焦点、键盘与定位边界成本过高。
- **其他无头库**：React Aria（toast 实验性、缺滚动区）、Radix（缺数字输入/可搜索下拉）、Ark UI（大版本将改样式属性名）、Headless UI（组件不全且停更久）。Base UI 齐备且支持可逆 CSS 过渡，风险为其 1.0 较新、嵌套浮层有缺陷。
- **纳入外壳与徽记 / 引入 Storybook / 图标库依赖 / Motion**：耦合无复用价值，或依赖过重。

## Consequences

- 样式分为库内（`@layer`）与面板层外两部分；`ll-*` 类名与 `--ll-*` 变量构成面板隐式契约，重命名须同步改 `app.css`（无类型检查）。
- 接入 Base UI 增加约 160 kB JS（gzip ~53 kB），公网部署时再评估分包；版本锁定需手动验证升级。
- 排除 Vue 版、浅色主题、非桌面 Chrome、npm 发布、Storybook、组件自动测试（纯逻辑照旧）、重型数据/导航组件及内置字体。

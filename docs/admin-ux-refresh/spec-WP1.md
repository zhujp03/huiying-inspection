# Spec-WP1：视觉重设计基础（styles.css + MoreMenu + SearchSelect）

风险级：A 级（纯展示 + 新组件，零 JSX 逻辑改动）。
设计法典：`docs/admin-ux-refresh/visual-direction.md`（所有 token 值、组件规格、动效规范以它为准，冲突时以它为准）。

## 改什么

| 文件 | 动作 |
|---|---|
| `apps/admin/src/styles.css` | 整体重写（870 行 → 新版本），三层 token 结构 |
| `apps/admin/src/components/MoreMenu.jsx` | 新建 |
| `apps/admin/src/components/SearchSelect.jsx` | 新建 |
| `docs/admin-ux-refresh/design-system.md` | 新建（token 表 + 两组件规格） |

其它任何文件一律不碰。**禁止**：改任何现有 jsx 的一个字符、改 e2e、改 package.json、装依赖、外链字体、git 写命令。

## styles.css 要求

1. `:root` 三层：①原始层（orange/slate/green/amber/red/blue 色阶，值见 visual-direction 第 1 节）②语义层（--color-* 等）③组件尺寸变量。**:root 之外不得出现任何裸 hex/rgb**（阴影 rgba 只许出现在原始层定义的 --shadow-* 里）。
2. **现有选择器一个都不能删**（JSX 里都在用；含 .studio-* 顶栏系列、.admin-* 系列、.modal-*、.data-table、.filter-*、.questionnaire-*、.wizard-row、.registration-panel、.question-editor-panel、.admin-sidebar、.admin-user、.row-menu、.pager、.status-tabs 等全部 792 个选择器）。可以改它们的选择器块内容、可以新增选择器。
3. 组件状态齐备（默认/悬停/激活/:focus-visible/禁用/加载/错误），规格细节全部按 visual-direction 第 4 节：按钮高度 32/28、表格行 44、徽章 soft 底 700 字、侧栏 slate-900 + active 竖条、输入 focus 双环、弹窗 480/560 + radius 14。
4. 动效按 visual-direction 第 5 节：弹窗/菜单/toast 用 `@starting-style` + transition（不改 JSX 的前提下做入场）；所有 transition 只写具体属性；`@media (prefers-reduced-motion: reduce)` 兜底；禁 transition:all / ease-in 入场 / scale(0)。
5. `font-variant-numeric: tabular-nums` 用于数字场景（data-table、指标卡、pager 计数、时间戳）。
6. 旧 token 名（--orange/--ink/--muted/--line/--soft/--panel/--green/--red/--blue）在语义层保留别名（指向新值），防止遗漏引用直接瞎掉。

## MoreMenu.jsx 要求

- Props：`{ items, triggerLabel = "更多", align = "end", disabled = false }`，items：`[{ key, label, onClick, danger?, icon? }]`。
- 行为基准：`AdminWorkbench.jsx` 的 RowMenu（约 1700-1725 行：点外关闭用 closest 检查、aria-haspopup/aria-expanded、role=menu/menuitem、danger 类）——**保持一致并补齐键盘**：Enter/Space 开、Esc 关且焦点回触发器、↑↓ 在菜单项间移动（aria-activedescendant 或 roving tabindex）、点菜单外关闭、Tab 关闭。
- 危险项红色 + 与普通项之间 1px 分隔线。
- 组件自身不发任何请求；点击直接调 item.onClick（先关菜单再调）。
- 弹层定位：绝对定位于触发器下方，align="end" 时右对齐；超出视口边缘时简单翻转可不做，但最小宽度 180px。
- 动效：展开 opacity+scale(0.96)+translateY(-2px) 150ms ease-out，transform-origin 顶部；reduced-motion 降级。

## SearchSelect.jsx 要求

- Props：`{ options, value, onChange, placeholder, disabled, id, ariaLabel, hint, onLoadMore, hasMore, loadingMore, emptyText }`；options：`[{ value, label, hint }]`。
- `value`/`onChange` 与原生 `<select>` 完全一致（onChange 收 value 字符串）——后续替换原生 select 时父组件逻辑零改动。
- 只在传入的 options 内过滤（value/label/hint 三字段 contains，大小写不敏感）；不发请求。
- 关闭态显示已选 label（无选中显示 placeholder）；打开显示输入框 + 列表；hint 以灰字缀在 option label 后（区分同名门店）。
- 键盘：输入聚焦即过滤；↑↓ 移动高亮（滚动跟随）、Enter 选中、Esc 关闭并还原输入框为已选 label、Tab 关闭；Home/End 支持可选。
- ARIA：触发按钮 `role="combobox" aria-expanded aria-controls`，列表 `role="listbox"`，项 `role="option" aria-selected`；输入框带 `aria-autocomplete="list"`。
- 底部插槽：`onLoadMore && hasMore` 时渲染「加载更多」按钮行（loadingMore 时显示「正在加载…」禁点）；无匹配时显示 emptyText（默认「无匹配项」）且不可选中。
- 样式全部走 styles.css 新增的 class（组件文件内不写内联样式）。

## 边界情况

- options 为空数组：显示 emptyText。
- 长列表：max-height 280px 内部滚动，键盘跟随。
- 慢网络：loadingMore 只是底部行状态，不阻塞过滤。
- 危险菜单项与普通项混排时的分隔线。

## 不能动的东西（本活红线）

- 所有 `request(`、`API.admin`、`method:`、`body:` —— 本活根本不碰 jsx，理应为零。
- 冻结文件：routes.js / router.jsx / api/client.js / auth/AdminAuth.jsx / pages/AdminLogin.jsx / main.jsx / App.jsx / utils/store-cascade.js / tests/unit/admin-routes.test.js / BusinessUI.jsx。
- e2e 定位 class（铁律 8 全清单）。

## 验收标准（Reviewer 按第 7 节必查项 + 本规格）

1. `git diff --stat` 只含上述 4 个文件路径。
2. `grep -E "request\(|API\.admin|method:|body:" <diff>` 零命中。
3. `npm run build:admin` 通过（Node 24：`export PATH=/opt/homebrew/opt/node@24/bin:$PATH`）。
4. `npx playwright test` 全绿（123 基线）。
5. `validate-tokens.cjs --dir apps/admin/src`：styles.css 中 :root 之外零裸色值（TencentStoreMap.jsx 的地图 SDK 常量除外，不属本活）。
6. 选择器保全：重写前后 `grep -oE "^\.[a-z-_]+|^[\.a-z\-_,: ]+" styles.css` 的 class 集合不减少（写脚本对比，结果贴报告）。
7. 两新组件按 emil-design-eng Before/After/Why 表过一遍（:active 反馈、origin 在触发器、过渡只写具体属性）。
8. 键盘走查：仅键盘完成 MoreMenu 开/移/选/关/Esc 回焦、SearchSelect 过滤/选择/Esc。

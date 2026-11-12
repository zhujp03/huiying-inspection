# Admin 设计系统（WP1 交付）

参照 `docs/admin-ux-refresh/visual-direction.md`（Linear / Vercel / Stripe Dashboard 质感）。
代码落点：`apps/admin/src/styles.css`（:root 三层 token）+ `apps/admin/src/components/MoreMenu.jsx` + `apps/admin/src/components/SearchSelect.jsx`。
硬约束：`:root` 之外零裸色值（hex/rgb/rgba 一律引用 token）；旧 token 名保留别名；系统中文字体栈，禁外链字体。

---

## 1. Token 三层结构（全部定义在 `:root`）

### 第 ① 层：原始层 primitives（全站唯一允许裸 hex 的地方）

| 色阶 | 值 |
|---|---|
| orange-50 → 900 | `#FFF7ED #FFEDD5 #FED7AA #FDBA74 #FB923C #F97316 #EA580C #C2410C #9A3412 #7C2D12` |
| slate-50 → 950 | `#F8FAFC #F1F5F9 #E2E8F0 #CBD5E1 #94A3B8 #64748B #475569 #334155 #1E293B #0F172A #020617` |
| green-50/200/400/700 | `#F0FDF4 #BBF7D0 #4ADE80 #15803D` |
| amber-50/200/400/700 | `#FFFBEB #FDE68A #FBBF24 #B45309` |
| red-50/200/400/600/700/800 | `#FEF2F2 #FECACA #F87171 #DC2626 #B91C1C #991B1B` |
| blue-50/200/700 | `#EFF6FF #BFDBFE #1D4ED8` |
| 中性 | `--white #FFFFFF · --black #000000` |

说明：50/200/700 为 visual-direction 第 1 节给定值；400/600/800/950 是同色阶补档（Tailwind 同 hue 同值），用于：深底强调（sidebar active 竖条 orange-400、Trace 控制台 green-400/amber-400）、危险 hover/active（red-600/800）、暗色面板（slate-950）。

原始复合值（rgba 只允许出现在这里）：

| token | 值 | 用途 |
|---|---|---|
| `--shadow-pop` | `0 4px 16px rgba(15,23,42,.10)` | 菜单/下拉 |
| `--shadow-modal` | `0 16px 48px rgba(15,23,42,.18)` | 弹窗/登录卡 |
| `--shadow-toast` | `0 8px 24px rgba(15,23,42,.16)` | Toast |
| `--shadow-device` / `--shadow-switcher` | 同族 rgba | 手机原型投影 / 顶栏切换器 |
| `--scrim-modal` | `rgba(15,23,42,.45)` | 弹窗遮罩 |
| `--ring-soft` / `--ring-danger-soft` / `--ring-live-soft` | `rgba(234,88,12,.15)` / `rgba(185,28,28,.12)` / `rgba(74,222,128,.15)` | 输入 focus 软环 / 错误环 / live 圆点 |
| `--sidebar-row-hover` / `--sidebar-row-active` | `rgba(255,255,255,.06 / .08)` | 侧栏项悬停/激活底 |
| `--sidebar-chip-bg` / `--sidebar-divider` / `--chip-count-on-dark` | `rgba(255,255,255,.12 / .10 / .16)` | 侧栏计数徽章 / 分隔线 / 暗底计数 |
| `--surface-glass` | `rgba(255,255,255,.97)` | 手机原型毛玻璃栏 |

### 第 ② 层：语义层（组件样式只允许引用这一层）

| 语义 token | 值 | 用途 |
|---|---|---|
| `--color-bg` | slate-50 | 页面背景 / 表头底 / 行悬停底 |
| `--color-surface` | #FFFFFF | 卡片/面板 |
| `--color-surface-muted` / `-sunken` | slate-100 / slate-200 | 次级底 / 按压·内嵌底 |
| `--color-surface-raised` | #FFFFFF + shadow | 弹层 |
| `--color-fg` / `-secondary` / `-muted` / `-disabled` / `-faint` | slate-900 / 600 / 500 / 400 / 300 | 主文字 / 次要 / 辅助 / 禁用 / 图形弱化 |
| `--color-fg-on-primary` / `-on-dark` | #FFFFFF / slate-100 | 主色上文字 / 暗底文字 |
| `--color-border` / `-row` / `-strong` / `-hover` | slate-200 / 100 / 300 / 400 | 描边四级 |
| `--color-primary` / `-hover` / `-active` | orange-700 / 800 / 900 | 主操作（白底字 5.2:1，白字在其上 5.2:1） |
| `--color-primary-soft` / `-soft-border` | orange-50 / 200 | 选中态/轻强调底 |
| `--color-primary-emphasis` / `-indicator` | orange-400 / 300 | 深底强调（侧栏竖条）/ 可点行左指示条 |
| `--color-danger` / `-hover` / `-active` | red-700 / 600 / 800 | 危险操作（与主色橙彻底分离） |
| `--color-danger-soft` / `-soft-border` / `-emphasis` | red-50 / 200 / 400 | 危险软底/描边/深底强调 |
| `--color-success` / `-soft` / `-soft-border` / `-emphasis` | green-700 / 50 / 200 / 400 | 成功 |
| `--color-warning` / `-soft` / `-soft-border` / `-emphasis` | amber-700 / 50 / 200 / 400 | 警告 |
| `--color-info` / `-soft` / `-soft-border` | blue-700 / 50 / 200 | 信息 |
| `--color-sidebar` / `-fg` / `-fg-muted` / `-fg-active` | slate-900 / 300 / 400 / white | 侧栏（fg-muted 修复现状低对比，5.8:1） |
| `--color-ring` | orange-600 | 焦点环（白底 3.6:1 ≥3:1 控件标准，宽 2px） |
| `--focus-ring` / `--focus-ring-danger` | `0 0 0 3px --ring-soft / --ring-danger-soft` | 输入 focus 双环的外环 |
| `--chip-active-bg` / `-fg` | slate-900 / white | Tab/筛选 chips 选中态 |
| `--toast-bg` | slate-800 | Toast 底 |
| `--console-*`（bg/panel/raised/border/border-strong/fg/fg-secondary/fg-muted/accent/numeric） | slate-950/900/800/800/700/100/400/500/green-400/amber-400 | Trace 控制台暗色语义 |
| `--miniapp-*`（page-bg/hero-bg/hero-fg-muted/chip-bg/chip-fg/answer-bg/answer-fg/card-bg/fg/fg-soft/fg-muted） | slate 系映射 | 手机原型（Inspector 预览）语义 |

旧 token 别名（存量引用兼容，全部指向新语义值）：
`--orange → --color-primary · --orange-dark → --color-primary-hover · --orange-soft → --color-primary-soft · --ink → --color-fg · --muted → --color-fg-muted · --line → --color-border · --soft → --color-surface-muted · --panel → --color-surface · --green → --color-success · --red → --color-danger · --blue → --color-info`

### 第 ③ 层：组件层（尺寸 / 层级 / 动效）

| 组 | token |
|---|---|
| 间距（4 的倍数） | `--space-1 4 · 2 8 · 3 12 · 4 16 · 5 20 · 6 24 · 8 32`（px） |
| 圆角 | `--radius-xs 4 · -sm 6（输入/按钮） · -md 8（菜单/Toast） · -lg 10（卡片/面板） · -xl 14（弹窗） · -pill 999` |
| 控件尺寸 | `--control-h 32`（页面级按钮）· `--control-h-sm 28`（表格内/行内菜单触发器）· `--input-h 34` · `--table-row-h 44` · `--sidebar-w 232` · `--sidebar-brand-h 64` |
| 弹层 | `--menu-min-w 180` · `--menu-item-h 34` · `--modal-w-confirm 480` · `--modal-w-form 560` · `--listbox-max-h 280` |
| z-index | `--z-sticky 10 · --z-header 20 · --z-popover 40 · --z-modal 100 · --z-toast 200 · --z-reauth 300` |
| 动效时长 | `--dur-fast 120ms`（悬停）· `--dur-pop 150ms`（菜单/下拉）· `--dur-overlay 160ms`（遮罩）· `--dur-modal 200ms`（弹窗） |
| 缓动 | `--ease-pop ease-out` · `--ease-modal cubic-bezier(0.23,1,0.32,1)` |

字体：`--font-sans`（系统中文栈：-apple-system, BlinkMacSystemFont, PingFang SC, Microsoft YaHei, Noto Sans CJK SC, Segoe UI, sans-serif）、`--font-mono`（ui-monospace 系）。字号层级：页面标题 22/600 · 区块标题 15/600 · 正文 14/400（表格 13）· 辅助 13/400 slate-600 · 注脚 12/400 slate-500 · 数据大字 28/650。数字场景（data-table、metric-card、pager、campaign-summary、score-strip、receipt-total-strip、rs-score/rs-time、audit-timeline、submission-aside、trace-metrics、comparison-table 等）一律 `font-variant-numeric: tabular-nums`。

---

## 2. MoreMenu（`apps/admin/src/components/MoreMenu.jsx`）

### Props 签名

```jsx
MoreMenu({ items, triggerLabel = "更多", align = "end", disabled = false })
// items: [{ key, label, onClick, danger?, icon? }]
//        key: React key（缺省回退 label）；icon: phosphor 图标节点（可选）
// align: "end"（默认，右对齐）| "start"（左对齐）
```

### 结构与样式钩子（样式全部在 styles.css）

| 部位 | class |
|---|---|
| 根（点外关闭的 closest 边界） | `.more-menu` |
| 触发器 | `.more-menu__trigger`（28px 高，DotsThree 图标 + 文字） |
| 菜单 | `.more-menu__list`（min-width 180，radius 8，shadow-pop）/ `.more-menu__list--start` |
| 项 | `.more-menu__item`（34px 高，13.5px）/ 危险项 `.more-menu__item--danger`（red-700） |
| 图标 / 文字 | `.more-menu__icon` / `.more-menu__item-label` |
| 分隔线 | `.more-menu__separator`（1px，首个危险项之前自动渲染，role="separator"） |

### 状态一览

| 状态 | 表现 |
|---|---|
| 默认 | 触发器透明底 slate-600 字；菜单白底 slate-200 描边 |
| 悬停 | 触发器/菜单项 bg slate-50（`--color-bg`）、字 slate-900 |
| 激活（按住） | 菜单项 bg slate-100；触发器 `button:active` 下沉 1px |
| 键盘焦点 | 菜单项 focus 时 bg slate-50 + 字加深（outline 关闭，以底色指示；焦点由组件管理） |
| 打开态 | 触发器 `aria-expanded=true` bg slate-100 |
| 禁用 | `disabled`：字 slate-400 + cursor not-allowed，不降透明度 |
| 危险项 | red-700 字，hover/focus red-600 字 + red-50 底，与普通项之间 1px 分隔线 |

### 行为清单（键盘完备）

| 操作 | 行为 |
|---|---|
| 点击触发器 / Enter / Space | 开菜单（Enter/Space 走按钮原生 click） |
| 触发器 ↑ / ↓ | 开菜单并聚焦第一个菜单项 |
| 菜单内 ↑ / ↓ | 在菜单项间移动（clamp，真焦点移动，项 `tabIndex=-1`） |
| Home / End | 跳第一个 / 最后一个菜单项 |
| Esc | 关菜单且焦点回触发器（触发器上的 Esc 仅关闭） |
| Tab / Shift+Tab | 关菜单并放行浏览器默认焦点移动 |
| 点击菜单外 | 关菜单（`mousedown` + `closest(".more-menu")`，与 RowMenu 同法：菜单内按下不关，保证 onClick 触发） |
| 点击菜单项 | **先关菜单再调 `item.onClick()`**；组件不发任何请求 |
| `items` 为空 | 不渲染任何东西 |

ARIA：触发器 `aria-haspopup="menu" aria-expanded aria-controls`（仅打开时指向菜单 id）；菜单 `role="menu" aria-labelledby`；项 `role="menuitem"`；分隔线 `role="separator"`；危险项样式类与 RowMenu 的 `is-danger` 语义一致（本组件用 `more-menu__item--danger`）。

动效：展开 opacity 0→1 + scale(.96→1) + translateY(-2px→0)，150ms ease-out，`transform-origin` 在触发器方向（end=右上 / start=左上），用 `@starting-style` 实现（不改 JSX）；`prefers-reduced-motion` 下降级为 80ms 仅 opacity。

---

## 3. SearchSelect（`apps/admin/src/components/SearchSelect.jsx`）

### Props 签名

```jsx
SearchSelect({ options, value, onChange, placeholder = "请选择", disabled = false,
               id, ariaLabel, hint, onLoadMore, hasMore = false, loadingMore = false,
               emptyText = "无匹配项" })
// options: [{ value, label, hint? }] —— hint 灰字缀在 label 后（区分同名门店）
// value: 字符串；onChange(value: string)：与原生 <select> 契约一致——仅值变化才回调，
//        回调直接收 value 字符串（不是 event），替换原生 select 时父组件把
//        `(e) => setX(e.target.value)` 改成 `setX` 即可，其余逻辑零改动
```

### 结构与样式钩子（样式全部在 styles.css）

| 部位 | class |
|---|---|
| 根 | `.search-select`（`--disabled` 修饰）/ 帮助文字 `.search-select__hint` |
| 关闭态触发器 | `.search-select__trigger`（34px 高，同输入框观感）+ `.is-placeholder` |
| 触发器文字 / 箭头 | `.search-select__trigger-label` / `.search-select__caret`（打开旋转 180°） |
| 打开态输入框 | `.search-select__input`（role="combobox"） |
| 弹层 | `.search-select__panel`（radius 8 + shadow-pop + border slate-200） |
| 列表 | `.search-select__list`（max-height 280 内部滚动，overscroll-behavior: contain） |
| 选项 | `.search-select__option` + `.is-active`（键盘高亮）+ `.is-selected`（已选，尾部 ✓） |
| 选项 hint | `.search-select__option-hint`（右缀灰字，截断省略） |
| 空态 / 加载更多 | `.search-select__empty`（禁选行）/ `.search-select__more` |

### 状态一览

| 状态 | 表现 |
|---|---|
| 关闭·无选中 | 显示 placeholder，字 slate-400 |
| 关闭·已选中 | 显示已选 label，字 slate-900；value 不在 options 里时回显原值 |
| 悬停 | 触发器 border slate-400 |
| 打开 | border orange-600 + 3px 软环（`--focus-ring`），caret 旋转 |
| 输入聚焦即过滤 | value/label/hint 三段 contains、大小写不敏感；清空输入恢复全量 |
| 键盘高亮 | `.is-active` bg slate-50（与 hover 同底），aria-activedescendant 指向该项并 scrollIntoView(nearest) |
| 已选项 | `.is-selected` orange-700 字 + ✓ |
| 禁用 | bg slate-50 + border slate-200 + 字 slate-400，打不开 |
| 空态 | `emptyText`（默认「无匹配项」）禁选行，`role="option" aria-disabled="true"`，键盘/鼠标均不可选 |
| 加载更多 | `onLoadMore && hasMore` 才渲染；`loadingMore` 时文字「正在加载…」+ 禁点；行内状态，不阻塞过滤 |
| options 为空数组 | 打开即显示 emptyText |

### 行为清单（键盘完备）

| 操作 | 行为 |
|---|---|
| 点击触发器 / ↑ / ↓ | 打开面板，输入框自动聚焦，高亮当前选中项（无选中则第一项） |
| 输入 | 即时过滤传入 options（不发请求） |
| ↑ / ↓ | 移动高亮（列表滚动跟随，clamp 不循环） |
| Home / End | 跳首 / 尾 |
| Enter | 选中高亮项：值变化才调 `onChange(value)`，关面板、焦点回触发器 |
| 鼠标点选项 | mousedown 选中并 `preventDefault`（保住输入框焦点），同样仅在值变化时回调 |
| Esc | 关闭面板，显示还原为已选 label，焦点回触发器 |
| Tab / Shift+Tab | 关面板并放行默认焦点移动 |
| 点击面板外 | 关闭 |

ARIA：触发按钮与输入框均 `role="combobox"` + `aria-expanded` + `aria-haspopup="listbox"` + `aria-controls`；输入框 `aria-autocomplete="list"` + 动态 `aria-activedescendant`；弹层内 `role="listbox"`（`aria-label` 同传入 ariaLabel）、项 `role="option"` + `aria-selected`；列表项 id 形如 `<listboxId>-option-<index>`。

动效：面板展开 opacity + scale(.96→1) + translateY(-2px→0) 150ms ease-out，origin 左上，`@starting-style` 入场；reduced-motion 降级同 MoreMenu。

---

## 4. 既有组件规格速查（styles.css 已按此实现）

- **按钮**：页面级 32px / 表格行内 28px；字 13px/500；radius 6。primary=orange-700（hover 800 / active 900）；secondary 白底 + slate-300 描边（hover slate-50 底 slate-400 边 / active slate-100 底）；danger=red-700（hover 600 / active 800）；禁用=slate-100 底 + slate-400 字 + not-allowed（不降透明度）；`:focus-visible` 2px orange-600 环 offset 2px；`[aria-busy="true"]` cursor progress。
- **状态徽章**：pill、22px 高、12px/500、soft 底 + 700 系字（neutral=slate / warning=amber / info=blue / success=green / danger=red）。
- **表格**：表头 13px/500 slate-600 底 slate-50 高 40；行 44px、分隔 slate-100、悬停 slate-50；可点行（`.row-link`）左侧 2px orange-300 指示条；全表 tabular-nums。
- **侧栏**：232px、slate-900；品牌区 64px；项高 36、字 13.5px；hover white 6%；active white 8% + 白字 + 左 2px orange-400 竖条 + 图标 orange-400；用户区头像 32px orange-700 圆。
- **输入/下拉**：34px、radius 6、border slate-300；hover slate-400；focus border orange-600 + 3px 软环；`aria-invalid` 时 border red-600 + 红软环；禁用 slate-50 底。
- **弹窗**：确认型 480 / 表单型 560（`.modal-card--form`），radius 14，遮罩 `rgba(15,23,42,.45)`，标题 16/600，表单型底部按钮右对齐；危险确认用 `.button--danger`。
- **Toast**：右下角，slate-800 底白字，左侧 3px 状态边条（成功 green-400 / 错误 red-400），radius 8。
- **Tab/筛选 chips**：30px pill；未选中透明底 slate-600 字 hover slate-100 底；选中 slate-900 底白字；计数徽章选中时 white 16% 底。
- **动效决策表**：弹窗 200ms `cubic-bezier(0.23,1,0.32,1)` scale(.97→1) + 遮罩 fade 160ms；菜单/下拉 150ms ease-out scale(.96→1) + translateY(-2px→0)；Toast 180ms translateY(8px→0)；悬停只过渡 background-color/border-color/color（120ms）；Tab 切换/表格刷新瞬切；全部入场用 `@starting-style`（不改 JSX）；`@media (prefers-reduced-motion: reduce)` 下移除 transform 动效、仅保留 80ms opacity 过渡；全文件无 `transition: all`、无 ease-in 入场、无 scale(0)。

## 5. 校验方式

```bash
# 1) 零裸色值（:root 之外）：validator 仍会列出 :root 原始层定义与冻结 jsx 的图表色，
#    用下面脚本核验「:root 外为 0」
python3 - <<'EOF'
import re
src = open("apps/admin/src/styles.css").read()
start = src.index(":root"); i = src.index("{", start); depth = 0
for j in range(i, len(src)):
    depth += (src[j] == "{") - (src[j] == "}")
    if depth == 0: end = j; break
outside = src[end+1:]
print(sum(1 for line in outside.split("\n")
          if not line.strip().startswith(("/", "*"))
          and re.search(r'#[0-9A-Fa-f]{3,6}\b|\brgba?\s*\(', line)), "raw colors outside :root")
EOF
# 2) 选择器保全
diff <(grep -oE '\.[A-Za-z][A-Za-z0-9_-]*' /tmp/styles.orig.css | sort -u) \
     <(grep -oE '\.[A-Za-z][A-Za-z0-9_-]*' apps/admin/src/styles.css | sort -u)
# 3) 构建 / 回归
npm run build:admin && npx playwright test
```

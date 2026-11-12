# 视觉方向（WP1 第一步，包工头定稿）

参照物：Linear / Vercel / Stripe Dashboard 的质感——克制、结构清晰、信息密度适中、细节精确。
生成来源：`ui-ux-pro-max --design-system`（docs/admin-ux-refresh/design-system/huiying-admin/MASTER.md）+ `design-system` skill 三层 token 架构 + `animate` skill 动效规范。

**对生成结果的调整（生成建议 → 本方向，理由）**：
1. Fira Code/Fira Sans + Google Fonts 外链 → **系统中文栈**（铁律 9：国内访问不了 Google Fonts）。
2. 主色蓝 #1E40AF + 琥珀 CTA → **保留品牌橙、调成更高级的焦橙**（任务书允许且品牌「汇」已是橙色，换蓝等于换品牌）。
3. accent #D97706 + 黑字（3.2:1 不达标）→ 全部色彩对实测 ≥4.5:1。
4. 12px/24px 的大按钮内边距 → 紧凑运营台规格（28/32px 高），密度优先。
5. `transition: all 200ms` → 按属性精确过渡（animate 规范禁 `transition: all`）。

---

## 1. 色彩

### 原始层（primitive，唯一允许出现裸色值的地方）

品牌橙（Tailwind orange 同值，对比度可靠）：
`orange-50 #FFF7ED · 100 #FFEDD5 · 200 #FED7AA · 300 #FDBA74 · 400 #FB923C · 500 #F97316 · 600 #EA580C · 700 #C2410C · 800 #9A3412 · 900 #7C2D12`

中性（slate）：
`slate-50 #F8FAFC · 100 #F1F5F9 · 200 #E2E8F0 · 300 #CBD5E1 · 400 #94A3B8 · 500 #64748B · 600 #475569 · 700 #334155 · 800 #1E293B · 900 #0F172A`

状态：
`green-700 #15803D / green-50 #F0FDF4 / green-200 #BBF7D0 · amber-700 #B45309 / amber-50 #FFFBEB / amber-200 #FDE68A · red-700 #B91C1C / red-50 #FEF2F2 / red-200 #FECACA · blue-700 #1D4ED8 / blue-50 #EFF6FF / blue-200 #BFDBFE`

### 语义层（组件只允许引用语义 token）

| 语义 | 值 | 用途 |
|---|---|---|
| `--color-bg` | slate-50 | 页面背景 |
| `--color-surface` | #FFFFFF | 卡片/面板 |
| `--color-surface-raised` | #FFFFFF + shadow | 弹层（菜单/弹窗/toast） |
| `--color-fg` | slate-900 | 主文字（17:1） |
| `--color-fg-secondary` | slate-600 | 次要文字（7:1） |
| `--color-fg-muted` | slate-500 | 辅助文字/时间戳（4.8:1） |
| `--color-border` | slate-200 | 常规描边 |
| `--color-border-strong` | slate-300 | 输入框描边 |
| `--color-primary` | orange-700 #C2410C | 主操作底色/链接强调（白底上文字 5.2:1；白字在其上 5.2:1） |
| `--color-primary-hover` | orange-800 #9A3412 | 主操作悬停 |
| `--color-primary-active` | orange-900 #7C2D12 | 主操作按下 |
| `--color-primary-soft` | orange-50 / 文字 orange-700 | 选中态/轻强调底 |
| `--color-danger` | red-700 #B91C1C | 危险操作（6:1） |
| `--color-success/-warning/-info` | green/amber/blue-700 | 状态文字 |
| `--color-sidebar` | slate-900 #0F172A | 侧栏底 |
| `--color-sidebar-fg` | #CBD5E1 | 侧栏文字（≈11:1） |
| `--color-sidebar-fg-muted` | #94A3B8 | 侧栏次要/分组标题（5.8:1，修复现状低对比） |
| `--color-ring` | orange-600 #EA580C | 焦点环（对白底 3.6:1 ≥3:1 控件标准，环宽 2px） |

危险操作一律 red-700 系，**与主色橙彻底分离**（修复现状「删除=橙色」撞色问题）。

## 2. 字体与层级（≥4 级，全部系统字体）

`font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Segoe UI", sans-serif`
数字/编号/时间戳：同栈 + `font-variant-numeric: tabular-nums`。

| 级 | 规格 | 用途 |
|---|---|---|
| 页面标题 | 22px / 600 / slate-900 | PageHeader title（现状 34–40px 过大，收紧） |
| 区块标题 | 15px / 600 | panel 标题、卡片标题 |
| 正文/表格 | 14px / 400 | 表格行、表单值 |
| 辅助文字 | 13px / 400 / slate-600 | 说明、副标题 |
| 注脚 | 12px / 400 / slate-500 | 时间戳、pager 计数、hint |
| 数据大字 | 28px / 650 / tabular-nums | 概览指标卡数字 |

眉标（eyebrow）：12px / 500 / orange-700，字距 0.02em。

## 3. 间距 / 圆角 / 阴影 / 描边

- 间距 4 的倍数：`--space-1 4 · 2 8 · 3 12 · 4 16 · 5 20 · 6 24 · 8 32`。页面水平 padding 24，区块间距 16，卡片内 padding 16–20。
- 圆角：输入/按钮 6px；徽章 pill（999px）；卡片/面板 10px；弹窗 14px；菜单 8px。
- 结构靠 1px 描边（slate-200），阴影只给浮层：
  - `--shadow-pop` 0 4px 16px rgba(15,23,42,.10)（菜单/下拉）
  - `--shadow-modal` 0 16px 48px rgba(15,23,42,.18)（弹窗）
  - 卡片默认无投影，只有 border + 白底（Linear 风格）；悬停浮起的效果**不用于数据卡片**（数据不需要动）。
- z-index 层级：`--z-sticky 10 · --z-header 20 · --z-popover 40 · --z-modal 100 · --z-toast 200`。

## 4. 组件规格（每种含全部状态）

**按钮**（高 32px 页面级 / 28px 表格内；字 13px/500；radius 6）：
- primary：bg primary/白字；hover primary-hover；active primary-active；disabled：bg slate-100 字 slate-400 cursor not-allowed（**对比清晰可辨「禁用」，修复看板导出按钮像禁用的问题——可点按钮一律不降透明度到含糊）；
- secondary：白底 + border slate-300 + 字 slate-700；hover bg slate-50 border slate-400；active bg slate-100；
- 文字操作（表格行内）：13px slate-600，hover orange-700；危险文字操作：red-700，hover red-600 底 red-50；
- loading：文字换「正在…」+ `aria-busy`，禁点；
- `:focus-visible`：2px ring `--color-ring`，offset 2px。

**徽章（状态）**：pill、12px/500、高 22px、soft 底 + 700 系字：草稿/中性 slate（bg slate-100 字 slate-600）、待发布 amber、进行中 blue、已完成 green、已取消/危险 red。图标可选，不靠颜色单独表意。

**表格**：表头 13px/500 slate-600，bg slate-50，高 40px；行高 44px（紧凑可 40px），行分隔 1px slate-100；**行悬停 bg slate-50**（可点行加 cursor pointer + 左侧 2px orange-300 指示）；数字列右对齐 + tabular-nums；操作列右对齐。空状态：图标（slate-300）+ 标题（15px/600）+ 说明（13px slate-600）+ 行动按钮。

**侧栏**：宽 232px，bg slate-900；品牌区高 64；导航项高 36px、字 13.5px、图标 18px（Phosphor regular/fill 切换）；默认字 #CBD5E1；hover bg white 6% + 白字；**active：bg white 8% + 白字 + 图标 fill + 左侧 2px orange-400 竖条**；分组标题（业务/系统）11.5px/500 #94A3B8，上留 16px。底部用户区：头像 32px 圆（orange-700 底白字）+ 名（13px 白）+ 角色（12px #94A3B8）。

**输入/下拉**：高 34px、radius 6、border slate-300；placeholder slate-400；hover border slate-400；**focus：border orange-600 + 0 0 0 3px rgba(234,88,12,.15)**；disabled：bg slate-50 border slate-200 字 slate-400；错误：border red-600 + 0 0 0 3px rgba(185,28,28,.12)，提示文字 red-700 13px 带在字段下方（现有 form-message 结构不变）。

**弹窗（Modal/FormDialog）**：宽 480（确认型）/560（表单型）；radius 14；遮罩 rgba(15,23,42,.45)；标题 16px/600，描述 13.5px slate-600；底部按钮右对齐，主按钮居右；危险确认：主按钮换 danger 红。

**Toast**：右下角浮层，深底 slate-800 白字（或按成功/错误着色左边条 3px），13.5px，radius 8，自动消失。

**Tab/筛选 chips**：高 30px pill；未选中：字 slate-600 bg 透明 hover bg slate-100；选中：bg slate-900 白字（或 orange-soft 底 orange-700 字）；焦点同 ring。

**MoreMenu（新组件）**：触发器 28px 高图标按钮（DotsThree 图标）+ 文字「更多」可选；菜单：宽 ≥180px、radius 8、shadow-pop、bg 白、border slate-200；项高 34px、13.5px、左图标可选；危险项 red-700 + 与普通项间 1px 分隔线 + 菜单底部危险区；transform-origin 在触发器方向。

**SearchSelect（新组件）**：外观与输入框一致；触发显示当前选中 label + Chevrondown；输入即过滤已传入 options（value/label/hint 三段匹配，hint 灰字显示店号）；无匹配显示「无匹配项」禁用态行；键盘 ↑↓ 移动、Enter 选中、Esc 关闭、Home/End；`role="combobox"` + `aria-expanded` + listbox/option 语义；底部「加载更多」插槽（onLoadMore/hasMore 存在时渲染，loading 态显示「正在加载…」）。

## 5. 动效规范（animate skill 决策表）

| 场景 | 频率档 | 做/不做 | 规格 |
|---|---|---|---|
| 弹窗/确认框开 | 偶尔 | 做 | 内容 opacity 0→1 + scale .97→1，200ms `cubic-bezier(0.23,1,0.32,1)`；遮罩 fade 160ms |
| 弹窗关 | 偶尔 | 做 | 同路径退出 140ms（退出短于进入） |
| MoreMenu/SearchSelect 展开 | 偶尔 | 做 | origin 在触发器；opacity + scale .96→1 + translateY(-2px)，150ms ease-out |
| Toast 进出 | 偶尔 | 做 | 右下 translateY(8px)+opacity，180ms ease-out；消失 150ms |
| 悬停反馈（按钮/行/链接） | 高频 | 做 | 仅 color/background/border-color 120ms ease，无位移无缩放 |
| Tab/筛选切换、表格刷新、加载更多 | 极高频 | **不做**（瞬切） | — |
| 页面切换 | 高频 | 不做 | — |
| 卡片入场 stagger | — | 不做（运营台要即时） | — |

全局：`@media (prefers-reduced-motion: reduce)` 下所有 transform/scale 动效移除，仅保留 ≤150ms 的 opacity 过渡；所有过渡只写具体属性（禁 `transition: all`）；transform/opacity 之外不动画（宽高边距一律不参与动画）。

## 6. 落地约束（给 Worker 的红线）

1. `styles.css` 重写为三层 token 结构（primitives → semantic → component），**:root 定义**，全部组件样式改引语义 token。
2. **className 只增不删**（铁律 8）：现有 class 全保留，新样式可以挂新 class 或直接重定义现有 class 的样式。
3. 不引入依赖、不改 JSX、不动 vite 配置。
4. `validate-tokens.cjs` 复扫：styles.css 中除 `:root` 原始层定义外不得出现裸 hex（TencentStoreMap.jsx 的地图 SDK 样式不在本次范围）。
5. 每个组件状态齐备：默认/悬停/激活/焦点(:focus-visible)/禁用/加载/错误。
6. 对比度全部按第 1/2 节标注值执行（已算好 ≥4.5:1）。

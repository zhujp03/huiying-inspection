# Spec-WP2-D：数据看板（独占 surfaces/Dashboard.jsx）

风险级：A/B 级。前置：WP1 已合入（SearchSelect 组件可用、styles.css 已重写）。
可改文件：**仅** `apps/admin/src/surfaces/Dashboard.jsx`（如需新样式，写进本文件内联的 style 无——不允许；新样式挂在本文件 JSX 新 class 上，样式定义**追加到 `apps/admin/src/styles/dashboard.css`（新建）并在本文件顶部 import**——该 css 文件归本活所有）。如需改 e2e，仅限 tests/e2e/admin.spec.js 看板相关用例（本活预计不需要，e2e 不点门店下拉）。

## 改什么（4 项，全部 A/B 级，直接做）

1. **门店下拉换 SearchSelect**（Dashboard.jsx:175 现为原生 `<select>`）：
   - `options = stores.map(s => ({ value: s.id, label: s.name, hint: s.businessNo }))` —— hint 显示店号，解决两个「静安晶品店」分不清。
   - `value={filters.storeId}`，`onChange={(v) => patch("storeId", v)}`（与原生 select 完全一致的 value/onChange 语义）。
   - 保留「全部门店」空值语义：options 首项 `{ value: "", label: "全部门店" }`（与原生 option value="" 等价，触发行为不变）。
   - label 结构上保持 `admin-field`+`<span>门店</span>` 包裹与可访问名「门店」。
   - stores 只有 100 条（无加载更多游标），**不传 onLoadMore/hasMore**。
2. **区域禁用提示**（Dashboard.jsx:174）：区域 select 在未选城市时 disabled——在其 `<span>区域</span>` 后加说明或把第一个 option 文案在有城市时「全部区域」/无城市时「请先选城市」区分；最简：加 `title="请先选择门店城市"` 且在 label 下加一行 12px 灰字（仅 disabled 时显示）「请先选择城市」。禁止改变 disabled 逻辑本身。
3. **导出 Excel 按钮改次要样式**（Dashboard.jsx:165）：className `admin-primary` → `admin-secondary`。**disabled 条件、onClick、文案（含状态后缀拼接）一律不动。**
4. **加「导出记录」文字链接**：在导出按钮旁（同一 table-actions 容器内）加 `<a>` 或按钮文字链接，文案「导出记录」，点击 `navigate(adminPaths.page("exports"))`。import 方式：`import { navigate } from "../router.jsx"; import { adminPaths } from "../routes.js";`（与 AdminWorkbench.jsx:16 同源，模块级函数，自包含，不改 AdminWorkbench）。样式：次要文字链接（新 class 如 `text-link`，样式写在 dashboard.css）。

## 不能动的东西（红线）

- `query()`/`reset()`/`exportStats()`/`recheckExport()`/`buildParams()` 的任何逻辑与请求（路径、method、body、轮询次数、时序）。
- 五个 REPORTS tab、report-nav 交互、所有表格/图表渲染逻辑（useSorted/SortTh/Pager 一律不动）。
- 初始自动查询 `useEffect(() => { query(); }, [])` 不动。
- 冻结文件、styles.css（已被 WP1 定稿，本活不碰——新样式只进 dashboard.css）、CampaignWizard/AdminWorkbench/BusinessUI。
- 请求冻结：diff 中不得出现任何 `request(`/`API.admin` 增删改（现有行原样保留不算）。

## 边界情况

- stores 为空（接口失败）：SearchSelect 显示空态「无匹配项」，不崩。
- 同名门店：hint 店号必须可见（在选项行内，灰字缀后）。
- exportState.pending 时导出按钮 disabled 表现保持。

## 验收标准（Reviewer 逐条）

1. diff 只含 Dashboard.jsx + 新建 styles/dashboard.css（+ 如有 e2e 机械适配则登记）。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 命中行逐条解释（应全部为上下文行，无增删）。
3. `npm run build:admin` 通过；`npx playwright test` 123 用例全绿（尤其「数据看板展示统计报表并支持导出 Excel」「运营概览显示数据看板并可跳转」）。
4. 键盘：能用键盘完成门店搜索选择（Tab 到 combobox、输入过滤、↑↓、Enter 选中、Esc 取消）。
5. SearchSelect 的 value/onChange 接线与原生等价：选「全部门店」→ filters.storeId === "" → buildParams 不带 storeId（与改前一致）。
6. 1440×900 / 1280×720 / 1920×1080 无横向滚动、无重叠。
7. e2e class（本页无特殊 class 依赖，但 .report-nav/.filter-grid/.admin-field 等结构保持）。

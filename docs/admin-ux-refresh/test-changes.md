# e2e 改动登记（WP2-W：新建任务向导第 1 步选店合并）

基线：commit 8b3a213（WP1 合入后）。规则：断言一个不删、不放宽；每处改动附理由。
改动文件：仅 `tests/e2e/admin.spec.js`（第 1 步店名选择的机械适配）。

组件前提：店名原生 `<select>` 换成 WP1 的 `SearchSelect`（combobox + listbox 面板，选项 `role="option"`
携带 `data-value={option.value}`——后者为本次给 SearchSelect.jsx 增加的一行登记例外，见交付报告）。
`toHaveValue` 在 Playwright 中仅认 INPUT/TEXTAREA/SELECT（非输入元素直接抛 "Not an input element"），
故所有落在触发器上的 value 断言改为等价的触发器文案断言；`toBeDisabled/toBeEnabled` 依赖原生 disabled
属性，SearchSelect 触发器已渲染 `disabled`，断言原样保留未动。

| # | 位置（改前行号） | 改法 | 理由 |
|---|---|---|---|
| 1 | 新增 helper（wizardBusinessNoInput 之后） | 新增 `pickWizardStore(page, storeId)`：点触发器 → 在 `getByRole("listbox", { name: "店名" })` 内点 `[data-value=storeId]` | selectOption 不适用于 combobox；listbox 以 aria-label=店名 定位避免误入原生 select 的 option；data-value 钉死 storeId，同名门店可精确选中 |
| 2 | :123 `wizardStoreSelect(page,"店名").selectOption("store-one")` | 改为 `pickWizardStore(page, "store-one")` | 同 #1；选中后店号 JD-SH-001 断言原样未动 |
| 3 | :145-146 `店名 toBeDisabled` / 店号 `toBeDisabled` | 未改 | SearchSelect 触发器在 disabled 态渲染原生 disabled 属性，断言原样成立 |
| 4 | :148 `店名 toBeEnabled` | 未改 | 同 #3 |
| 5 | :149 `店名 toHaveValue("")` | 改为 `toHaveText("请选择门店")` | 触发按钮无 value 属性（Playwright 对 button 抛 Not an input element）；触发器显示占位符与「未选中」等价，文案精确匹配不放宽 |
| 6 | :151-152 选项文本断言（原生 option evaluateAll） | 改为：先点触发器展开，再 `storeListbox.getByRole("option").evaluateAll(...)` 读 `{data-value, text}`；期望值改为 label+hint 四条（如 `静安晶品店JD-SH-003 · 静安区`） | SearchSelect 选项仅存在于展开面板且不再渲染原生 `<option>`；hint「店号 · 区域」对全部选项展示（spec 第 1 条固定公式），断言仍钉死排序（店名优先）、同名区分（店号自然序）与 storeId 对应，强度不降 |
| 7 | :153 `selectOption("store-three")` | 改为 `storeListbox.locator('[data-value="store-three"]').click()`（面板已展开，直接点击） | 同 #1；后续 savedCampaign.storeId === "store-three" 断言原样未动 |
| 8 | :167 `店名 toHaveValue("")`（切未分品牌后） | 改为 `toHaveText("请选择门店")` | 同 #5；清空语义不变（店号断言原样） |
| 9 | :170 `selectOption("store-two")` | 改为 `pickWizardStore(page, "store-two")` | 同 #1；店号 JD-SH-10 断言原样未动 |
| 10 | :174 `selectOption("store-dup-two")` | 改为 `pickWizardStore(page, "store-dup-two")` | 同 #1；同名门店精确选中语义保留，店号 JD-SH-004 断言原样未动 |
| 11 | :184 `店名 toHaveValue("store-one")`（编辑回填） | 改为 `toHaveText("静安嘉里中心店")` | 闭合态显示选中项 label 而非 value；配合下一行店号 JD-SH-001 断言仍唯一锁定 store-one，不放宽 |
| 12 | :188 `店名 toHaveValue("")`（换品牌清空） | 改为 `toHaveText("请选择门店")` | 同 #5/#8 |

未受影响（确认无需改）：品牌 `selectOption`（:121、:147、:166、:173、:187 原生 select 不动）、
第 2 步「检索探店员 / 加载更多探店员」（向导指派步用例，:450-476 原样）、其余全部断言与请求断言。
expect 计数：194 → 199（不降反增，主控复核 grep -c "expect(" 实测）；test 数：35 → 36。

## 追加登记：tests/e2e/admin-routing.spec.js（超出原定文件范围的必要机械适配）

首跑发现 `admin-routing.spec.js` 也有两处用例经 `wizardFillStore(page)` 驱动第 1 步店名原生
select（组件替换后 selectOption 报 "Element is not a <select> element"，属同源机械断裂，
不适配则「123 全过」验收无法达成，故按同一规则追加适配并登记）：

| # | 位置 | 改法 | 理由 |
|---|---|---|---|
| R1 | :989-991 `wizardFillStore` 内 `店名 selectOption("store-one")` | 改为：点触发器展开 → `getByRole("listbox", { name: "店名" })` 内点 `[data-value="store-one"]` | 与 admin.spec.js #1 同一改法；helper 的两个调用用例（:329 向导首次保存 replace、:851 创建后直达另一任务编辑）的 URL/请求断言全部原样未动 |

## 追加登记：新增用例（非适配，acceptance #5 键盘完成的自动化证据）

| # | 位置 | 内容 | 理由 |
|---|---|---|---|
| N1 | admin.spec.js 末尾新增「店名 SearchSelect 键盘操作：区域检索、方向键高亮、Enter 精确选中同名店并带出店号」 | ArrowDown 开面板 → fill「静安区」仅命中 hint → 4 项；fill「晶品」→ 2 项同名店；↓ 高亮第二家 → Enter 选中 → 断言店号 JD-SH-004 + 触发器文案 | spec-WP2-W 验收 #5「键盘完成：选品牌→打开 combobox→输入过滤→↑↓→Enter 选中→店号带出」的持久化用例；expect 纯新增 5 条（194→199，含 heading 断言，Reviewer 复核实测），不删不放宽任何既有断言 |

## 已知与本 WP 无关的既有问题（未改动，供包工头/reviewer 裁决）

- `admin-routing.spec.js:29` 硬编码 `http://127.0.0.1:4174`（默认 ADMIN_PORT）。以
  `ADMIN_PORT=4176` 跑（本次任务钦定端口）该用例必失败（Expected 4174 / Received 4176）；
  在默认端口单独跑该用例通过（已实测 1 passed）。此硬编码先于本 WP 存在，且不属于
  「第 1 步店名机械适配」范围，故不改；如需支持任意端口，应把断言改为 `baseURL` 拼接。



# Spec-WP2-W：新建任务向导选店合并（独占 components/CampaignWizard.jsx）

风险级：B 级（交互结构调整，请求零变化）。前置：WP1 已合入（SearchSelect 可用）。
可改文件：`apps/admin/src/components/CampaignWizard.jsx`、新建 `apps/admin/src/styles/wizard.css`（在本文件 import）、`tests/e2e/admin.spec.js`（**仅限第 1 步店名选择的机械适配**，见下）。

## 改什么（只动第 1 步；第 2、3 步一行都不碰）

现状（CampaignWizard.jsx）：
- :329 品牌 `<select>`（brandValue，选项来自 brandGroups(searchedStores…)）
- :330 店名 `<select>`（form.storeId，选项 storeNameOptions(searchedStores, resolvedBrandId)，label 用 storeNameOptionLabel）
- :338 「检索门店」`<input>`（search.stores，按 name/businessNo/regionName 过滤 searchedStores）
- :339 「加载更多门店（已加载 N 家）」按钮（cursors.stores 游标）

改为：
1. **店名位置换成 SearchSelect**：
   - `options = nameOptions.map(s => ({ value: s.id, label: s.name, hint: [s.businessNo, s.regionName].filter(Boolean).join(" · ") }))`
     —— hint 含店号+区域：既区分同名店，又保住原「按区域搜索」能力（SearchSelect 对 value/label/hint 三字段匹配）。
   - 无品牌时：SearchSelect `disabled`（对应现状 `disabled={loading || !brandValue}`），placeholder「请先选择品牌」；品牌已选时 placeholder「请选择门店」。
   - `value={form.storeId}`，`onChange={(v) => patch("storeId", v)}` —— 与原生完全一致，**选中后一切联动不变**：店号自动带出（selectedStoreBusinessNo 推导不动）、品牌联动（selectBrand 不动）、后续步骤 payload 不变。
   - 可访问名保持「店名」（e2e getByLabel(/^店名/) 定位触发器）。
2. **删掉「检索门店」输入框和「加载更多门店」按钮**（:338-339），其功能并入 SearchSelect：
   - SearchSelect 内部过滤取代 search.stores 过滤；
   - `onLoadMore={() => loadMore("stores")}`、`hasMore={Boolean(cursors.stores)}`、`loadingMore={loadingMore.stores}` 接到加载更多插槽。
3. **searchedStores 的派生调整**（这是唯一的数据流变化，必须精确）：
   - `searchedStores` 原来同时喂 brandOptions 和 nameOptions；检索并入 SearchSelect 后：
     - nameOptions 改从 `activeStores` 派生（过滤交给 SearchSelect 内部）；
     - brandOptions 同样改从 `activeStores` 派生（品牌下拉不再随检索词缩窄——检索词现在只存在于店名下拉内部，品牌下拉随之缩窄没有意义且做不到）；
   - `search.stores` state 及其在 setSearch 的 stores 键可以移除（users/versions 的 search 键保留，第 2 步还在用）；
   - **交付说明里必须写清楚：合并后 search.stores 由谁接管（SearchSelect 内部 state）、brandOptions 数据源从 searchedStores 变 activeStores 的影响评估**。
4. **同名门店的选中精确性**（e2e 有「同名门店可精确选中其中一家」用例）：SearchSelect 选项按 value(storeId) 提交，天然精确；option 渲染时 label+hint 都显示。

## e2e 适配（tests/e2e/admin.spec.js，机械改写、断言不减）

受影响写法（`wizardStoreSelect(page, "店名").selectOption(...)` / `toBeDisabled` / `toBeEnabled`，约在 :121-190 区间的多个用例）：
- `selectOption("store-one")` → 等价三步：点击 combobox 触发器 → （如需过滤可 fill）→ 点击 `role="option"` 且匹配该店（建议给 option 加 `data-value` 属性以便 `page.getByRole("option").and(page.locator('[data-value="store-one"]'))` 精确点击，避免同名歧义）。
- `toBeDisabled()/toBeEnabled()`：SearchSelect 触发器是原生 `<button disabled>` 时 Playwright 判定仍有效——要求 SearchSelect 在 disabled 态把 disabled 属性落到触发按钮上。
- **绝不**删 expect / 放宽断言 / 改请求断言；每处改动登记 `docs/admin-ux-refresh/test-changes.md`。
- 品牌 selectOption（:121 等）不受影响，原样。

## 不能动的东西（红线）

- 四个初始请求、loadMore 的请求拼法（`${target.path}&cursor=`）、保存链路（saveCampaignInfo/saveRows/putDishes）、校验（validateRows/buildCampaignPayload）、脏检测、useNavigationGuard——**一行不动**。
- 第 2、3 步 JSX 与逻辑（探店员/问卷版本的检索与加载更多保持原样）。
- store-cascade.js（冻结）的调用方式：brandGroups/storeNameOptions/cascadeFromStore/duplicateStoreNames 仍用，只换数据源参数。
- 冻结文件、styles.css、Dashboard、AdminWorkbench、BusinessUI。
- `withSelected` 兜底逻辑（已选值在过滤后仍在场）——SearchSelect 需在 options 中始终包含当前已选项（父层用 withSelected 处理或确认 SearchSelect 显示已选 label 不依赖 options 过滤结果——按 spec-WP1，闭合态显示已选 label 由 options 查找，故父层必须继续用 withSelected 保证已选项在场）。

## 边界情况

- 品牌未选：店名 SearchSelect 禁用 + 提示。
- 门店在已加载 100 条之外（编辑回填反查未命中）：现状是 form.storeId 原值保留 + 摘要区 storeName 兜底——SearchSelect 闭合态显示同理：options 无此 value 时显示兜底文本（campaign?.storeName 或「已选门店（未在已加载列表）」）。交付说明写清采用的兜底。
- 加载更多到底（cursors.stores=null）：插槽隐藏。
- 同名门店精确选中（e2e 用例）。

## 验收标准（Reviewer 逐条）

1. diff 只含 CampaignWizard.jsx + styles/wizard.css（新建）+ admin.spec.js 第 1 步店名机械适配 + test-changes.md 登记。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 命中行全部为未改动的上下文行（第 1 步选店不发新请求）。
3. `npm run build:admin` 通过；`npx playwright test` 全绿（重点：向导创建、编辑回填级联、同名门店精确选中、未选品牌禁用、店号自动带出等用例）。
4. expect 数量不降：`grep -c "expect(" tests/e2e/admin.spec.js` ≥ 基线（基线数记录在交付报告）。
5. 键盘完成：选品牌 → 打开店名 combobox → 输入过滤 → ↑↓ → Enter 选中 → 店号带出。
6. 第 2、3 步 diff 为零（Reviewer 用 `git diff apps/admin/src/components/CampaignWizard.jsx` 分段核对）。
7. 保存草稿/发布的请求体与改前逐字节一致（e2e 已有断言覆盖；Reviewer 抽查 admin.spec.js 中 savedCampaign 断言未动）。

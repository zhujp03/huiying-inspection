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

---

# e2e 改动登记（WP3-B：探店任务列表操作收拢）

基线：commit fed32ce（WP3-A 合入后）。规则：断言一个不删、不放宽；每处改动附理由。
改动文件：`tests/e2e/admin.spec.js`、`tests/e2e/admin-recovery.spec.js`、`tests/e2e/admin-routing.spec.js`。
`admin-campaign-ordering.spec.js` 无需改动（只断言文本/窗口列/.pager，不点行内按钮；td 结构保留）。

组件前提：任务列表每行改为主操作 + 「更多」菜单（spec-WP3-B）。**fixture 里 campaign-one
「夏季门店服务品质暗访」是 draft**（contract-server.mjs:208），草稿行主操作为「发布」，
原平铺的「查看指派」按钮在草稿行不再渲染（进详情走 `tr.row-link` 行点击，行为同为
`onOpen(row)`）；「编辑/删除/整体取消」「清理测试数据」收进行内 MoreMenu，role 从 button
变为 menuitem 且仅菜单展开时在 DOM。由此产生两类机械适配：

- A 类（原「查看指派」直点 → 行点击）：草稿行特有，导航语义等价（同一 `onOpen(row)`），
  后续 URL/页面断言全部原样未动。
- B 类（菜单项直点 → 先点行内「更多」再点 menuitem）：按任务指令标准改法
  （row 内 `getByRole("button", { name: "更多" })` → click → `getByRole("menuitem", …)` → click）。

| # | 文件:改后行号 | 用例 | 类别 | 改法 | 理由 |
|---|---|---|---|---|---|
| 1 | admin.spec.js:96 | 探店任务指派、题库五十题、空导出和审计页面 | A | `查看指派`按钮点击 → `row /夏季门店服务品质暗访/ .click()` | campaign-one 为草稿行，按钮已不渲染；行点击同 onOpen 进详情，后续断言原样 |
| 2 | admin.spec.js:236 | 任务指派完整保存问卷、时间、预算和菜品 | A | 同 #1 | 同 #1 |
| 3 | admin.spec.js:495 | 向导指派步通过加载更多与检索选中第 100 名以外的探员 | A | 同 #1 | 同 #1 |
| 4 | admin.spec.js:539 | openExtendDialog helper（延期弹窗两用例共用） | A | 同 #1 | 同 #1；helper 一处改动覆盖两个延期用例 |
| 5 | admin-recovery.spec.js:295-297 | 清理预览遇到会话过期：重登后手动重试预览成功，且不自动清理 | B | 行内「清理测试数据」按钮点击 → 行内`更多`→ `menuitem 清理测试数据` | 清理入口收进菜单（超管+已取消行才有此项）；弹窗断言原样 |
| 6 | admin-recovery.spec.js:520 | 指派复合保存断点续跑：第一段成功后第二段 401，重登重试只补菜品步骤 | A | 同 #1 | 同 #1 |
| 7 | admin-recovery.spec.js:661 | 指派分段保存：第二段再次失败仍提示未保存，重试补跑且不重复第一段 | A | 同 #1 | 同 #1 |
| 8 | admin-recovery.spec.js:709-715 | 测试任务清理：非超管无入口；预览计数、逐字名称确认、清理后列表移除 | B | super 段：`getByRole("button", { name: "清理测试数据" })` count=1 断言与点击 → 先展开行内`更多`，`expect(menuitem 清理测试数据).toHaveCount(1)` 后点击 | 清理入口现为 menuitem（闭合时不在 DOM、role 非 button）；断言强度等同（存在性 count=1 → 展开后 menuitem count=1）；ops 段 count=0 断言（:706）原样保留仍成立（ops 无菜单项亦无触发器） |
| 9 | admin-routing.spec.js:233 | 浏览器返回/前进在列表与详情之间正确恢复 | A | 同 #1 | 同 #1；URL/历史断言原样 |
| 10 | admin-routing.spec.js:310-312 | 列表编辑进入的向导以 from=list 返回任务列表 | B | `getByRole("button", { name: "编辑", exact: true })` → 行内`更多`→ `menuitem 编辑` | 「编辑」收进草稿行菜单；目标 URL `?from=list` 断言原样 |
| 11 | admin-routing.spec.js:505 | 延期弹窗失败保持可编辑且参与离开保护 | A | 同 #1（行尾注释保留原「站内导航，Back 为同文档 popstate」说明） | 同 #1 |
| 12 | admin-routing.spec.js:867 | 创建后直达另一任务编辑再返回：各按 URL 拉取正确实体 | A | 同 #1 | 同 #1 |

未受影响（确认无需改）：admin.spec.js:390/:400（门店/用户列表删除，非任务行）、:484（门店加载更多用例的删除）、详情页指派表 RowMenu 的全部`更多`点击（:99、routing:391、recovery:521/:662 等）、任务详情页/向导/弹窗内所有按钮、admin-campaign-ordering.spec.js 全部断言。主操作「发布」「查看指派」直点语义不变（非草稿行的查看指派仍为直点按钮；本套件无用例点行内「发布」与「整体取消」，故无 B 类适配对象）。

expect 计数（改后实测 `grep -c "expect("`）：admin 199（基线 199）、admin-recovery 151（基线 151）、admin-routing 296（基线 296）、admin-campaign-ordering 12（基线 12）——全部持平不降；test 数 36/24/62/1 不减（主控更正：原文误写 26/63，Reviewer 复核实测 24/62，与基线一致）。



# e2e 改动登记（WP3-D：用户管理搜索框 + 行操作收拢 + 注册行换链接）

基线：commit 4b06c14（WP3-B 合入后）。规则：断言一个不删、不放宽；每处改动附理由。
改动文件：仅 `tests/e2e/admin.spec.js`。`admin-recovery.spec.js`、`admin-routing.spec.js`、
`admin-campaign-ordering.spec.js` 无用户管理行操作交互（routing 仅经 MENU_PAGES 点导航进
/admin/users，本 WP 渲染为纯新增搜索框，不影响任何既有断言），确认无需改。

组件前提：探员/管理员行操作由「编辑/停用/启用/删除」平铺改为主操作（编辑+启用）+「更多」
菜单（停用/删除，self 时菜单项 disabled+title）；注册审批行 approved_active/disabled 的
「停用/启用」按钮删除、换「去账号管理」链接（C3 批准）。fixture 无 self 行（登录态 id 为
`admin-<role>`，列表行 id 不含），故无 disabled 菜单项场景的既有用例需要适配；注册审批行
原「停用/启用」按钮无任何点击型用例（仅状态筛选文本断言），无 B 类适配对象，链接行为按
spec「等价能力验证」以新增断言覆盖。

| # | 位置（改后行号） | 用例 | 类别 | 改法 | 理由 |
|---|---|---|---|---|---|
| 1 | admin.spec.js:408-410（主控更正：原文 400-402 系插入 N1 前行号） | 用户管理支持删除账号且确认后提示成功 | B | 行内「删除」直点 → `row.getByRole("button", { name: "更多" })` → `page.getByRole("menuitem", { name: "删除" })` | 删除收进菜单（role button→menuitem、仅展开时在 DOM）；确认弹窗与成功 toast 断言原样未动，删除请求（DELETE + {revision}）不变 |

新增断言（非适配，N 类；spec 第 4 条「等价能力验证」的自动化证据）：

| # | 位置 | 内容 | 理由 |
|---|---|---|---|
| N1 | admin.spec.js「审批默认待审核并支持已批准、未通过和已停用筛选」 | 待审核/未通过筛选下 `去账号管理` count=0；已批准/已停用筛选下 count=1（+2×2=4 条 expect）；已停用筛选下点击链接并断言 URL 落在 `/admin/users/user-four/edit`（+1 条 expect） | 锁定链接出现条件（`row.userId && (approved_active || disabled)`）与 userId 导航目标（fixture 申请行 id 为 registration-four，若误用 row.id 则 URL 断言必失败）；fixture 用户表无 user-two/user-four（GET 404 是既有 fixture 数据边界，真实后端必然存在，见 investigation-C3 §2.3），故只断 URL 不断编辑页内容。原 8 条筛选断言全部原样未动 |

未受影响（确认无需改）：探员/管理员 tab 的「编辑」「启用」直点语义不变（本套件无用例点
用户行「停用」；fixture 也无 disable/enable 端点，原平铺按钮时代同样无用例覆盖）、注册审批
批准/不批准/重新打开（本套件无用例点击，筛选断言原样）、`.registration-panel` 内部结构保留、
任务列表 WP3-B 的全部「更多」点击（菜单结构未变）。

expect 计数（改后实测 `grep -c "expect("`）：admin 204（基线 199，+5 全部来自 N1）、
admin-recovery 151（基线 151）、admin-routing 296（基线 296）、admin-campaign-ordering 12
（基线 12）——只增不减；test 数：admin 36（不减），其余不变。

# e2e 改动登记（WP3-F：问卷题库面板换序 + 提交筛选重组/探店员 SearchSelect + 提交详情题目切换与归档卡片）

基线：commit 1fd617a（WP3-E 合入后）。规则：断言一个不删、不放宽；每处改动附理由。
改动文件：仅 `tests/e2e/admin.spec.js`。全量首跑核对：`admin-recovery.spec.js`（24 用例）、
`admin-routing.spec.js`（62 用例）、`admin-campaign-ordering.spec.js`（1 用例）均无探店员筛选、
区域/问卷状态筛选、`.submission-question-list` 计数、「小票原图归档」「更多筛选」挂点——确认无需改
（routing 仅 `门店筛选 selectOption` + `toHaveValue`，门店仍在第一行且保持原生 select，原样通过）。

组件前提：
1) 提交筛选第一行改「品牌/门店/探店员/提交时间」，区域、问卷状态挪入「更多筛选」（showAdvanced
   默认收起且条件渲染——收起时该区不渲染，getByLabel 直接超时，必须先点开「更多筛选」）。
2) 探店员筛选原生 select → SearchSelect（本套件无用例定位「探店员筛选」，无需适配；aria-label
   原文保留，将来用 getByLabel("探店员筛选") 仍可达）。
3) 提交详情「完整题目」默认「只看不得分（N）」（fixture submission-one 50 题中 answer!=="scored"
   共 3 题：index 0/17/34），故 `.submission-question-list article` 默认计数 50→3，两处 count(50)
   断言需先切「全部题目」再保留；区域/门店筛选 label 仍在 DOM，getByLabel 不依赖网格位置。
4) 「小票原图归档」行卡片化纯 class/结构包装（文案与按钮逻辑一字未动），无用例挂点。

| # | 位置（改后行号） | 用例 | 类别 | 改法 | 理由 |
|---|---|---|---|---|---|
| 1 | admin.spec.js:297-300（提交筛选、分类得分、菜品和审计详情） | 同名用例 | A（加展开步骤） | `区域筛选 selectOption` 前新增 `page.getByRole("button", { name: /更多筛选/ }).click()` | 区域挪进「更多筛选」，默认收起时未渲染；只加展开步骤，selectOption 与其后「应用筛选」「共 N 条」「周雨晴」断言一字未动（门店筛选仍在第一行原生 select，未动） |
| 2 | admin.spec.js:317-321（同上用例详情段） | 同上 | A（加切换步骤）+ N（新增断言） | `.submission-question-list article` count(50) 前新增：count(3) 默认视图断言 + 点 `getByRole("button", { name: /全部题目/ })` | 新默认「只看不得分（3）」下 article=3；先断默认视图（N 类新增），再切「全部题目」让原 count(50) 断言原样保留（50=questions.length，强度不降） |
| 3 | admin.spec.js:42-46（管理员登录、角色菜单和主要业务数据） | 同名用例 | A（加切换步骤）+ N（新增断言） | 同 #2：count(3) 默认视图断言 + 点「全部题目」后保留原 count(50) | 同 #2；其后 body 文本裸串正则断言与 consoleCollector.expectClean 原样未动 |

未受影响（确认无需改）：「提交记录导出携带至多不得分数筛选」用例（:332 起，先点「更多筛选」再
fill 最多不得分数——原步骤与本 WP 后的布局一致，原样通过）；探店任务/向导/题库全部用例（面板
换序不改任何定位：`row 名 /夏季版|秋季草稿版/` + 按钮名定位，两 CollapsiblePanel 内容一字未动，
评估分类仅加 defaultOpen={false} 收起——本套件无用例点分类面板内容）；admin-routing.spec.js
「提交筛选在详情往返后保持」（门店筛选第一行不变）、「问卷版本深链接」（仅断「完整题目」可见，
无计数断言）；admin-recovery.spec.js 无提交模块挂点。

expect 计数（改后实测 `grep -c "expect("`）：admin 206（基线 204，+2 来自 #2/#3 各 +1 条默认视图
count(3) 断言）、admin-recovery 151（基线 151）、admin-routing 296（基线 296）、
admin-campaign-ordering 12（基线 12）——只增不减，断言零删零放宽。

## WP3-G（导航分组 + 导出中心空态 + 文案统一）—— e2e 零改动

排查结论：本 WP 全部 UI 变化均无既有 e2e 挂点，测试文件未改（断言零增删零放宽）。

- 眉标 5 处改名（人员管理→用户管理 ×2、运营管理→提交记录、数据导出→导出中心、安全与审计→
  操作审计）：`grep -rn "运营管理\|人员管理\|数据导出\|安全与审计" tests/e2e/*.spec.js` 仅命中
  admin-recovery.spec.js:436 注释里的「运营管理员」（角色描述，非断言）。眉标是 PageHeader 内
  span，四个 spec 全部用 getByRole("button") 定位侧栏项，不读眉标文本。
- 导出中心空态卡片：admin.spec.js:110 `getByText(/还没有导出记录/)` 为子串正则，新标题
  「还没有导出记录」仍命中（同一断言、同一文本节点 strong，只换外围结构）。
- 侧栏分组：组标题 span.nav-group-label aria-hidden 不可聚焦；按钮仍为 nav 直接子节点（Fragment
  平铺），admin-routing.spec.js:30 `.admin-sidebar` 内 getByRole("button", { name }) 与 :17-22
  菜单→路径表不受影响。
- SubmissionDetail 注释修正仅注释行，无 DOM 变化。

expect 计数（改后实测见 WP3-G 交付报告）：admin 206 / admin-recovery 151 / admin-routing 296 /
admin-campaign-ordering 12，与 WP3-F 后基线一致（本 WP 未增删任何断言）。

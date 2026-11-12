# Spec-WP3-E：门店管理（AdminWorkbench.jsx + styles.css + copy-table + e2e 机械替换）

风险级：B 级。前置：WP1、WP3-D 已合入（串行）。
可改文件：`apps/admin/src/surfaces/AdminWorkbench.jsx`、`apps/admin/src/styles.css`、`tests/e2e/admin*.spec.js`（「编辑范围」→「编辑」文字替换，21 处）、`docs/admin-ux-refresh/copy-table.md`。

## 现状（Stores 组件 AdminWorkbench.jsx:445-493）

- :491 品牌面板 `brand-panel`（常驻展开：品牌表 + 新建品牌按钮）。
- :492 城市/品牌服务端筛选（URL query → usePagedRemote path，**请求带参数，不能动**）。
- :493 门店表：行操作「编辑范围」「删除」。

## 改什么

1. **品牌区块可折叠、默认收起**（:491）：
   - 用现有 `CollapsiblePanel`（AdminWorkbench.jsx:1244，`defaultOpen` prop 现成）或给 brand-panel 加同款折叠头；标题显示「品牌（{brandList.length}）」，`action` 放「新建品牌」按钮（折叠头右侧，收起时也能点）。
   - 展开后内容（品牌表格 + 重命名/停用/启用/删除 + askCreateBrand 等弹窗逻辑）**一字不动**。
   - `brand-panel` class 保留。
2. **门店列表关键字搜索**（纯前端）：
   - 位置：:492 筛选 panel 下方；class `list-search`（复用 WP3-D 的样式）。
   - 过滤维度：row.name（名称）、row.businessNo（店号）。只过滤已加载 rows；hint「仅在已加载的 {rows.length} 家门店中搜索」。
   - LoadMorePager rows 传参保持未过滤；DataPanel empty 文案在被过滤为空时显示（可加「没有匹配的门店」区分，登记 copy-table）。
   - **城市/品牌服务端筛选逻辑、hasFilter、清除筛选按钮、URL 编码全部不动**——关键字搜索不进 URL、不进请求。
3. **「编辑范围」改名「编辑」**（:493）：
   - 仅改按钮文案；onClick/onEdit(row.id) 不动。
   - e2e 21 处 `getByRole("button", { name: "编辑范围" })` → `{ name: "编辑" }`（admin.spec.js×1、admin-recovery.spec.js×13、admin-routing.spec.js×7）。逐处替换，**断言不动**。
   - copy-table.md 登记：位置（门店列表行）、旧文案、新文案、理由（编辑的是整个门店，不只是打卡范围）、e2e 替换处数。

## 红线

- brands 请求、stores 的 usePagedRemote path 拼接（含 cityRegionId/brandId 参数）、reloadStores、品牌四个操作（新建/重命名/停用/启用/删除）的 run/ask 参数。
- 门店删除 run 参数；StoreEditor 全部不动。
- 冻结文件、SearchSelect/MoreMenu/BusinessUI。

## 验收

1. diff 范围 = 上述 4 文件（e2e 仅 21 处文字替换）。
2. `git diff | grep -E "request\(|API\.admin|method:|body:"` 零增删。
3. action-inventory §8 门店管理逐条核对：新建品牌/重命名/停用/启用/删除（品牌）、编辑（原编辑范围）/删除（门店）全在、条件不变。
4. build:admin + playwright 全绿（recovery 套件重度使用门店编辑，重点盯）；expect 不降。
5. store/ops 账号视角：品牌默认收起、展开操作全可用；搜索过滤正确、hint 计数正确。
6. 三尺寸无横向滚动。

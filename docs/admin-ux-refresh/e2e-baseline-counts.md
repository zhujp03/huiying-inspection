# e2e 基线计数（Reviewer 验收用硬数据）

基线 commit c31ae1f（分支 design/admin-ux-refresh 起点）。**规则：任何活结束后，每个 spec 文件的 expect( 数量不得低于此基线；test 数量不得减少。**

| spec | expect( | test( |
|---|---|---|
| tests/e2e/admin.spec.js | 194 | 35 |
| tests/e2e/admin-campaign-ordering.spec.js | 12 | 1 |
| tests/e2e/admin-recovery.spec.js | 151 | 24 |
| tests/e2e/admin-routing.spec.js | 296 | 62 |
| tests/e2e/receipt-contract.spec.js | 15 | 1 |
| 合计 | 668 | 123 |

## e2e class 定位器全清单（铁律 8 保全对象）

.admin-sidebar / .admin-user / .cleanup-count-list / .conflict-server-fields / .data-table（td 结构）/.dish-requirement-row input / .dish-result-list article / .editor-footer / .empty-business / .feature-flag / .highlight-result-list article / .map-footer / .map-search-results button / .pager / .question-editor-panel / .question-filter-row / .question-pick-actions（及其 button.link-danger）/.question-pick-item（.is-active 及 .question-pick-main）/.question-pick-list button / .questionnaire-action-bar / .qw-error / .receipt-comparison（及其 input/textarea/select/button）/.receipt-thumbnail-list a / .registration-panel / .report-nav / .submission-question-list article / .wizard-row / .wizard-summary table tbody tr

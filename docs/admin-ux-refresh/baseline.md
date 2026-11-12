# 基线测试结果（WP0 第 3 步）

- 日期：2026-11-11
- 分支：`design/admin-ux-refresh`（基于 `fix/miniapp-h5-parity` @ `0d7ff54`）
- 环境：Node 24（`/opt/homebrew/opt/node@24/bin` 优先 PATH），macOS 本机

## npm run test:frontend

**结果：全部通过，零失败。**

链条：`check:runtime` → `test:production-source`（passed）→ `tests/frontend-contract.mjs`（passed）→ `vitest run tests/unit` → `build:admin`（passed）→ `tests/bundle-contract.mjs`（"admin production bundle: passed"）。

- 单元测试：**Test Files 46 passed (46)；Tests 543 passed (543)**
- 失败用例名单：**无**

## npx playwright test

**结果：123 passed (5.4m)，退出码 0，零失败、零 flaky。**

覆盖的 spec 文件：
- `tests/e2e/admin.spec.js`
- `tests/e2e/admin-campaign-ordering.spec.js`
- `tests/e2e/admin-recovery.spec.js`
- `tests/e2e/admin-routing.spec.js`
- `tests/e2e/receipt-contract.spec.js`

（`tests/e2e/h5-local/**` 按配置排除；`tests/e2e/parity/` 为用户在做的未跟踪目录，其中无 spec 文件，未参与采集。）

- 失败用例名单：**无**

## 结论

两条基线全绿。终审（WP5）要求：以上所有用例在本分支全部改动之后必须仍然全部通过；凡基线通过而终审失败的，即为本次改动引入的回归。

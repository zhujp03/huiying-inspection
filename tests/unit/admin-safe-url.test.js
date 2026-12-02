// Admin 外链安全过滤单测（纯函数，Node 环境直跑）：
// 仅放行 http(s) 绝对地址与单斜杠站内路径，其余（伪协议、协议相对、控制字符注入、非字符串）一律 null。
import { describe, expect, it } from "vitest";
import { safeHttpUrl } from "../../apps/admin/src/utils/safeUrl.js";

describe("admin safeHttpUrl", () => {
  it("returns safe http(s) URLs and same-site paths verbatim", () => {
    for (const value of ["https://a.example/x", "http://a.example", "/admin/stores", "/api/x?y=1#z"]) {
      expect(safeHttpUrl(value), value).toBe(value);
    }
  });

  it("rejects other schemes and protocol-relative or backslash paths", () => {
    for (const value of [
      "javascript:alert(1)", "JAVASCRIPT:alert(1)", "data:text/html,<script>", "vbscript:x",
      "//evil.example", "/\\evil.example", "\\\\evil.example",
    ]) {
      expect(safeHttpUrl(value), value).toBeNull();
    }
  });

  it("rejects leading whitespace/control chars and browser-stripped control chars", () => {
    for (const value of [
      " javascript:alert(1)", "\tjavascript:alert(1)", "java\tscript:alert(1)", "java\u0000script:alert(1)",
    ]) {
      expect(safeHttpUrl(value), value).toBeNull();
    }
  });

  it("rejects empty, whitespace-only and non-string input", () => {
    for (const value of ["", "   ", null, undefined, 123, {}]) {
      expect(safeHttpUrl(value), String(value)).toBeNull();
    }
  });
});

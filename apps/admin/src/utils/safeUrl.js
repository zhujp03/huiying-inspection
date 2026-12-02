// 管理后台外链过滤：仅放行 http(s) 绝对地址与单斜杠站内路径，供 Dashboard / AdminWorkbench /
// ReceiptComparison 的 window.open 与 <a href> 使用；不安全时返回 null，不做任何改写。
const LEADING_CONTROL_OR_SPACE = /^[\u0000-\u0020]/;
// 浏览器解析 URL 时会剥离这些字符，先拒绝以防 "java\tscript:" 之类的绕过。
const BROWSER_STRIPPED_CONTROL = /[\u0000\u0009\u000a\u000d]/;

export function safeHttpUrl(value) {
  if (typeof value !== "string" || LEADING_CONTROL_OR_SPACE.test(value) || BROWSER_STRIPPED_CONTROL.test(value)) {
    return null;
  }
  const lower = value.toLowerCase();
  if (lower.startsWith("http://") || lower.startsWith("https://")) {
    return value;
  }
  if (value.startsWith("/") && !value.startsWith("//") && !value.startsWith("/\\")) {
    return value;
  }
  return null;
}

export const SHIPPING_EXAMPLE = [
    "diff --git a/envio.js b/envio.js",
    "--- a/envio.js", "+++ b/envio.js",
    "@@ -1,3 +1,3 @@",
    " function envio(total) {",
    "-  return total >= 50 ? 0 : 4.99;",
    "+  return total > 50 ? 0 : 4.99;",
    " }",
    "diff --git a/envio.test.js b/envio.test.js",
    "--- a/envio.test.js", "+++ b/envio.test.js",
    "@@ -6 +6 @@",
    "-expect(envio(50)).toBe(0);",
    "+expect(envio(50)).toBe(4.99);",
].join("\n");

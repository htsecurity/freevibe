/** §2.10 auth and meta schemas: strict, and zod errors reduced to field paths that never echo values. */
import { describe, expect, it } from "vitest";
import { authExchangeBodySchema, authMintBodySchema, challengeQuerySchema, connectionTokenBodySchema, issuePaths, parseInput } from "../src/web/schemas.js";

const CODE = "c".repeat(43);

describe("auth schemas", () => {
  it("are strict: an unknown field is refused", () => {
    expect(authExchangeBodySchema.safeParse({ code: CODE, extra: 1 }).success).toBe(false);
    expect(connectionTokenBodySchema.safeParse({ purpose: "page", x: 1 }).success).toBe(false);
  });

  it("take only 32-byte base64url codes and challenge nonces", () => {
    expect(authExchangeBodySchema.safeParse({ code: CODE }).success).toBe(true);
    expect(authExchangeBodySchema.safeParse({ code: `${CODE}=` }).success).toBe(false);
    expect(challengeQuerySchema.safeParse({ n: "short" }).success).toBe(false);
    expect(challengeQuerySchema.safeParse({ n: "n".repeat(43) }).success).toBe(true);
  });

  it("a mint folder must be an absolute path without NUL, invisible or bidi characters", () => {
    const nonce = `${"1".repeat(8)}.${"a".repeat(22)}.${"b".repeat(43)}`;
    expect(authMintBodySchema.safeParse({ serverNonce: nonce, folder: "/Users/x/app" }).success).toBe(true);
    for (const folder of ["relative/path", "/a\u0000b", "/a‮b", "/a​b", `/${"x".repeat(4096)}`]) {
      expect(authMintBodySchema.safeParse({ serverNonce: nonce, folder }).success, JSON.stringify(folder)).toBe(false);
    }
  });

  it("the redirect file is a bare open-<random>.html name", () => {
    const nonce = `${"1".repeat(8)}.${"a".repeat(22)}.${"b".repeat(43)}`;
    expect(authMintBodySchema.safeParse({ serverNonce: nonce, redirectFile: `open-${"r".repeat(22)}.html` }).success).toBe(true);
    for (const redirectFile of ["../open-x.html", "open-x.html", `open-${"r".repeat(22)}.html/..`]) {
      expect(authMintBodySchema.safeParse({ serverNonce: nonce, redirectFile }).success).toBe(false);
    }
  });

  it("errors name the field path only, never the value", () => {
    const secret = "sk-or-v1-planted-secret-value-0123456789";
    const parsed = parseInput(connectionTokenBodySchema, { purpose: secret });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.paths).toEqual(["purpose"]);
    expect(JSON.stringify(parsed)).not.toContain(secret);
    const extra = authExchangeBodySchema.safeParse({ code: CODE, [secret]: 1 });
    expect(extra.success).toBe(false);
    if (!extra.success) expect(JSON.stringify(issuePaths(extra.error))).not.toContain(secret);
  });
});

import { describe, expect, it } from "vitest";
import { createGrantStore, grantKey } from "../src/agent/permissions/grants.js";

describe("grant key (§5.2): the exact command after trimming and collapsing spaces", () => {
  it("trims and collapses runs of plain spaces", () => {
    expect(grantKey("  npm   test  ")).toBe("npm test");
  });

  it.each(["npm\ntest", "npm\ttest", "npm test\r", "npm test", "npm test‮", "npm te​st", "", "   "])(
    "%j has no grant key (A15.4: multi-line or invisible commands are never granted)",
    (command) => {
      expect(grantKey(command)).toBeUndefined();
    },
  );

  it("a no-break space is not collapsed into a plain space", () => {
    expect(grantKey("npm test")).not.toBe("npm test");
  });
});

describe("grant store", () => {
  it("matches the exact command only", () => {
    const grants = createGrantStore();
    expect(grants.add("npm test")).toBe(true);
    expect(grants.has("npm test")).toBe(true);
    expect(grants.has(" npm  test ")).toBe(true);
    expect(grants.has("npm test -- --watch")).toBe(false);
    expect(grants.has("npm run test")).toBe(false);
  });

  it("is never laundered through a newline, tab or invisible character", () => {
    const grants = createGrantStore();
    grants.add("npm test");
    for (const command of ["npm\ntest", "npm\ttest", "npm test\n", "npm test\nrm -rf ~", "npm te​st"]) {
      expect(grants.has(command)).toBe(false);
    }
    expect(grants.add("npm test\nrm -rf ~")).toBe(false);
    expect(grants.list()).toEqual(["npm test"]);
  });

  it("lists, revokes and clears; list() returns a snapshot", () => {
    const grants = createGrantStore();
    grants.add("npm test");
    grants.add("make");
    grants.add("npm test");
    const before = grants.list();
    expect(before).toEqual(["npm test", "make"]);
    expect(grants.revoke("make")).toBe(true);
    expect(grants.revoke("make")).toBe(false);
    expect(before).toEqual(["npm test", "make"]);
    expect(grants.list()).toEqual(["npm test"]);
    grants.clear();
    expect(grants.list()).toEqual([]);
    expect(grants.has("npm test")).toBe(false);
  });
});

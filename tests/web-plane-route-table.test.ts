/**
 * The joined route table (web spec §13): S5–S9 each brought routes, and the plane answers with the first
 * spec that matches. Two specs for one method and path leave the second one dead (S6's and S7's
 * `GET /projects/:pid/loops` both shipped), so each method and path is in the table once.
 */
import { describe, expect, it } from "vitest";
import { ROUTES } from "../src/web/plane.js";

describe("app plane route table (§13 join)", () => {
  it("names each method and path once", () => {
    const keys = ROUTES.map((route) => `${route.method} ${String(route.path)}`);
    const repeated = keys.filter((key, index) => keys.indexOf(key) !== index);
    expect(repeated).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import { classifyCommand } from "../src/agent/permissions/classify.js";

/**
 * S3-R1-03: the protected-path scan checks each distinct piece once and skips the docker-config folding
 * for ASCII text without `.docker`. Every spelling that folds to a protected name must still ask.
 */
const bash = { shell: "bash", root: "/fake-project-root" } as const;
const PROTECTED = "toca un archivo protegido; su contenido iría al modelo";
const reasons = (command: string): readonly string[] => classifyCommand(command, bash).reasons.map((reason) => reason.es);

describe("protected-path scan shortcuts keep every spelling", () => {
  it.each([
    "cat .docker/config.json",
    "cat .DOCKER/CONFIG.JSON",
    "cat .Docker\\config.json",
    "cat .docker./config.json",
    // Fullwidth letters fold (NFKC) to `.docker`: not ASCII, so the folding still runs.
    "cat .ｄｏｃｋｅｒ/config.json",
    // A piece repeated before the protected one is checked once, the protected one still counts.
    `echo ${"print ".repeat(50)}; cat .env`,
    `echo ${"x ".repeat(50)} id_rsa ${"x ".repeat(50)}`,
  ])("%j names a protected file", (command) => {
    expect(classifyCommand(command, bash).level).toBe("red");
    expect(reasons(command)).toContain(PROTECTED);
  });

  it.each(["cat docker/config.json", "cat config.json", `awk '${"{print $1}".repeat(200)}' f`])("%j does not", (command) => {
    expect(reasons(command)).not.toContain(PROTECTED);
  });
});

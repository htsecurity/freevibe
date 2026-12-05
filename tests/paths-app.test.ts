import path, { dirname, isAbsolute, join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { freevibeHome, freevibePaths, freevibeWorkRoot, workRootFor } from "../src/lib/paths.js";

/** True when `child` is `parent` itself or somewhere below it. */
function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

describe("app paths", () => {
  const saved = process.env.FREEVIBE_HOME;
  afterEach(() => {
    if (saved === undefined) delete process.env.FREEVIBE_HOME;
    else process.env.FREEVIBE_HOME = saved;
  });

  it("keeps every app file inside FREEVIBE_HOME", () => {
    process.env.FREEVIBE_HOME = join("/tmp", "fv-paths-test");
    const paths = freevibePaths();
    for (const key of ["usageDir", "appState", "sessions", "undo", "inputHistory", "sandboxes"] as const) {
      expect(isInside(paths.home, paths[key])).toBe(true);
    }
    expect(paths.usageDir).toBe(join(paths.home, "usage"));
    expect(paths.appState).toBe(join(paths.home, "app.json"));
    expect(paths.sandboxes).toBe(join(paths.home, "sandboxes"));
  });

  it("puts the sandbox work root next to FREEVIBE_HOME, never inside it (§15.5)", () => {
    process.env.FREEVIBE_HOME = join("/tmp", "fv-paths-test");
    const { home, sandboxes } = freevibePaths();
    const workRoot = freevibeWorkRoot();
    expect(workRoot).toBe(`${home}-work`);
    expect(dirname(workRoot)).toBe(dirname(home));
    expect(isInside(home, workRoot)).toBe(false);
    expect(isInside(workRoot, home)).toBe(false);
    expect(isInside(workRoot, sandboxes)).toBe(false);
  });

  it("follows the default home when FREEVIBE_HOME is unset", () => {
    delete process.env.FREEVIBE_HOME;
    const { home } = freevibePaths();
    expect(freevibeWorkRoot()).toBe(`${home}-work`);
    expect(isInside(home, freevibeWorkRoot())).toBe(false);
  });

  it("strips a trailing separator before deriving the sibling (§15.5)", () => {
    process.env.FREEVIBE_HOME = "/tmp/fv/";
    expect(freevibeHome()).toBe(path.resolve("/tmp/fv"));
    expect(freevibeWorkRoot()).toBe(path.resolve("/tmp/fv-work"));
    expect(isInside(freevibeHome(), freevibeWorkRoot())).toBe(false);
    expect(workRootFor("/tmp/fv/", path.posix)).toBe("/tmp/fv-work");
  });

  it("handles Windows spellings, trailing backslash included", () => {
    expect(workRootFor("C:\\Users\\ana\\.freevibe\\", path.win32)).toBe("C:\\Users\\ana\\.freevibe-work");
    expect(workRootFor("C:\\Users\\ana\\.freevibe", path.win32)).toBe("C:\\Users\\ana\\.freevibe-work");
    const home = "C:\\Users\\ana\\.freevibe\\";
    expect(path.win32.relative(home, workRootFor(home, path.win32)).startsWith("..")).toBe(true);
  });

  it("resolves a relative FREEVIBE_HOME once, against the working directory", () => {
    process.env.FREEVIBE_HOME = join("rel", "fv-home");
    expect(isAbsolute(freevibeHome())).toBe(true);
    expect(freevibeHome()).toBe(path.resolve("rel", "fv-home"));
    expect(freevibeWorkRoot()).toBe(path.resolve("rel", "fv-home-work"));
  });

  it("refuses a filesystem root as home, which has no sibling", () => {
    process.env.FREEVIBE_HOME = "/";
    expect(() => freevibeWorkRoot()).toThrow(/filesystem root/);
    expect(() => workRootFor("C:\\", path.win32)).toThrow(/filesystem root/);
    expect(() => workRootFor("\\\\server\\share\\", path.win32)).toThrow(/filesystem root/);
  });
});

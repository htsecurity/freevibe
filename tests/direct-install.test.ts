import { describe, expect, it } from "vitest";
import { clientFolders, windowsClientEnv } from "../src/direct/installed.js";

const home = "C:\\Users\\Ana López";
const local = home + "\\AppData\\Local";
const roaming = home + "\\AppData\\Roaming";
const windows = { platform: "win32", arch: "x64", home, local, roaming } as const;

describe("Desktop subscription clients", () => {
  it("uses only fixed native executable locations on Windows, including the npm package with spaces", () => {
    const paths = clientFolders("codex", windows);
    expect(paths[0]).toBe(home + "\\.local\\bin");
    expect(paths).toContain(roaming + "\\npm\\node_modules\\@openai\\codex\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\bin");
    expect(paths).toContain(roaming + "\\npm\\node_modules\\@openai\\codex-win32-x64\\vendor\\x86_64-pc-windows-msvc\\codex");
    expect(clientFolders("codex", { ...windows, arch: "arm64" }).join(";")).toContain("codex-win32-arm64\\vendor\\aarch64-pc-windows-msvc\\bin");
    expect(clientFolders("claude", windows)).toEqual([home + "\\.local\\bin",local+"\\Freevibe\\Clients\\claude\\current\\bin"]);
    expect(paths.at(-1)).toBe(local+"\\Freevibe\\Clients\\codex\\current\\bin");
    expect(clientFolders("grok", windows)).toContain(home + "\\.grok\\bin");
    expect(clientFolders("agy", windows)[0]).toBe(local + "\\agy\\bin");
    for (const invalid of ["..", ".\\fake", "C:temp", "\\\\untrusted\\app", "C:\\ok;D:\\other"]) {
      expect(clientFolders("codex", { ...windows, roaming: invalid })).toEqual([home + "\\.local\\bin",local+"\\Freevibe\\Clients\\codex\\current\\bin"]);
      expect(clientFolders("codex", { ...windows,local:invalid,roaming:invalid })).toEqual([home + "\\.local\\bin"]);
      expect(clientFolders("agy", { ...windows, local: invalid })).toEqual([home + "\\.local\\bin"]);
    }
  });

  it("does not forward a shell, private variables, or PATH to the client", () => {
    const temp = local + "\\Temp";
    const env = windowsClientEnv({ PATH:"D:\\repo", XAI_API_KEY:"fake-key", APPDATA:roaming, LOCALAPPDATA:local },
      "C:\\Apps\\Freevibe\\runtime\\node.exe", home + "\\.local\\bin\\codex.exe", temp);
    expect(env.PATH?.split(";")).toEqual(["C:\\Apps\\Freevibe\\runtime", home + "\\.local\\bin", "C:\\Windows\\System32", "C:\\Windows"]);
    expect(env).toMatchObject({ TEMP:temp, TMP:temp, APPDATA:roaming, LOCALAPPDATA:local });
    expect(JSON.stringify(env)).not.toMatch(/fake-key|D:|\/bin/u);
  });

  it("keeps the previous macOS clients in their managed per-user location", () => {
    for (const tool of ["agy", "grok"] as const) {
      expect(clientFolders(tool, {platform:"darwin",arch:"arm64",home:"/Users/Test"})[0])
        .toBe("/Users/Test/Library/Application Support/Freevibe/Clients/bin");
    }
  });
});

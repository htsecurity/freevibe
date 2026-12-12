import { strict as assert } from "node:assert";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { clearTimeout, setTimeout } from "node:timers";

// Standalone real PTY smoke check: node tests/e2e/pty-entry.mjs [compiled CLI path].
// Requires Python 3 on macOS and Linux.
if (process.platform !== "darwin" && process.platform !== "linux") {
  console.log("PTY smoke check requires macOS or Linux.");
  process.exit(0);
}
const cli = path.resolve(process.argv[2] ?? "dist/cli.js");
const plain = process.argv[3] === "--plain";
const base = await realpath(await mkdtemp(path.join(tmpdir(), "freevibe-pty-")));
const root = path.join(base, "project");
await mkdir(root);
const home = path.join(base, "freevibe");
// The CLI lists the local models at session open: with Ollama disabled nothing reaches the owner's 127.0.0.1:11434
// (as the README kit's scratch config does). loadConfig adds the token to a config.json that has none.
await mkdir(home, { recursive: true, mode: 0o700 });
await writeFile(path.join(home, "config.json"), `${JSON.stringify({ disabledProviders: ["ollama"] }, null, 2)}\n`, { mode: 0o600 });
const env = { ...process.env, FREEVIBE_HOME: home, FREEVIBE_LANG: "en", TERM: "xterm-256color", NO_COLOR: "1" };
delete env.CI;
delete env.FREEVIBE_TUI;
// A parent PTY is required by BSD `script`, so bridge the test runner's pipes
// to the actual PTY directly using Python's standard-library POSIX primitives.
const bridge = `
import fcntl, os, pty, select, struct, sys, termios
pid, master = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], sys.argv[1:])
fcntl.ioctl(master, termios.TIOCSWINSZ, struct.pack('HHHH',24,100,0,0))
inputs = [master, 0]
while True:
    ready, _, _ = select.select(inputs, [], [])
    if master in ready:
        try: data = os.read(master, 8192)
        except OSError: break  # Linux sends EIO when the slave closes.
        if not data: break
        os.write(1, data)
    if 0 in ready:
        data = os.read(0, 8192)
        if data: os.write(master, data)
        else: inputs.remove(0)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

try {
  const refused = spawnSync(process.execPath, [cli, "-p", "Print hello"], { cwd: root, env, encoding: "utf8", timeout: 5000 });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /This folder is not trusted yet/);
  const child = spawn("python3", ["-c", bridge, process.execPath, cli, ...(plain ? ["--plain"] : [])], { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] });
  let visible = "";
  let step = 0;
  let errors = "";
  // Keys typed while no prompt is open are dropped on purpose (they could otherwise answer a later card), so
  // each step waits for its marker AND, after it, the open input prompt (rich: the composer; plain: the prompt line).
  const PROMPT_OPEN = "sk for a task, @file";
  let from = 0;
  const readyAfter = (marker) => {
    const at = visible.indexOf(marker, from);
    return at >= 0 && visible.indexOf(PROMPT_OPEN, at) >= 0;
  };
  child.stderr.on("data", (chunk) => { errors += String(chunk); });
  const transcript = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error(`PTY stalled at step ${step}: ${visible.slice(-600)}`)); }, 15_000);
    child.stdout.on("data", (chunk) => {
      visible += String(chunk);
      if (step === 0 && visible.includes("Yes, trust this folder and start")) {
        step += 1;
        child.stdin.write(plain ? "1\r" : "1");
      } else if (step === 1 && readyAfter("Enter to send · /help shows the commands")) {
        step += 1;
        from = visible.length;
        child.stdin.write("/help\r");
      } else if (step === 2 && readyAfter("without asking in each mode: /help all")) {
        step += 1;
        from = visible.length;
        child.stdin.write("/quit\r");
      }
    });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => { clearTimeout(timer); resolve({ code, visible }); });
  });
  assert.equal(transcript.code, 0, `PTY exited at step ${step}: ${errors}
${transcript.visible.slice(-2400)}`);
  assert.equal(step, 3);
  assert.ok(transcript.visible.includes("\x1b[?2004l"));
  assert.ok(transcript.visible.includes("\x1b[?25h"));
  const app = JSON.parse(await readFile(path.join(home, "app.json"), "utf8"));
  assert.equal(app.trustedFolders[root], true);
  assert.equal(app.privacyAck, true);
  console.log("PTY first run, trust, /help, /quit and terminal restoration passed.");
} finally {
  await rm(base, { recursive: true, force: true });
}

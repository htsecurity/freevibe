/**
 * Servers and debuggers listening on every network interface (review 2026-12-07 M4): `php -S
 * 0.0.0.0:8000`, `esbuild --serve`, `node --inspect=0.0.0.0`, `vite --host`, `next -H 0.0.0.0`. They
 * expose the project folder (or a remote debugger) to the local network, so they count as network,
 * like `python3 -m http.server`. A loopback host (localhost, 127.x, ::1) stays local.
 */

const LOOPBACK = /^(localhost|127(\.\d+){3}|::1|\[::1\])$/iu;

/** The host of `host`, `host:port`, `[v6]:port` or a bare v6 address; undefined for a bare port. */
function hostOf(value: string): string | undefined {
  if (/^\d+$/u.test(value)) return undefined;
  if (value.startsWith("[")) return value.slice(0, value.indexOf("]") + 1);
  const colons = value.split(":").length - 1;
  return colons === 1 ? value.slice(0, value.indexOf(":")) : value;
}

const isLoopback = (value: string): boolean => {
  const host = hostOf(value);
  return host !== undefined && LOOPBACK.test(host);
};
/** A bind value that reaches beyond this computer; a bare port means the tool's default (`portOnlyExposes`). */
const exposes = (value: string, portOnlyExposes: boolean): boolean => (hostOf(value) === undefined ? portOnlyExposes : !isLoopback(value));

/** Every value given to one of `names` (`--x=v`, `--x v`, `-Xv`, `-X v`); "" for one given without a value. */
function optionValues(args: readonly string[], names: readonly string[]): readonly string[] {
  return args.flatMap((arg, i) => {
    const eq = arg.indexOf("=");
    const name = eq < 0 ? arg : arg.slice(0, eq);
    if (names.includes(name)) {
      if (eq >= 0) return [arg.slice(eq + 1)];
      const next = args[i + 1];
      return [next === undefined || next.startsWith("-") ? "" : next];
    }
    const glued = names.find((short) => /^-[A-Za-z]$/u.test(short) && arg.startsWith(short) && arg.length > 2);
    return glued === undefined ? [] : [arg.slice(2)];
  });
}

/** `--host` with no value binds every interface (vite, astro); `--host <x>` only x. */
const hostFlags = (args: readonly string[]): boolean =>
  optionValues(args, ["--host", "--hostname", "-H"]).some((value) => value === "" || exposes(value, false));

const INSPECT = ["--inspect", "--inspect-brk", "--inspect-wait", "--inspect-port", "--debug-port"];
const INSPECT_SEPARATE = ["--inspect-port", "--debug-port"];

/** node's inspector bound to another host (`--inspect=0.0.0.0:9229`, `--inspect-port 0.0.0.0`); a bare port stays local. */
function inspectorExposed(args: readonly string[]): boolean {
  return args.some((arg, i) => {
    const eq = arg.indexOf("=");
    const flag = eq < 0 ? arg : arg.slice(0, eq);
    if (!INSPECT.includes(flag)) return false;
    const value = eq >= 0 ? arg.slice(eq + 1) : INSPECT_SEPARATE.includes(flag) ? args[i + 1] ?? "" : "";
    return value !== "" && exposes(value, false);
  });
}

/** esbuild serves on every interface unless `--serve=<loopback>:<port>` says otherwise. */
function esbuildServes(args: readonly string[]): boolean {
  const serving = args.some((arg) => arg.startsWith("--serve"));
  const serve = args.flatMap((arg) => (arg.startsWith("--serve=") ? [arg.slice("--serve=".length)] : []));
  return serving && !serve.some(isLoopback);
}

const DEV_SERVERS = new Set(["vite", "next", "astro", "webpack", "npm", "pnpm", "yarn", "bun"]);

/** Whether the command (`name` is "node" for any node-family interpreter) starts a server or debugger reachable from other computers. */
export function exposesServer(name: string, args: readonly string[]): boolean {
  if (name === "php") return optionValues(args, ["-S"]).some((value) => value === "" || exposes(value, true));
  if (name === "esbuild") return esbuildServes(args);
  if (name === "node") return inspectorExposed(args);
  return DEV_SERVERS.has(name) && hostFlags(args);
}

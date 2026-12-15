/**
 * Which answers a permission prompt may offer (web spec §1.2, SC-14). Moved from
 * app/views/permission-prompt.ts so the core can re-check an answer before acting on it: the loop's
 * onAllowSession (session-answer.ts) and, later, the web prompt broker. Pure; no TUI imports.
 *
 * The rules fail closed: a red classification, the classifier's own invisible flag, or any invisible
 * character (newlines and tabs included) in the command, folder or why, or in a diff line other than
 * indentation, makes the request dangerous and removes every session option.
 */
import { hasInvisible } from "../../lib/sanitize.js";
import type { DiffLine, PermissionRequest } from "../types.js";

/** What the user chose; "deny-tell" opens the note input, "show-diff" only shows the whole change. */
export type PermissionChoice = "allow" | "allow-session" | "deny" | "deny-tell" | "show-diff";

type CommandRequest = Extract<PermissionRequest, { kind: "command" }>;

/** A diff line hides something when it holds an invisible character other than a tab (code indentation). */
function lineHides(line: DiffLine): boolean {
  return hasInvisible(line.text.replaceAll("\t", ""));
}

function commandIsDangerous(request: CommandRequest): boolean {
  return (
    request.classification.level === "red" ||
    request.classification.invisible ||
    hasInvisible(request.command) ||
    hasInvisible(request.cwd) ||
    (request.why !== undefined && hasInvisible(request.why))
  );
}

type WebRequest = Extract<PermissionRequest, { kind: "web" }>;

function webIsDangerous(request: WebRequest): boolean {
  return hasInvisible(request.url) || hasInvisible(request.host) || (request.redirectFrom !== undefined && hasInvisible(request.redirectFrom));
}

/** Red box and no session option (§7.4). */
export function isDangerous(request: PermissionRequest): boolean {
  if (request.kind === "mcp") return hasInvisible(request.server + request.endpoint + request.tool + request.arguments);
  if (request.kind === "command") return commandIsDangerous(request);
  if (request.kind === "web") return webIsDangerous(request);
  return hasInvisible(request.diff.path) || request.diff.lines.some(lineHides);
}

/**
 * F8: a host with any punycode label (`xn--…`, what `new URL()` makes of a non-ASCII name) may imitate
 * another site, so its card warns and offers no session option.
 */
export const isIdnHost = (host: string): boolean => host.split(".").some((label) => label.toLowerCase().startsWith("xn--"));

/** Option 2 ("no volver a preguntar") is offered only when every rule allows it (§5.2). */
export function offersSessionGrant(request: PermissionRequest): boolean {
  if (request.kind === "mcp" || isDangerous(request)) return false;
  if (request.kind === "web") return !isIdnHost(request.host);
  if (request.kind === "file") return true;
  const { classification } = request;
  return classification.grantable && !classification.compound && (classification.level === "other" || classification.level === "auto");
}

/** The dirty card (Auto on the host, after the AI wrote something): No first, then once, then the session. */
export const isAfterChanges = (request: CommandRequest): boolean => request.afterChanges === true && !isDangerous(request);

/**
 * The session option the card really offers: on a file, option 2; on the dirty card, option 3 ("I
 * understand the risk"), which needs no grantable command but is never offered while another agent works
 * on a related root (F4); on any other command, option 2.
 */
export function sessionOptionOffered(request: PermissionRequest): boolean {
  if (request.kind === "command" && isAfterChanges(request)) return request.otherAgent !== true;
  return offersSessionGrant(request);
}

/** The option values the card offers, in order (the TUI view renders exactly these). */
export function offeredPermissionValues(request: PermissionRequest): readonly PermissionChoice[] {
  if (request.kind === "mcp") return ["deny", "allow"];
  const session = sessionOptionOffered(request);
  if (request.kind === "command") {
    if (isAfterChanges(request)) return session ? ["deny", "allow", "allow-session"] : ["deny", "allow"];
    if (isDangerous(request)) return ["deny", "allow", "deny-tell"];
  }
  // web_fetch: No first and on Esc; the session option approves the host only.
  if (request.kind === "web") return session ? ["deny", "allow", "allow-session"] : ["deny", "allow"];
  return session ? ["allow", "allow-session", "deny-tell"] : ["allow", "deny-tell"];
}

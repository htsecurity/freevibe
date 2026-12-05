import { aiderTarget } from "./targets/aider.js";
import { clineTarget } from "./targets/cline.js";
import { codexTarget } from "./targets/codex.js";
import { continueTarget } from "./targets/continue.js";
import { copilotCliTarget } from "./targets/copilot-cli.js";
import { crushTarget } from "./targets/crush.js";
import { gooseTarget } from "./targets/goose.js";
import { hermesTarget } from "./targets/hermes.js";
import { kiloTarget } from "./targets/kilo.js";
import { mistralVibeTarget } from "./targets/mistral-vibe.js";
import { opencodeTarget } from "./targets/opencode.js";
import { piTarget } from "./targets/pi.js";
import { qwenCodeTarget } from "./targets/qwen-code.js";
import { UNSUPPORTED_TARGETS } from "./targets/unsupported.js";
import { vscodeCopilotTarget } from "./targets/vscode-copilot.js";
import { zedTarget } from "./targets/zed.js";
import type { Target } from "./types.js";

/** Every `freevibe configure <id>` target, in display order. Ids are referenced by the catalog. */
export const TARGETS: readonly Target[] = [
  opencodeTarget,
  kiloTarget,
  copilotCliTarget,
  piTarget,
  qwenCodeTarget,
  crushTarget,
  aiderTarget,
  gooseTarget,
  zedTarget,
  hermesTarget,
  continueTarget,
  mistralVibeTarget,
  codexTarget,
  vscodeCopilotTarget,
  clineTarget,
  ...UNSUPPORTED_TARGETS,
];

export function findTarget(id: string): Target | undefined {
  const wanted = id.toLowerCase();
  return TARGETS.find((target) => target.id === wanted);
}

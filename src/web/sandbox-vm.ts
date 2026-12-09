/**
 * freevibe's sandbox VM as the app plane sees it (web spec §2.5 availability and `POST /sandbox/vm/stop`,
 * §7.2 Avanzado, P66): its state, the other processes using it (`listVmUsers`) and stopping it. A port, so
 * tests and the e2e rig never reach the real Colima on the machine that runs them.
 */
import { sandboxVmStatus, stopPersistentSandboxVm } from "../agent/sandbox/manager.js";
import { sandboxVmUsers } from "../agent/sandbox/session.js";

export interface SandboxVmPort {
  readonly status: () => Promise<{ readonly status: string }>;
  readonly users: () => Promise<readonly { readonly pid: number }[]>;
  /** Stops the VM; false when it could not. */
  readonly stop: () => Promise<boolean>;
}

export const REAL_SANDBOX_VM: SandboxVmPort = { status: sandboxVmStatus, users: sandboxVmUsers, stop: stopPersistentSandboxVm };

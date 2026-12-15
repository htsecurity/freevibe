import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { claimStarPrompt } from "../../app/star-prompt.js";
import { requireValid, sendOk } from "../pipeline.js";
/** Claim the shared desktop flag only after an interactive success. No event payload, no visitor IDs. */
export const STAR_ROUTES = [
    { method: "POST", path: "/app/api/star-prompt", access: "session", bodyLimit: 64, handle: async (c) => {
            requireValid(z.strictObject({}), c.body);
            const home = process.send && process.env.FREEVIBE_DESKTOP_PROFILE === "1" ? join(homedir(), ".freevibe") : undefined;
            sendOk(c.res, { show: !c.res.destroyed && await claimStarPrompt({ home }) });
        } },
];

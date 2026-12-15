import { saveClaude } from "./claude-limits.js";
import { claudeBalances } from "./limits.js";
/** Claude Code statusLine command. Never echo input, identity, paths, prompt, context or transcript. */
async function statusLine() {
    let buffer = "";
    if (process.stdin.isTTY)
        return;
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) {
        if (typeof chunk !== "string" || buffer.length + chunk.length > 131_072)
            return;
        buffer += chunk;
    }
    const limits = claudeBalances(JSON.parse(buffer));
    if (!limits) {
        process.stdout.write("Freevibe · —\n");
        return;
    }
    await saveClaude(limits);
    const parts = ["Freevibe"];
    for (const band of ["session", "week"]) {
        const reading = limits[band];
        if (!reading || (reading.reset && reading.reset <= Date.now()))
            continue;
        parts.push((band === "week" ? "7d" : "5h") + " ↓ " + (Math.round((100 - reading.used) * 100) / 100) + "%");
    }
    process.stdout.write(parts.join(" · ") + "\n");
}
void statusLine().catch(() => { process.exitCode = 1; });

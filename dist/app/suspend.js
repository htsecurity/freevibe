import { ui } from "../lib/safe-text.js";
export async function suspendCommand(screen, command, args = []) {
    await screen.suspend();
    let cancelled = false;
    try {
        return await command.run({ args, flags: {} });
    }
    catch (error) {
        if (!(error instanceof Error) || (error.name !== "AbortError" && error.message !== "cancelled"))
            throw error;
        cancelled = true;
        return 130;
    }
    finally {
        screen.resume();
        if (cancelled)
            screen.commit([ui({ en: "Cancelled", es: "Cancelado" })]);
    }
}

/**
 * Runs `write` with a hook it calls before each project write: the first call notes the tracker and
 * waits for the bump. When `write` throws, the tracker is noted (again). When it returns without having
 * called the hook but `wrote(result)` says files changed (a caller's own writer), it is noted then.
 */
export async function notingWrites(changes, write, wrote) {
    let noted = false;
    const beforeWrite = async () => {
        if (noted)
            return;
        noted = true;
        changes.note();
        await changes.settled();
    };
    let result;
    try {
        result = await write(beforeWrite);
    }
    catch (error) {
        changes.note();
        throw error;
    }
    if (!noted && wrote(result))
        changes.note();
    return result;
}
/** /deshacer: notes before the journal restores anything, and again if the restore throws. */
export async function undoNoted(input) {
    const { journal } = input;
    return notingWrites(input.changes, async (beforeWrite) => {
        await beforeWrite();
        return journal.undo(input.planId, { overwriteChanged: input.overwriteChanged });
    }, () => false);
}

import { joinSafe, ui, uiFormat } from "../../lib/safe-text.js";
import { activityText, checkText, filesSummary, laneMarker, statusText, stopReasonText, stopwatch, usd } from "./arena-format.js";
import { compact, dotted, label, MAX_MODEL, SPACE } from "./format.js";
function activityKey(activity) {
    switch (activity.kind) {
        case "writing":
        case "reading": return `${activity.kind}:${activity.path}`;
        case "running": return `${activity.kind}:${activity.command}`;
        case "tool": return `${activity.kind}:${activity.name}`;
        case "stopped": return `${activity.kind}:${activity.reason}`;
        default: return activity.kind;
    }
}
/** What makes a lane-update worth a line. */
export function laneKey(lane) {
    return `${lane.status}|${lane.requests}|${activityKey(lane.activity)}`;
}
function stamp(ms, theme) {
    return theme.style.textMuted(joinSafe([ui({ en: "[", es: "[" }), stopwatch(ms), ui({ en: "]", es: "]" })]));
}
function laneHead(lane, theme) {
    return joinSafe([laneMarker(lane.lane, theme), SPACE(), theme.style.bold(label(lane.model, MAX_MODEL))]);
}
function tokens(lane) {
    return uiFormat({ en: "{i} in / {o} out", es: "{i} ent. / {o} sal." }, { i: compact(lane.promptTokens), o: compact(lane.completionTokens) });
}
function requests(count) {
    return count === 1 ? ui({ en: "1 req", es: "1 pet." }) : uiFormat({ en: "{n} req", es: "{n} pet." }, { n: count });
}
export function createPlainPrinter(startedAt, theme) {
    let seen = new Map();
    const at = (now) => stamp(now - startedAt, theme);
    return {
        lines(event, now) {
            switch (event.type) {
                case "lane-update": {
                    const key = laneKey(event.lane);
                    if (seen.get(event.lane.lane) === key)
                        return [];
                    seen = new Map([...seen, [event.lane.lane, key]]);
                    const lane = event.lane;
                    return [joinSafe([at(now), SPACE(), laneHead(lane, theme), ui({ en: " · ", es: " · " }), dotted([statusText(lane.status, theme, 0), usd(lane.costUsd), requests(lane.requests), tokens(lane), activityText(lane.activity, theme)])])];
                }
                case "lane-done": {
                    const { result } = event;
                    return [joinSafe([at(now), SPACE(), laneHead(result, theme), ui({ en: " · ", es: " · " }), dotted([
                                statusText(result.status, theme, 0),
                                result.status === "finished" ? undefined : stopReasonText(result.stopReason),
                                usd(result.costUsd), requests(result.requests), tokens(result), stopwatch(result.ms), filesSummary(result, theme), checkText(result, theme),
                            ])])];
                }
                case "arena-stop":
                    return [joinSafe([at(now), SPACE(), theme.style.warning(event.reason === "cap"
                                ? uiFormat({ en: "! the arena cap was reached ({c} spent): stopping every lane", es: "! se alcanzó el tope de la arena ({c} gastados): parando todos los carriles" }, { c: usd(event.totalCostUsd) })
                                : ui({ en: "! stopped by you: every lane ends its current request", es: "! parado por ti: cada carril termina su petición actual" }))])];
                case "arena-done":
                    return [joinSafe([at(now), SPACE(), theme.style.success(joinSafe([theme.glyph.ok, SPACE(), uiFormat({ en: "arena done: {c} in total", es: "arena terminada: {c} en total" }, { c: usd(event.result.totalCostUsd) })]))])];
                default:
                    return [];
            }
        },
    };
}

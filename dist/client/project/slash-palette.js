/**
 * The composer's slash palette (web spec §5.2, D8): typing `/word` lists the commands from `/meta`, ranked
 * as the TUI's completeSlash ranks them (commands.ts). ↑/↓ move, Tab or Enter completes the highlighted
 * name (Enter on a complete name sends it, so `/modo plan` typed and sent equals the menu), Esc closes the
 * list without stopping anything. A command the browser cannot run says "solo en la terminal". A bare "/"
 * lists the basic commands and ends with a hint row (not an option) that says how to find the rest.
 */
import { byId, el } from "../dom.js";
import { lang, localized, t } from "../i18n.js";
import { loadCommands, paletteMatches, PALETTE_MAX_ROWS } from "./commands.js";
const WORD = /^\/[^\s/]*$/u;
export function initSlashPalette(box, changed) {
    const list = byId("proj-slash", HTMLElement);
    let commands = [];
    let matches = [];
    let active = 0;
    let bare = false;
    function close() {
        if (list.hidden)
            return;
        list.hidden = true;
        matches = [];
        if (box.getAttribute("aria-activedescendant")?.startsWith("proj-slash-"))
            box.removeAttribute("aria-activedescendant");
        box.setAttribute("aria-controls", "proj-files");
    }
    /** The closing line of a bare "/": a disabled option outside `matches`, so ↑/↓ never land on it. */
    function hintRow() {
        const row = el("li", { className: "slash-hint", id: "proj-slash-hint", role: "option", "aria-disabled": "true", "aria-selected": "false", text: t("paletteHint") });
        row.addEventListener("mousedown", (event) => event.preventDefault());
        return row;
    }
    function draw() {
        const rows = matches.map((match, index) => {
            const terminalOnly = match.command.web === "terminal-only";
            const row = el("li", { className: "slash-item", id: `proj-slash-${index}`, role: "option", "aria-selected": String(index === active), dataset: { web: match.command.web } }, [
                el("code", { className: "slash-name", text: match.name }),
                el("span", { className: "slash-detail", text: [localized(match.command.summary), terminalOnly ? t("commandsTerminal") : ""].filter(Boolean).join(" · ") }),
            ]);
            row.addEventListener("mousedown", (event) => {
                event.preventDefault();
                pick(index);
            });
            return row;
        });
        list.replaceChildren(...rows, ...(bare ? [hintRow()] : []));
        box.setAttribute("aria-controls", "proj-slash");
        box.setAttribute("aria-activedescendant", `proj-slash-${active}`);
        rows[active]?.scrollIntoView({ block: "nearest" });
    }
    function update() {
        const text = box.value;
        if (!WORD.test(text) || box.selectionStart !== text.length)
            return close();
        matches = paletteMatches(commands, text, lang()).slice(0, PALETTE_MAX_ROWS);
        bare = text === "/";
        if (matches.length === 0)
            return close();
        active = Math.min(active, matches.length - 1);
        list.hidden = false;
        draw();
    }
    function pick(index) {
        const match = matches[index];
        if (match === undefined)
            return;
        box.value = `${match.name} `;
        box.setSelectionRange(box.value.length, box.value.length);
        close();
        changed();
        box.focus();
    }
    box.addEventListener("input", () => {
        active = 0;
        if (commands.length === 0 && WORD.test(box.value)) {
            void loadCommands().then((loaded) => {
                commands = loaded;
                update();
            });
            return;
        }
        update();
    });
    box.addEventListener("blur", () => close());
    // Capture: the palette reads ↑/↓, Tab, Enter and Esc before the composer's own Enter-to-send.
    box.addEventListener("keydown", (event) => {
        if (list.hidden || event.isComposing)
            return;
        const move = (to) => {
            active = (to + matches.length) % matches.length;
            draw();
        };
        const exact = matches[active]?.name.toLowerCase() === box.value.trim().toLowerCase();
        if (event.key === "ArrowDown")
            move(active + 1);
        else if (event.key === "ArrowUp")
            move(active - 1);
        else if (event.key === "Escape")
            close();
        else if (event.key === "Tab" && !event.shiftKey)
            pick(active);
        else if (event.key === "Enter" && !event.shiftKey && !exact)
            pick(active);
        else {
            if (event.key === "Enter")
                close();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
    }, true);
    return { isOpen: () => !list.hidden, close };
}

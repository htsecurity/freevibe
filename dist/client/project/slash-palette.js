/**
 * The composer's slash palette (web spec §5.2, D8): typing `/word` lists the commands from `/meta`, ranked
 * as the TUI's completeSlash ranks them (commands.ts). ↑/↓ move, Tab or Enter completes the highlighted
 * name (Enter on a complete name sends it, so `/modo plan` typed and sent equals the menu), Esc closes the
 * list without stopping anything. A command the browser cannot run says "solo en la terminal".
 */
import { byId, el } from "../dom.js";
import { lang, localized, t } from "../i18n.js";
import { loadCommands, paletteMatches } from "./commands.js";
const MAX_ROWS = 8;
const WORD = /^\/[^\s/]*$/u;
export function initSlashPalette(box, changed) {
    const list = byId("proj-slash", HTMLElement);
    let commands = [];
    let matches = [];
    let active = 0;
    function close() {
        if (list.hidden)
            return;
        list.hidden = true;
        matches = [];
        box.setAttribute("aria-expanded", "false");
        box.removeAttribute("aria-activedescendant");
        box.setAttribute("aria-controls", "proj-files");
    }
    function draw() {
        list.replaceChildren(...matches.map((match, index) => {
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
        }));
        box.setAttribute("aria-controls", "proj-slash");
        box.setAttribute("aria-expanded", "true");
        box.setAttribute("aria-activedescendant", `proj-slash-${active}`);
    }
    function update() {
        const text = box.value;
        if (!WORD.test(text) || box.selectionStart !== text.length)
            return close();
        matches = paletteMatches(commands, text, lang()).slice(0, MAX_ROWS);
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

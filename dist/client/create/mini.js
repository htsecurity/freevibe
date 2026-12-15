import { bills, turn, readMoney } from "./math.js";
export function mountMini(root, spec) {
    const en = spec.lang === "en";
    const languageText = (es, english) => en ? english : es;
    function make(tag, cls, text) {
        const node = document.createElement(tag);
        node.className = cls;
        if (text !== undefined)
            node.textContent = text;
        return node;
    }
    function button(text, main = false) {
        const b = make("button", main ? "fvm-main" : "fvm-sub", text);
        b.type = "button";
        return b;
    }
    const main = make("section", "fvm");
    main.dataset.skin = spec.skin;
    main.dataset.kind = spec.kind;
    main.setAttribute("aria-label", spec.title);
    const title = make(root.id === "app" ? "h1" : "h2", "fvm-name", spec.title);
    const live = make("p", "fvm-result");
    live.setAttribute("role", "status");
    const theme = spec.kind === "booking" ? languageText("Reservas · 1 hora", "Bookings · 1 hour") : spec.kind === "plans" ? languageText("Planes", "Plans") : spec.kind === "timer" ? languageText("Concentración", "Focus") : languageText("La cuenta", "The bill");
    main.append(make("span", "fvm-strap", theme), title);
    let cleanup = () => { };
    const actions = make("div", "fvm-actions");
    const reduce = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const share = (get) => {
        const caption = languageText("Copiar resultado", "Copy result");
        const b = button(caption);
        const text = make("textarea", "fvm-copy");
        text.hidden = true;
        text.readOnly = true;
        text.setAttribute("aria-label", languageText("Texto para compartir", "Text to share"));
        b.addEventListener("click", async () => {
            const value = get();
            if (!value)
                return;
            try {
                await navigator.clipboard.writeText(value);
                if (value === get())
                    b.textContent = languageText("Copiado", "Copied");
            }
            catch {
                if (value !== get())
                    return;
                text.value = value;
                text.hidden = false;
                text.select();
                b.textContent = languageText("Seleccionado para copiar", "Selected for copying");
            }
        });
        actions.append(b);
        main.append(text);
        return (enabled) => { b.hidden = !enabled; b.textContent = caption; text.hidden = true; };
    };
    if (spec.kind === "plans") {
        const items = spec.items, count = items.length;
        const ring = make("div", "fvm-wheel");
        const cover = make("div", "fvm-rim");
        const rotor = make("div", "fvm-rotor");
        const ns = "http://www.w3.org/2000/svg";
        const face = document.createElementNS(ns, "svg");
        face.setAttribute("viewBox", "0 0 300 300");
        face.setAttribute("aria-hidden", "true");
        const step = 360 / count;
        const point = (angle, r = 146) => {
            const rad = angle * Math.PI / 180;
            return [150 + r * Math.sin(rad), 150 - r * Math.cos(rad)].map(x => x.toFixed(3)).join(" ");
        };
        const legend = make("ol", "fvm-legend");
        items.forEach((value, i) => {
            const center = step * i;
            const shape = document.createElementNS(ns, "path");
            shape.setAttribute("d", "M150 150 L" + point(center - step / 2) + " A146 146 0 0 1 " + point(center + step / 2) + " Z");
            shape.setAttribute("class", "fvm-zone fvm-z" + i);
            face.append(shape);
            const word = document.createElementNS(ns, "text");
            const inverted = center > 180;
            word.setAttribute("transform", "translate(" + point(center, 94) + ") rotate(" + (center - 90 + (inverted ? 180 : 0)) + ")");
            word.setAttribute("class", "fvm-word");
            const letters = Array.from(value);
            word.textContent = letters.length > 9 ? String(i + 1) : value;
            if (letters.length > 5 && letters.length <= 9)
                word.setAttribute("font-size", "15");
            face.append(word);
            const li = make("li", "");
            const num = make("span", "fvm-z" + i, String(i + 1));
            num.setAttribute("aria-hidden", "true");
            li.append(num, document.createTextNode(value));
            legend.append(li);
        });
        rotor.append(face);
        const hub = make("span", "fvm-hub", "✦");
        hub.setAttribute("aria-hidden", "true");
        cover.append(rotor);
        ring.append(cover, hub);
        const spin = button(languageText("Girar la ruleta", "Spin the wheel"), true);
        const again = button(languageText("Empezar otra ronda", "New round"));
        again.hidden = true;
        let angle = 0, last = -1;
        let remaining = items.map((_, i) => i);
        let motion;
        let answer = "";
        live.textContent = languageText("Cada plan sale una vez por ronda.", "Each plan comes up once per round.");
        actions.append(spin);
        main.append(ring, live, actions);
        const showCopy = share(() => answer);
        showCopy(false);
        actions.append(again);
        main.append(legend);
        const choose = () => {
            if (motion || !remaining.length)
                return;
            const candidates = remaining.length === count ? remaining.filter(i => i !== last) : remaining;
            const random = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
            const index = candidates[Math.floor(random / 4294967296 * candidates.length)];
            if (index === undefined)
                return;
            remaining = remaining.filter(i => i !== index);
            const restoreFocus = document.activeElement === spin || document.activeElement === again;
            const to = turn(angle, index, count);
            spin.disabled = true;
            showCopy(false);
            answer = "";
            live.textContent = languageText("Eligiendo…", "Picking…");
            function finish() {
                angle = to % 360;
                rotor.style.transform = "rotate(" + angle + "deg)";
                face.querySelectorAll("text").forEach((word, i) => {
                    const center = step * i;
                    const visible = (center + angle) % 360;
                    const flip = visible > 180 && visible < 359.999;
                    word.setAttribute("transform", "translate(" + point(center, 94) + ") rotate(" + (center - 90 + (flip ? 180 : 0)) + ")");
                });
                motion = undefined;
                last = index ?? -1;
                const result = languageText("Hoy toca ", "Today’s pick · ") + items[last];
                live.textContent = result;
                answer = spec.title + " · " + result;
                spin.disabled = false;
                spin.textContent = languageText("Volver a girar", "Spin again");
                showCopy(true);
                again.hidden = remaining.length > 0;
                spin.hidden = !again.hidden;
                Array.from(legend.children).forEach((el, i) => {
                    el.setAttribute("data-state", i === last ? "win" : remaining.includes(i) ? "left" : "out");
                });
                if (restoreFocus && (document.activeElement === document.body || document.activeElement === spin || document.activeElement === again)) {
                    (remaining.length ? spin : again).focus({ preventScroll: true });
                }
            }
            if (reduce() || typeof rotor.animate !== "function") {
                finish();
                return;
            }
            motion = rotor.animate([{ transform: "rotate(" + angle + "deg)" }, { transform: "rotate(" + to + "deg)" }], { duration: 2550, easing: "cubic-bezier(.15,.55,.09,1)" });
            motion.onfinish = finish;
        };
        spin.addEventListener("click", choose);
        again.addEventListener("click", () => {
            remaining = items.map((_, i) => i);
            spin.hidden = false;
            again.disabled = true;
            choose();
            again.hidden = true;
            again.disabled = false;
        });
        cleanup = () => { if (motion) {
            motion.onfinish = null;
            motion.cancel();
        } };
    }
    else if (spec.kind === "booking") {
        const { slots, busy } = spec;
        const occupied = new Set(busy);
        const mine = new Set();
        const grid = make("div", "fvm-slots");
        grid.setAttribute("role", "group");
        grid.setAttribute("aria-label", languageText("Horas disponibles y ocupadas", "Available and taken times"));
        const action = button(languageText("Elige una hora", "Choose a time"), true);
        actions.append(action);
        const info = make("p", "fvm-book-note");
        // The preview and the standalone app use no storage or network. A user can explicitly
        // save an updated, independent copy with the new slots already marked as taken.
        const downloadable = root.id === "app" && location.protocol === "file:" && typeof document.documentElement.getHTML === "function";
        const code = downloadable ? document.currentScript?.textContent : undefined;
        const css = downloadable ? document.querySelector("style")?.textContent : undefined;
        const policy = downloadable ? document.querySelector("meta[http-equiv='Content-Security-Policy']")?.content : undefined;
        const save = button(languageText("Guardar copia", "Save a copy"));
        if (code && css && policy)
            actions.append(save);
        save.addEventListener("click", () => {
            if (!code || !css || !policy)
                return;
            const snapshot = document.implementation.createHTMLDocument(spec.title);
            const language = spec.lang === "es" ? "es" : "en";
            const element = (tag, attrs) => {
                const node = snapshot.createElement(tag);
                for (const [k, v] of Object.entries(attrs))
                    node.setAttribute(k, v);
                return node;
            };
            snapshot.head.prepend(element("meta", { charset: "utf-8" }), element("meta", { "http-equiv": "Content-Security-Policy", content: policy }));
            const sheet = element("style", {});
            sheet.textContent = css;
            const state = encodeURIComponent(JSON.stringify({ ...spec, busy: [...occupied, ...mine] }));
            snapshot.head.append(element("meta", { name: "viewport", content: "width=device-width,initial-scale=1" }), element("meta", { name: "freevibe-app", content: state }), sheet);
            snapshot.body.className = "fvm-file";
            const foot = element("footer", {});
            foot.textContent = languageText("Creado con Freevibe", "Made with Freevibe");
            const script = element("script", {});
            script.textContent = code;
            snapshot.body.append(element("main", { id: "app" }), foot, script);
            const file = new Blob(['<!doctype html>\n<html lang="', language, '">', snapshot.documentElement.getHTML(), '</html>'], { type: "text/html;charset=utf-8" });
            const address = URL.createObjectURL(file);
            const link = document.createElement("a");
            link.download = languageText("reservas.html", "bookings.html");
            link.href = address;
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(address), 12000);
            live.textContent = languageText("Copia preparada con las horas ocupadas.", "Copy ready with booked times marked as taken.");
        });
        let choice = "";
        const cards = new Map();
        function paint(message) {
            for (const [slot, card] of cards) {
                const taken = occupied.has(slot), reserved = mine.has(slot), picked = choice === slot;
                card.disabled = taken;
                card.setAttribute("aria-pressed", String(picked));
                card.dataset.status = taken ? "busy" : reserved ? "reserved" : "open";
                const status = taken ? languageText("Ocupada", "Taken") : reserved ? languageText("Reservada", "Booked") : languageText("Libre", "Available");
                card.replaceChildren(make("strong", "fvm-slot-hour", slot), make("span", "fvm-slot-state", status));
            }
            action.disabled = !choice;
            action.textContent = !choice ? languageText("Elige una hora", "Choose a time") :
                (mine.has(choice) ? languageText("Cancelar reserva · ", "Cancel booking · ") : languageText("Reservar · ", "Book · ")) + choice;
            action.dataset.cancel = String(mine.has(choice));
            const n = slots.length - occupied.size - mine.size;
            live.textContent = message ?? (n === 0 ? languageText("No hay horas libres", "No times available") :
                n === 1 ? languageText("Queda una hora libre", "One time available") : languageText("Quedan " + n + " horas libres", n + " times available"));
            info.textContent = downloadable ? languageText("Guarda una copia para conservar las reservas. Sin sincronización.", "Save a copy to keep bookings. No syncing.") :
                languageText("Vista previa · Prueba una reserva", "Preview · Try a booking");
        }
        for (const slot of slots) {
            const card = button("");
            card.dataset.slot = slot;
            card.addEventListener("click", () => {
                if (occupied.has(slot))
                    return;
                choice = choice === slot ? "" : slot;
                paint();
            });
            cards.set(slot, card);
            grid.append(card);
        }
        action.addEventListener("click", () => {
            if (!choice || occupied.has(choice))
                return;
            const slot = choice, cancel = mine.has(slot);
            if (cancel)
                mine.delete(slot);
            else
                mine.add(slot);
            choice = "";
            paint(slot + (cancel ? languageText(" · Vuelve a estar libre", " · Available again") : languageText(" · Reserva confirmada", " · Booking confirmed")));
            cards.get(slot)?.focus({ preventScroll: true });
        });
        main.append(grid, live, actions, info);
        paint();
    }
    else if (spec.kind === "split") {
        const format = new Intl.NumberFormat(en ? "en-IE" : "es-ES", { style: "currency", currency: "EUR" });
        const euro = (n) => format.format(n / 100);
        const field = (label, value, mode) => {
            const row = make("label", "fvm-field", label);
            const input = make("input", "");
            input.inputMode = mode;
            input.autocomplete = "off";
            input.maxLength = mode === "numeric" ? 2 : 8;
            input.value = value;
            row.append(input);
            main.append(row);
            return input;
        };
        const sum = field(languageText("Total en euros", "Total in euros"), (spec.cents / 100).toFixed(2).replace(".", en ? "." : ","), "decimal");
        const group = field(languageText("Personas", "People"), String(spec.people), "numeric");
        const large = make("strong", "fvm-amount");
        main.append(large, live, actions);
        let result = "";
        const showCopy = share(() => result);
        const update = () => {
            const total = readMoney(sum.value);
            const n = /^\d{1,2}$/u.test(group.value.trim()) ? Number(group.value) : 0;
            const parts = bills(total ?? 0, n);
            const most = parts[0], least = parts[parts.length - 1];
            showCopy(parts.length > 0);
            if (most === undefined || least === undefined || !total) {
                large.textContent = "—";
                live.textContent = languageText("Usa un importe positivo y de 2 a 50 personas.", "Enter a positive amount and 2–50 people.");
                result = "";
                return;
            }
            const extra = total % n;
            large.textContent = euro(least);
            live.textContent = extra === 0 ? languageText("por persona", "per person") :
                (n - extra) + " × " + euro(least) + " + " + extra + " × " + euro(most);
            result = spec.title + " · " + euro(total) + " · " + (extra ? live.textContent : large.textContent + " " + live.textContent);
        };
        sum.addEventListener("input", update);
        group.addEventListener("input", update);
        update();
    }
    else {
        let timer;
        const total = spec.minutes * 60_000;
        let due = 0, left = total;
        const dial = make("div", "fvm-dial");
        const clock = make("span", "fvm-clock");
        clock.setAttribute("role", "timer");
        dial.append(clock);
        const toggle = button(languageText("Empezar", "Start"), true);
        const reset = button(languageText("Reiniciar", "Reset"));
        const stop = () => { window.clearInterval(timer); timer = undefined; };
        const pad = (n) => String(n).padStart(2, "0");
        const draw = () => {
            const seconds = Math.ceil(left / 1000);
            clock.textContent = pad(Math.floor(seconds / 60)) + ":" + pad(seconds % 60);
            dial.style.setProperty("--fvm-progress", String(left * 360 / total) + "deg");
        };
        const tick = () => {
            left = Math.max(0, Math.min(total, due - Date.now()));
            draw();
            if (!left) {
                stop();
                toggle.textContent = languageText("Otra sesión", "New session");
                live.textContent = languageText("¡Hecho! Toca un descanso.", "Done! Take a break.");
            }
        };
        toggle.addEventListener("click", () => {
            if (timer !== undefined) {
                tick();
                stop();
                if (left) {
                    toggle.textContent = languageText("Continuar", "Resume");
                    live.textContent = languageText("En pausa", "Paused");
                }
            }
            else {
                if (!left)
                    left = total;
                due = Date.now() + left;
                timer = window.setInterval(tick, 250);
                toggle.textContent = languageText("Pausar", "Pause");
                live.textContent = languageText("Sesión en curso", "In progress");
                draw();
            }
        });
        const restore = () => {
            stop();
            left = total;
            live.textContent = languageText("Una cosa a la vez.", "One thing at a time.");
            toggle.textContent = languageText("Empezar", "Start");
            draw();
        };
        reset.addEventListener("click", restore);
        actions.append(toggle, reset);
        main.append(dial, live, actions);
        restore();
        cleanup = stop;
    }
    root.replaceChildren(main);
    return cleanup;
}

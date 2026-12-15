/**
 * Public, reproducible briefs. Keep the order and text stable: people exchange codes,
 * not project prompts. This dependency-free module also ships in the browser client.
 */
type Locale = "en" | "es";
type Pair = readonly [es: string, en: string];
const ideas: readonly (readonly [title: Pair, request: Pair])[] = [
  [["Envío gratis", "Free shipping"], ["Crea una cesta con envío gratuito desde 50 € y un coste de 4,99 € por debajo. Incluye botones para probar 49,99 €, 50 € y 50,01 €. Explica el total.", "Build a cart with free shipping at €50 and above, otherwise €4.99. Add presets for €49.99, €50 and €50.01. Explain the total."]],
  [["Reserva de citas", "Appointment booking"], ["Diseña un calendario de reservas que impida reservar la misma hora dos veces. Permite cancelar citas.", "Build a calendar that prevents double booking. Let users cancel a slot."]],
  [["Lector de cambios", "Change viewer"], ["Compara dos textos línea a línea. Distingue lo que se ha añadido o borrado y permite saltar al próximo cambio.", "Compare two texts line by line. Mark additions and deletions and let users jump to the next change."]],
  [["Cuenta atrás", "Countdown"], ["Crea una cuenta atrás que se pueda pausar y reiniciar. No debe mostrar tiempos negativos ni saltar al cambiar de pestaña.", "Build a countdown with pause and restart. Never show negative times or drift when users switch tabs."]],
  [["Seguimiento de pedidos", "Order tracker"], ["Construye un buscador de pedidos ficticios con filtros por estado, orden por fecha y un mensaje cuando no haya resultados.", "Make a sample order tracker with status filters, date sorting and a clear no-results state."]],
  [["Descuentos", "Discounts"], ["Crea una cesta con cantidades editables. A partir de diez unidades aplica un 15 % de descuento y muestra cómo se calcula.", "Build a cart with editable quantities, 15% off from ten units, and a breakdown of the math."]],
  [["Importar CSV", "CSV import"], ["Lee un CSV pegado en pantalla, previsualiza la tabla y señala las filas a las que falten columnas. No subas datos.", "Read pasted CSV, preview a table and flag rows with missing columns. Keep data local."]],
  [["Laboratorio de color", "Colour lab"], ["Genera paletas de cinco colores. Deja bloquear muestras, copiar valores y previsualizar el contraste de un texto.", "Create five-color palettes. Support locking swatches, copying values and previewing text contrast."]],
  [["Repartir gastos", "Split a bill"], ["Reparte un gasto entre varias personas con redondeo a céntimos. La suma de las partes debe coincidir con el total original.", "Split a bill between several people, rounded to cents. Ensure shares add up to the exact original total."]],
  [["Lista de tareas", "Task list"], ["Crea una lista de tareas con prioridades, filtros y deshacer el último borrado. Permite usar el teclado.", "Build a keyboard accessible task list with priorities, filters and undo for the last deletion."]],
  [["Inventario", "Inventory"], ["Diseña un gestor de inventario local. Impide vender más unidades de las que quedan y muestra cuántas faltan.", "Make a local inventory manager. Prevent selling more than the remaining stock and show the shortfall."]],
  [["Registro de horas", "Timesheet"], ["Diseña un registro de horas por proyecto. Permite añadir y modificar turnos que terminen después de medianoche.", "Build a project timesheet that can add and edit shifts ending after midnight."]],
];
const styles: readonly Pair[] = [
  ["Prioriza la legibilidad y el uso con una mano en móvil.", "Prioritize readability and one-handed use on a phone."],
  ["Usa dos tintas y textura de serigrafía.", "Use two inks and a screen-printed texture."],
  ["Inspírate en un mapa astronómico antiguo.", "Take inspiration from an antique star chart."],
  ["Combina vidrio esmerilado y luz de amanecer.", "Combine frosted glass and dawn light."],
  ["Imita una revista de diseño suizo.", "Draw on Swiss graphic design magazines."],
  ["Usa materiales de juguete de madera.", "Give it the materials of a wooden toy."],
  ["Usa trazos de rotulador sobre papel cuadriculado.", "Use marker strokes on graph paper."],
  ["Inspírate en una consola de ocho bits.", "Take cues from an eight-bit console."],
  ["Haz que parezca un recortable de papel.", "Make it look like layered paper cutouts."],
  ["Imagina un panel de control submarino.", "Imagine a submarine control panel."],
];
const rules: Pair = [
  "Entrega un único index.html autónomo, sin red ni dependencias. Debe funcionar en móvil y con teclado. Sin sonido automático.",
  "Deliver a single self-contained index.html with no network or dependencies. Support phones and keyboards. No autoplay audio.",
];

export interface Challenge {
  readonly code: string;
  readonly title: string;
  readonly task: string;
}

export const DECK_SIZE = ideas.length * styles.length;

function at(index: number, language: Locale): Challenge {
  const i = language === "es" ? 0 : 1;
  const idea = ideas[index % ideas.length];
  const style = styles[Math.floor(index / ideas.length)];
  if (!idea || !style) throw new RangeError("Invalid challenge index");
  const [title, brief] = idea;
  return { code: `FV-${String(index + 1).padStart(3, "0")}`, title: title[i], task: [brief[i], style[i], rules[i]].join(" ") };
}

export function challengeByCode(code: string, language: Locale): Challenge | undefined {
  if (!/^FV-[0-9]{3}$/iu.test(code)) return undefined;
  const index = Number(code.slice(3)) - 1;
  return index >= 0 && index < DECK_SIZE ? at(index, language) : undefined;
}

export function dailyChallenge(ms: number, language: Locale): Challenge {
  const days = Math.floor((ms - Date.UTC(2026, 11, 14)) / 86_400_000);
  // 37 is coprime to 120. Adjacent days change both the idea and its style.
  return at(((days * 37) % DECK_SIZE + DECK_SIZE) % DECK_SIZE, language);
}

/** Only an exact public task can put a challenge ID on an export. Never send a user's text to a card. */
export function matchChallenge(task: string, language: Locale): Challenge | undefined {
  for (let index = 0; index < DECK_SIZE; index++) {
    if (at(index, "es").task === task || at(index, "en").task === task) return at(index, language);
  }
  return undefined;
}

import type { Localized } from "./catalog/schema.js";
import { tr } from "./lib/lang.js";

/**
 * What `freevibe <command> --help` and `freevibe help <command>` add under the usage line: what each
 * flag or word of the usage does, and one or two commands to copy. Kept here, by command name, so the
 * help of every shell command is written and read in one place.
 */

export interface HelpOption {
  /** The flag or word exactly as the command's usage line spells it. */
  readonly flag: string;
  readonly text: Localized;
}

export interface HelpDetail {
  readonly options: readonly HelpOption[];
  readonly examples: readonly string[];
}

const PORT: HelpOption = { flag: "--port 4141", text: { en: "Use another port on this computer instead of 4141", es: "Usa otro puerto de este ordenador en lugar del 4141" } };
const OPEN: HelpOption = { flag: "--open", text: { en: "Also open the web panel in your browser", es: "Abre además el panel web en el navegador" } };
const JSON_OUT: HelpOption = { flag: "--json", text: { en: "Print the result as JSON, for scripts", es: "Muestra el resultado en JSON, para scripts" } };

const WEB_FOLDER: Localized = { en: "folder", es: "carpeta" };
const WEB_EXAMPLE_FOLDER: Localized = { en: "my-project", es: "mi-proyecto" };
/** The flag reaches the terminal lines and the panel of this launch, never the panel's saved language. */
const WEB_LANG: HelpOption = {
  flag: "--lang es|en",
  text: {
    en: "The language of the lines in this terminal and of the panel this command opens. Only for this launch: the language saved in the panel (Settings, General, Language) does not change",
    es: "El idioma de las líneas de este terminal y del panel que abre este comando. Solo esta vez: el idioma guardado en el panel (Ajustes, General, Idioma) no cambia",
  },
};

export const COMMAND_HELP: Readonly<Record<string, HelpDetail>> = {
  setup: {
    options: [{ flag: "--provider <id>", text: { en: "Set up only that provider (for example groq)", es: "Configura solo ese proveedor (por ejemplo groq)" } }],
    examples: ["freevibe setup", "freevibe setup --provider groq"],
  },
  connect: {
    options: [
      { flag: "provider", text: { en: "The service to connect (for example groq); without it you choose from a list", es: "El servicio que quieres conectar (por ejemplo groq); sin él eliges de una lista" } },
      { flag: "custom", text: { en: "Connect a service that is not in the list, by its address", es: "Conecta un servicio que no está en la lista, con su dirección" } },
    ],
    examples: ["freevibe connect", "freevibe connect groq"],
  },
  // Getters: the folder word and the example are read in the language of the moment the help is printed.
  web: {
    get options(): readonly HelpOption[] {
      return [
        { flag: tr(WEB_FOLDER), text: { en: "The project folder to open (this folder if you leave it out)", es: "La carpeta del proyecto que quieres abrir (esta carpeta si no la pones)" } },
        PORT,
        { flag: "--code", text: { en: "Do not open the browser: print the address and a code to paste there (it expires in 2 minutes)", es: "No abre el navegador: muestra la dirección y un código para pegar allí (caduca en 2 minutos)" } },
        { flag: "--no-open", text: { en: "Do not open the browser: only print the address", es: "No abre el navegador: solo muestra la dirección" } },
        WEB_LANG,
      ];
    },
    get examples(): readonly string[] {
      return ["freevibe web", `freevibe web ${tr(WEB_EXAMPLE_FOLDER)}`];
    },
  },
  start: { options: [PORT, OPEN], examples: ["freevibe start"] },
  stop: { options: [], examples: ["freevibe stop"] },
  status: { options: [], examples: ["freevibe status"] },
  serve: { options: [PORT, OPEN], examples: ["freevibe serve"] },
  configure: {
    options: [
      { flag: "<tool>", text: { en: "The editor or agent to set up (for example claude-code); without it you choose from a list", es: "El editor o agente que quieres configurar (por ejemplo claude-code); sin él eliges de una lista" } },
      { flag: "env", text: { en: "Print the environment variables to paste into your shell instead", es: "Muestra en su lugar las variables de entorno para pegar en tu shell" } },
      { flag: "--model coder|fast|reasoning", text: { en: "Which freevibe model the tool will use (coder if you leave it out)", es: "Qué modelo de freevibe usará la herramienta (coder si no lo pones)" } },
      { flag: "--default", text: { en: "Replace the default model the tool already has", es: "Sustituye el modelo por defecto que ya tenga la herramienta" } },
      { flag: "--print", text: { en: "Show what would change without writing anything", es: "Muestra lo que cambiaría sin escribir nada" } },
      { flag: "--yes", text: { en: "Write the changes without asking first", es: "Escribe los cambios sin preguntar antes" } },
      { flag: "--shell posix|fish|powershell", text: { en: "With env: the shell the variables are written for", es: "Con env: el shell para el que se escriben las variables" } },
    ],
    examples: ["freevibe configure", "freevibe configure claude-code", "freevibe configure cursor --print"],
  },
  ide: {
    options: [
      { flag: "--editor", text: { en: "Which editor to set up, when you have more than one", es: "Qué editor preparar, si tienes más de uno" } },
      { flag: "--extension", text: { en: "Which free AI extension to install (kilo if you leave it out)", es: "Qué extensión de IA gratis instalar (kilo si no lo pones)" } },
      { flag: "--yes", text: { en: "Install without asking first", es: "Instala sin preguntar antes" } },
      { flag: "--print", text: { en: "Show the steps without installing anything", es: "Muestra los pasos sin instalar nada" } },
    ],
    examples: ["freevibe ide", "freevibe ide --print"],
  },
  keys: {
    options: [
      { flag: "list", text: { en: "Show which providers have a saved key (only part of each key is shown)", es: "Muestra qué proveedores tienen una clave guardada (solo se ve una parte de cada clave)" } },
      { flag: "add <provider>", text: { en: "Save a key for that provider", es: "Guarda una clave para ese proveedor" } },
      { flag: "remove <provider>", text: { en: "Delete the saved key of that provider", es: "Borra la clave guardada de ese proveedor" } },
    ],
    examples: ["freevibe keys", "freevibe keys add groq"],
  },
  test: {
    options: [
      { flag: "provider", text: { en: "Check only that provider", es: "Comprueba solo ese proveedor" } },
      { flag: "--chat", text: { en: "Also send one tiny message to each (uses a few tokens of your free quota)", es: "Envía además un mensaje mínimo a cada uno (gasta unos pocos tokens de tu cuota gratis)" } },
    ],
    examples: ["freevibe test", "freevibe test groq --chat"],
  },
  models: {
    options: [
      { flag: "provider", text: { en: "List only the models of that provider", es: "Lista solo los modelos de ese proveedor" } },
      { flag: "--all", text: { en: "Include providers that are not ready yet and every model of each", es: "Incluye los proveedores que aún no están listos y todos los modelos de cada uno" } },
      JSON_OUT,
    ],
    examples: ["freevibe models", "freevibe models groq --all"],
  },
  tools: {
    options: [
      { flag: "apis", text: { en: "Show one group only: apis, agents, ides, extensions, builders, local, hosting or models", es: "Muestra solo un grupo: apis, agents, ides, extensions, builders, local, hosting o models" } },
      JSON_OUT,
    ],
    examples: ["freevibe tools", "freevibe tools agents"],
  },
  doctor: { options: [], examples: ["freevibe doctor"] },
  token: { options: [], examples: ["freevibe token"] },
  update: { options: [], examples: ["freevibe update"] },
};

/**
 * Help of the commands added after v0.3.4 (tests/words-cli-help.test.ts pins COMMAND_HELP to the 16
 * commands of that version). `helpDetail` reads both.
 */
export const ADDED_COMMAND_HELP: Readonly<Record<string, HelpDetail>> = {
  guardian: {
    options: [
      { flag: "--scope src", text: { en: "Flag edits outside a relative file or directory", es: "Avisa si se cambia algo fuera de la ruta relativa indicada" } },
      { flag: "--diff", text: { en: "Check a patch from stdin once. Exit 0 for no alerts, 1 for findings, 2 for incomplete input", es: "Revisa un parche por la entrada estándar. Salida 0 sin avisos, 1 con avisos y 2 si falta información" } },
      { flag: "--freeze-tests", text: { en: "Flag all test file changes", es: "Avisa de cualquier cambio en las pruebas" } },
      { flag: "--json", text: { en: "Emit a JSON line on changes. Stop with Ctrl+C", es: "Emite una línea JSON al cambiar algo. Termina con Ctrl+C" } },
    ],
    examples: ["freevibe guardian", "freevibe guardian --scope src --freeze-tests", "git diff | freevibe guardian --diff --json"],
  },
  challenge: {
    options: [
      { flag: "--text", text: { en: "Print only the brief, without running any models", es: "Imprime solo la tarea, sin ejecutar modelos" } },
      { flag: "--json", text: { en: "Print the code, title and brief as JSON", es: "Imprime el código, título y tarea en JSON" } },
    ],
    examples: ["freevibe challenge", "freevibe reto FV-001 --lang es", "freevibe challenge FV-023 --text"],
  },
  arena: {
    options: [
      { flag: "--challenge FV-001", text: { en: "Race a built-in challenge in place of a task. Run from an empty folder", es: "Usa --reto FV-001 en vez de escribir una tarea. Compite desde una carpeta vacía" } },
      { flag: '"task"', text: { en: "What every model must do, in quotes. Each model works in its own copy of this folder; your project is never changed", es: "Lo que debe hacer cada modelo, entre comillas. Cada modelo trabaja en su propia copia de esta carpeta; tu proyecto nunca cambia" } },
      { flag: "--models a,b,c", text: { en: "Up to 6 models (provider/model, see freevibe models); without it, up to 3 models from different providers, free ones first, and at least 2 when 2 free ones can race (two free ones from the same provider if only one is ready; it never adds a paid model to reach 2, and never picks a local model)", es: "Hasta 6 modelos (proveedor/modelo, mira freevibe models); sin él, hasta 3 modelos de proveedores distintos, primero los gratis, y al menos 2 si pueden competir 2 gratis (dos gratis del mismo proveedor si solo hay uno listo; nunca añade uno de pago para llegar a 2 ni elige un modelo local)" } },
      { flag: "--max-cost 1", text: { en: "Most the whole arena may spend, in dollars (default 1); each lane gets an equal share. Paid models ask before starting", es: "Lo máximo que puede gastar toda la arena, en dólares (1 por defecto); cada carril recibe una parte igual. Los modelos de pago preguntan antes de empezar" } },
      { flag: "--max-requests 40", text: { en: "Most requests each lane may make (default 40)", es: "Máximo de peticiones por carril (40 por defecto)" } },
      { flag: "--minutes 10", text: { en: "Most minutes each lane may work (default 10)", es: "Máximo de minutos que trabaja cada carril (10 por defecto)" } },
      { flag: '--check "npm test"', text: { en: "A command run in each copy when its lane ends: passing it ranks a lane higher (the models may run it too)", es: "Un comando que se ejecuta en cada copia al terminar su carril: pasarlo sube el carril en la clasificación (los modelos también pueden ejecutarlo)" } },
      { flag: '--allow "cmd"', text: { en: "Another exact command the models may run in their copies (repeat it for more); any other command is refused", es: "Otro comando exacto que los modelos pueden ejecutar en sus copias (repítelo para más); cualquier otro se rechaza" } },
      { flag: "--yes", text: { en: "Start paid models without asking (needed without a terminal)", es: "Empieza con modelos de pago sin preguntar (hace falta sin terminal)" } },
      { flag: "--trust", text: { en: "Trust this folder now if freevibe has never opened it (as with -p). In a terminal the arena asks once instead; without one (a pipe, CI) or with --json the flag is needed", es: "Confía ahora en esta carpeta si freevibe no la ha abierto nunca (como con -p). En una terminal la arena lo pregunta una vez; sin terminal (una tubería, CI) o con --json hace falta la opción" } },
      { flag: "--plain", text: { en: "One line per event instead of the live board (also FREEVIBE_TUI=plain or a pipe)", es: "Una línea por evento en lugar del tablero en directo (también con FREEVIBE_TUI=plain o una tubería)" } },
      { flag: "--json", text: { en: "Every arena event as one JSON line, for scripts and recordings", es: "Cada evento de la arena como una línea JSON, para scripts y grabaciones" } },
      { flag: "history", text: { en: "Past runs and your leaderboard per model (wins from your votes, finish rate, median cost and time)", es: "Carreras anteriores y tu clasificación por modelo (victorias según tus votos, tasa de finalización, coste y tiempo medianos)" } },
      { flag: "open <run> [lane]", text: { en: "Preview a result in your browser (read-only, sandboxed), or show its folder", es: "Previsualiza un resultado en el navegador (solo lectura, aislado) o muestra su carpeta" } },
      { flag: "vote <run> <lane>", text: { en: "Pick the winner of a run for your leaderboard", es: "Elige el ganador de una carrera para tu clasificación" } },
      { flag: "judge <run> [model]", text: { en: "Ask an AI which result is best, why, and what the others get wrong (no model: freevibe picks one). It reads the code, not the page; --max-cost caps it (default 0.25)", es: "Pregunta a una IA qué resultado es mejor, por qué y en qué fallan los demás (sin modelo: freevibe elige uno). Lee el código, no la página; --max-cost lo limita (0,25 por defecto)" } },
      { flag: "--judge <model|auto>", text: { en: "After the race, the AI judge reads every result (as arena judge does). Checked before the race starts; its cost joins the plan and the one question", es: "Al terminar la carrera, el juez IA lee todos los resultados (como arena judge). Se comprueba antes de empezar; su coste entra en el plan y en la única pregunta" } },
      { flag: "--judge-max-cost 0.25", text: { en: "Most the AI judge may spend, in dollars (default 0.25); a judge whose reading of the results would cost more is skipped", es: "Lo máximo que puede gastar el juez IA, en dólares (0,25 por defecto); si leer los resultados costara más, no se hace" } },
    ],
    examples: [
      'freevibe arena "build a landing page for a bakery"',
      'freevibe arena "add a contact form" --models groq/openai/gpt-oss-120b,openrouter/qwen/qwen3-coder:free --check "npm test"',
      "freevibe arena history",
      'freevibe arena "build a todo app" --judge auto',
      "freevibe arena judge 20261210-153000-a1b2c3",
    ],
  },
};

/** The help of one shell command, wherever it is kept. */
export function helpDetail(name: string): HelpDetail | undefined {
  return COMMAND_HELP[name] ?? ADDED_COMMAND_HELP[name];
}

/** Most edits a typo may be from a real name to get a suggestion. */
const MAX_SUGGEST_DISTANCE = 2;

function editDistance(a: string, b: string): number {
  const first = Array.from({ length: b.length + 1 }, (_, index) => index);
  const last = [...a].reduce<readonly number[]>((previous, letter, i) => [...b].reduce<readonly number[]>((row, other, j) => {
    const cost = letter === other ? 0 : 1;
    return [...row, Math.min((previous[j + 1] ?? 0) + 1, (row[j] ?? 0) + 1, (previous[j] ?? 0) + cost)];
  }, [i + 1]), first);
  return last[b.length] ?? Math.max(a.length, b.length);
}

/** Two neighbouring letters swapped (`statsu`), the commonest typo: one edit, not two. */
function isSwap(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const at = [...a].findIndex((letter, index) => letter !== b[index]);
  return at >= 0 && a[at] === b[at + 1] && a[at + 1] === b[at] && a.slice(at + 2) === b.slice(at + 2);
}

/**
 * "Did you mean …?" for a mistyped shell command: the closest of `names` within two edits (one for a
 * short word), or nothing. A word of one letter never gets a guess.
 */
export function nearestName(typed: string, names: readonly string[]): string | undefined {
  const word = typed.toLowerCase();
  const limit = Math.min(MAX_SUGGEST_DISTANCE, Math.floor(word.length / 2));
  if (limit < 1) return undefined;
  const scored = names.map((name) => ({ name, distance: isSwap(word, name) ? 1 : editDistance(word, name) }));
  const best = [...scored]
    .filter(({ distance }) => distance <= limit)
    .sort((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))[0];
  return best?.name;
}

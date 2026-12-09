import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSecretSet } from "../src/agent/fs/secret-set.js";
import { EventLog } from "../src/agent/service/event-log.js";
import { createEventPipeline, type SeqEvent } from "../src/agent/service/event-pipeline.js";
import { redactText } from "../src/agent/service/event-redact.js";
import { createTextHoldBack } from "../src/agent/service/text-hold-back.js";
import type { AgentEvent, Redactor } from "../src/agent/types.js";
import { pick, randomInt, seededRandom } from "./helpers/seeded-random.js";
import { createTempProject, type TempProject } from "./helpers/temp-project.js";

/**
 * T-RED-1 (web spec §3.3 SC-13, S2): a secret split across random text deltas never leaves
 * TextHoldBack / the event pipeline, in any order of flushes. Property-style over seeded random runs:
 * secrets under and over the 100-character hold, literal (the redactor's set) and pattern (ghp_…),
 * escapes injected mid-secret and deltas split inside escape sequences.
 */

const RUNS = 400;
const SECRET_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const WORDS = ["hola", "el", "fichero", "listo", "ok", "the", "test", "passes", "café", "🦫", "\n", "  ", "→", "x=1;"] as const;
const ESCAPES = ["\x1b[31m", "\x1b[0m", "\x1b]0;title\x07", "\x1b[2K", "\x1b]8;;https://x.test\x1b\\", "\r\n", "\x07"] as const;

function secretOf(random: () => number, length: number): string {
  return Array.from({ length }, () => SECRET_ALPHABET[Math.floor(random() * SECRET_ALPHABET.length)] ?? "A").join("");
}

interface Run {
  readonly seed: number;
  readonly secrets: readonly string[];
  /** The text the model streams, as raw pieces: filler and secrets (some with an escape inside). */
  readonly text: string;
  /** Where secrets sit in `text` ([start, end) spans), so flush points can avoid or hit them. */
  readonly spans: readonly (readonly [number, number])[];
}

function makeRun(seed: number): Run {
  const random = seededRandom(seed);
  const literal = secretOf(random, random() < 0.5 ? randomInt(random, 8, 99) : randomInt(random, 100, 260));
  const pattern = `ghp_${secretOf(random, randomInt(random, 20, 60))}`;
  let text = "";
  const spans: [number, number][] = [];
  const filler = (): void => {
    for (let n = randomInt(random, 0, 12); n > 0; n -= 1) text += random() < 0.2 ? pick(random, ESCAPES) : `${pick(random, WORDS)} `;
  };
  filler();
  for (let n = randomInt(random, 1, 3); n > 0; n -= 1) {
    const secret = random() < 0.75 ? literal : pattern;
    const cut = randomInt(random, 1, secret.length - 1);
    const piece = random() < 0.3 ? `${secret.slice(0, cut)}${pick(random, ["\x1b[1m", "\x1b[0m", "\x07"])}${secret.slice(cut)}` : secret;
    spans.push([text.length, text.length + piece.length]);
    text += `${piece} `;
    filler();
  }
  return { seed, secrets: [literal, pattern], text, spans };
}

/** Random delta sizes, sometimes empty, sometimes splitting an escape sequence or a surrogate pair. */
function deltas(random: () => number, text: string): string[] {
  const out: string[] = [];
  for (let at = 0; at < text.length;) {
    const size = random() < 0.05 ? 0 : randomInt(random, 1, random() < 0.8 ? 6 : 40);
    out.push(text.slice(at, at + size));
    at += size;
  }
  return out;
}

/** Flush points (character offsets), either anywhere or only outside the secrets. */
function flushPoints(random: () => number, run: Run, outsideSecrets: boolean): ReadonlySet<number> {
  const points = new Set<number>();
  for (let n = randomInt(random, 0, 4); n > 0; n -= 1) {
    const at = randomInt(random, 1, Math.max(1, run.text.length - 1));
    if (!outsideSecrets || run.spans.every(([start, end]) => at <= start || at >= end)) points.add(at);
  }
  return points;
}

/** Feeds the text in random deltas, flushing exactly at each flush point (a delta is split there). */
function feed(random: () => number, run: Run, points: ReadonlySet<number>, push: (delta: string) => void, flush: () => void): void {
  let at = 0;
  for (const delta of deltas(random, run.text)) {
    const end = at + delta.length;
    const cuts = [...points].filter((point) => point > at && point <= end).sort((a, b) => a - b);
    let from = at;
    for (const cut of cuts) {
      push(run.text.slice(from, cut));
      flush();
      from = cut;
    }
    if (from < end) push(run.text.slice(from, end));
    at = end;
  }
  flush();
}

const leaks = (text: string, secrets: readonly string[]): string | undefined => secrets.find((secret) => text.includes(secret));

/**
 * Any 6 characters in a row of a secret. The filler has no capital letters and none of the secret
 * alphabet's digits, so such a run in the output can only come from a secret.
 */
const PIECE = 6;
function leaksPiece(text: string, secrets: readonly string[]): string | undefined {
  for (const secret of secrets) {
    for (let at = 0; at + PIECE <= secret.length; at += 1) {
      const piece = secret.slice(at, at + PIECE);
      if (/[A-Z2-9]{2}/u.test(piece) && text.includes(piece)) return piece;
    }
  }
  return undefined;
}

let project: TempProject;
beforeAll(async () => { project = await createTempProject(); });
afterAll(async () => { await project.cleanup(); });

function redactorFor(run: Run): Redactor {
  return createSecretSet({ projectRoot: project.root, globalSecrets: [run.secrets[0] ?? ""] });
}

describe("T-RED-1: TextHoldBack never releases a secret split across deltas", () => {
  it("in any frame and in any step, with flush points anywhere", () => {
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const run = makeRun(seed);
      const random = seededRandom(seed * 7919);
      const holdBack = createTextHoldBack(redactorFor(run));
      let step = "";
      const steps: string[] = [];
      feed(random, run, flushPoints(random, run, false), (delta) => {
        const released = holdBack.push(delta);
        expect(leaks(released, run.secrets), `seed ${seed}: frame`).toBeUndefined();
        step += released;
      }, () => {
        const released = holdBack.flush();
        expect(leaks(released, run.secrets), `seed ${seed}: flush frame`).toBeUndefined();
        steps.push(step + released);
        step = "";
      });
      for (const text of steps) expect(leaks(text, run.secrets), `seed ${seed}: step`).toBeUndefined();
    }
  });

  it("loses nothing: each step is the redacted step text, and with flushes outside secrets the whole answer is clean", () => {
    for (let seed = 1; seed <= RUNS; seed += 1) {
      const run = makeRun(seed);
      const random = seededRandom(seed * 104_729);
      const redactor = redactorFor(run);
      const holdBack = createTextHoldBack(redactor);
      let raw = "";
      let step = "";
      let all = "";
      feed(random, run, flushPoints(random, run, true), (delta) => {
        raw += delta;
        step += holdBack.push(delta);
      }, () => {
        step += holdBack.flush();
        expect(step, `seed ${seed}`).toBe(redactText(raw, redactor));
        all += step;
        raw = "";
        step = "";
      });
      expect(leaksPiece(all, run.secrets), `seed ${seed}: whole answer`).toBeUndefined();
    }
  });
});

describe("T-RED-1 through the event pipeline (TextHoldBack + redactEvent + EventLog)", () => {
  it("no frame, live or replayed, carries a secret", () => {
    for (let seed = 1; seed <= RUNS / 2; seed += 1) {
      const run = makeRun(seed);
      const random = seededRandom(seed * 31);
      const redactor = redactorFor(run);
      const log = new EventLog();
      const pipeline = createEventPipeline({ redactor: () => redactor, log, clock: () => 0, session: () => "s" });
      const frames: string[] = [];
      const send = (event: AgentEvent): void => { frames.push(...pipeline.agent(event).map((frame) => JSON.stringify(frame))); };
      send({ type: "step-start", step: 1 });
      feed(random, run, flushPoints(random, run, true), (delta) => send({ type: "text", text: delta }), () => {
        send({ type: "tool-start", call: { id: "c1", name: "run_command", args: JSON.stringify({ command: `echo ${run.text}` }) }, name: "run_command" });
      });
      send({ type: "turn-end", summary: { requests: 1, byProvider: {}, filesChanged: [], commandsRun: 0, ms: 1 } });
      const replayed = log.replay(0);
      const stored = replayed.kind === "frames" ? replayed.frames.map((frame) => JSON.stringify(frame)) : [];
      for (const frame of [...frames, ...stored]) expect(leaksPiece(frame, run.secrets), `seed ${seed}: ${frame.slice(0, 80)}`).toBeUndefined();
      const text = stored.map((frame) => JSON.parse(frame) as { e: { type: string; text?: string } }).filter((frame) => frame.e.type === "text").map((frame) => frame.e.text ?? "").join("");
      expect(leaksPiece(text, run.secrets), `seed ${seed}: replayed text`).toBeUndefined();
      expect(text.length, `seed ${seed}: text arrived`).toBeGreaterThan(0);
    }
  });
});

/** The reasoning text of each step (frames between step boundaries), joined as a client shows a thought. */
function reasoningSteps(frames: readonly SeqEvent[]): string[] {
  const steps: string[] = [];
  let current = "";
  for (const frame of frames) {
    const event = frame.e.type === "agent" ? frame.e.event : undefined;
    if (event?.type === "reasoning") current += event.text ?? "";
    if (event !== undefined && ["answer", "tool-start", "turn-end", "error"].includes(event.type)) {
      steps.push(current);
      current = "";
    }
  }
  return [...steps, current];
}


describe("T-RED-1 for reasoning text (S2-R1-01)", () => {
  it("a secret split across reasoning deltas, interleaved with text deltas, never reaches a frame or a joined thought", () => {
    for (let seed = 1; seed <= RUNS / 2; seed += 1) {
      const run = makeRun(seed);
      const textRun = makeRun(seed + 10_000);
      const random = seededRandom(seed * 131);
      const redactor = createSecretSet({ projectRoot: project.root, globalSecrets: [run.secrets[0] ?? "", textRun.secrets[0] ?? ""] });
      const log = new EventLog();
      const pipeline = createEventPipeline({ redactor: () => redactor, log, clock: () => 0, session: () => "s" });
      const frames: SeqEvent[] = [];
      const send = (event: AgentEvent): void => { frames.push(...pipeline.agent(event)); };
      const reasoning = deltas(random, run.text);
      const text = deltas(random, textRun.text);
      send({ type: "step-start", step: 1 });
      // Reasoning first, then a switch to text with reasoning still arriving in between (r/t/r).
      while (reasoning.length > 0 || text.length > 0) {
        const takeText = text.length > 0 && (reasoning.length === 0 || random() < 0.3);
        const delta = (takeText ? text : reasoning).shift() ?? "";
        send(takeText ? { type: "text", text: delta } : { type: "reasoning", chars: delta.length, text: delta });
      }
      send({ type: "answer", origin: { provider: "p", model: "m" }, privacy: "no" });
      send({ type: "turn-end", summary: { requests: 1, byProvider: {}, filesChanged: [], commandsRun: 0, ms: 1 } });
      const replayed = log.replay(0);
      const stored = replayed.kind === "frames" ? replayed.frames : [];
      const secrets = [...run.secrets, ...textRun.secrets];
      for (const frame of [...frames, ...stored]) expect(leaksPiece(JSON.stringify(frame), secrets), `seed ${seed}`).toBeUndefined();
      for (const thought of reasoningSteps(frames)) expect(leaksPiece(thought, secrets), `seed ${seed}: joined thought`).toBeUndefined();
      expect(reasoningSteps(frames).join("").length, `seed ${seed}: reasoning arrived`).toBeGreaterThan(0);
    }
  });

  it("the probe case: a literal and a ghp_ token split over reasoning deltas", () => {
    const secret = "QWERTYUIOPASDFGHJKLZXCVB12345678";
    const redactor = createSecretSet({ projectRoot: project.root, globalSecrets: [secret] });
    const pipeline = createEventPipeline({ redactor: () => redactor, log: new EventLog(), clock: () => 0 });
    const frames: SeqEvent[] = [];
    const send = (event: AgentEvent): void => { frames.push(...pipeline.agent(event)); };
    send({ type: "step-start", step: 1 });
    send({ type: "reasoning", chars: 20, text: `the key is ${secret.slice(0, 16)}` });
    send({ type: "reasoning", chars: 20, text: `${secret.slice(16)} ok` });
    send({ type: "reasoning", chars: 10, text: "token ghp_ABCDEFGH" });
    send({ type: "reasoning", chars: 10, text: "IJKLMNOPQRSTUVWX1234" });
    send({ type: "answer", origin: { provider: "p", model: "m" }, privacy: "no" });
    const [thought = ""] = reasoningSteps(frames);
    expect(thought).not.toContain(secret);
    expect(thought).not.toContain("ghp_ABCDEFGHIJKLMNOPQRSTUVWX1234");
    expect(thought).toContain("the key is");
    // The live thinking counter still gets every delta's chars.
    const chars = frames.reduce((sum, frame) => sum + (frame.e.type === "agent" && frame.e.event.type === "reasoning" ? frame.e.event.chars : 0), 0);
    expect(chars).toBe(60);
  });

  it("flush() releases the held reasoning of an aborted step, redacted", () => {
    const secret = "QWERTYUIOPASDFGHJKLZXCVB12345678";
    const redactor = createSecretSet({ projectRoot: project.root, globalSecrets: [secret] });
    const pipeline = createEventPipeline({ redactor: () => redactor, log: new EventLog(), clock: () => 0 });
    const frames: SeqEvent[] = [...pipeline.agent({ type: "reasoning", chars: 1, text: `a ${secret.slice(0, 9)}` }), ...pipeline.agent({ type: "reasoning", chars: 1, text: `${secret.slice(9)} b` })];
    frames.push(...pipeline.flush());
    const thought = reasoningSteps(frames).join("");
    expect(thought).not.toContain(secret);
    expect(thought.startsWith("a ")).toBe(true);
    expect(thought.endsWith(" b")).toBe(true);
  });
});

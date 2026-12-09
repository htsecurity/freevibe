/**
 * The live gateway token of a daemon (D13, F11): `serve` hands `current` to the gateway's `/v1` check and
 * to the app plane, so a rotation from Ajustes › Sistema takes effect on the next request. `rotate` saves
 * a new `config.token` first (under the config lock, through `persist`) and swaps it in only once saved;
 * the retired tokens stay listed for the redactor.
 *
 * Several daemons can serve one FREEVIBE_HOME (one per port), and the rotate card says the old key stops
 * working. So with `readSaved` (serve passes `savedTokenReader(config.json)`) every holder also follows
 * the saved `config.token` when another process changed it (S4-R2-02).
 */
import { readFileSync, statSync } from "node:fs";
import { z } from "zod";
import { newToken, userConfigSchema } from "../lib/config.js";

export interface GatewayTokenHolder {
  readonly current: () => string;
  /** Saves and switches to a fresh token; returns it. */
  readonly rotate: () => Promise<string>;
  readonly retired: () => readonly string[];
}

const savedTokenSchema = z.object({ token: userConfigSchema.shape.token });

/**
 * The `token` saved in `file`, re-read only when the file changed (inode, size or mtime: config.json is
 * replaced by an atomic rename), so a check per request costs one stat. A missing, unreadable or invalid
 * file keeps the last good token; nothing is ever created or thrown.
 */
export function savedTokenReader(file: string): () => string | undefined {
  let seen = "";
  let token: string | undefined;
  return () => {
    try {
      const stat = statSync(file, { bigint: true });
      const signature = `${stat.ino}:${stat.size}:${stat.mtimeNs}`;
      if (signature === seen) return token;
      seen = signature;
      const parsed = savedTokenSchema.safeParse(JSON.parse(readFileSync(file, "utf8")));
      if (parsed.success) token = parsed.data.token;
    } catch {
      // Gone or half-readable: keep the last good token.
    }
    return token;
  };
}

const noSavedToken = (): string | undefined => undefined;

export function createGatewayTokenHolder(initial: string, persist: (token: string) => Promise<void>, readSaved: () => string | undefined = noSavedToken): GatewayTokenHolder {
  let token = initial;
  let old: readonly string[] = [];
  const adopt = (next: string): void => {
    if (next === token) return;
    if (!old.includes(token)) old = [...old, token];
    token = next;
  };
  return {
    current: () => {
      const saved = readSaved();
      if (saved !== undefined) adopt(saved);
      return token;
    },
    rotate: async () => {
      const fresh = newToken();
      await persist(fresh);
      adopt(fresh);
      return fresh;
    },
    retired: () => old,
  };
}

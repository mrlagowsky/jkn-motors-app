import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";

/**
 * .env for the production supervisor (scripts/serve.ts). It is read again
 * before every start of the app, so a corrected .env works without
 * restarting the supervisor (the Task Scheduler task). As with Node's
 * --env-file, a variable set in the supervisor's own environment (the
 * service, the shell that ran it) wins over the file.
 */

/** The file's values; null when there is no file (the variables may come from the service environment). */
export function readEnvFile(file: string): Record<string, string> | null {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  const values: Record<string, string> = {};
  for (const [key, value] of Object.entries(parseEnv(text))) if (typeof value === "string") values[key] = value;
  return values;
}

/**
 * Put the file's values into `target` (process.env): a key the file no
 * longer has is removed again, a key set in `base` (the environment the
 * supervisor started with) is left alone. Returns the keys now taken from the
 * file, for the next call.
 */
export function applyEnvFile(input: {
  target: NodeJS.ProcessEnv;
  base: Readonly<Record<string, string | undefined>>;
  previous: ReadonlySet<string>;
  values: Readonly<Record<string, string>> | null;
}): Set<string> {
  const { target, base, previous } = input;
  const values = input.values ?? {};
  for (const key of previous) {
    if (!(key in values) && base[key] === undefined) delete target[key];
  }
  const applied = new Set<string>();
  for (const [key, value] of Object.entries(values)) {
    if (base[key] !== undefined) continue;
    target[key] = value;
    applied.add(key);
  }
  return applied;
}

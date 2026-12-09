// Creates the settings file from the template, or brings an existing one up
// to date with it: the layout and comments come from the template, every value
// already set is kept, and settings the template doesn't have (e.g. your own
// MCP_<NAME>_URL) stay next to their section. The old file is saved as
// <file>.backup.

import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { isDeepStrictEqual, parseEnv } from "node:util";

const KEY = /^(#\s*)?([A-Z][A-Z0-9_]*)=(.*)$/;

/** Returns what it did, one line each. Throws, changing nothing, if a value would change. */
export function syncEnvFile(envPath: string, examplePath: string, { dryRun = false } = {}): string[] {
  const exampleText = readFileSync(examplePath, "utf8");
  if (!existsSync(envPath)) {
    if (dryRun) return [`Dry run: would create ${envPath}.`];
    mkdirSync(dirname(envPath), { recursive: true });
    writeFileSync(envPath, exampleText, { mode: 0o600 });
    chmodSync(envPath, 0o600);
    return [`Created ${envPath}. Fill in a DigitalOcean token or AWS credentials to get started.`];
  }

  const oldText = readFileSync(envPath, "utf8");

  // Raw `KEY=value` lines from the file, last one winning, as when Node loads it.
  const yours = new Map<string, string>();
  for (const line of oldText.split("\n")) {
    const m = KEY.exec(line);
    if (m && !m[1]) yours.set(m[2]!, line);
  }

  const out: string[] = [];
  const used = new Set<string>();
  const added: string[] = [];
  for (const line of exampleText.split("\n")) {
    const m = KEY.exec(line);
    const key = m?.[2];
    if (key && yours.has(key)) {
      out.push(yours.get(key)!);
      used.add(key);
    } else {
      out.push(line);
      if (key && !m[1]) added.push(key);
    }
  }

  // Your other settings go after the last line of their section (same prefix, e.g. MCP_), else at the end.
  const extra = [...yours.keys()].filter((k) => !used.has(k));
  const prefix = (key: string) => key.split("_")[0];
  const orphans: string[] = [];
  for (const key of extra) {
    let at = -1;
    out.forEach((line, i) => {
      const k = KEY.exec(line)?.[2];
      if (k && prefix(k) === prefix(key)) at = i;
    });
    if (at === -1) orphans.push(yours.get(key)!);
    else out.splice(at + 1, 0, yours.get(key)!);
  }
  if (orphans.length) out.push("", "# --- Your other settings (not in the template) ---", ...orphans);
  const newText = out.join("\n").replace(/\n*$/, "\n");

  // Every value you set must mean exactly the same after the sync.
  const before = parseEnv(oldText);
  const after = parseEnv(newText);
  const changed = Object.keys(before).filter((k) => !isDeepStrictEqual(before[k], after[k]));
  if (changed.length) throw new Error(`Not syncing: these would change: ${changed.join(", ")}. ${envPath} is untouched.`);

  const lines = [`Kept ${Object.keys(before).length} settings from ${envPath}.`];
  if (extra.length) lines.push(`Kept settings that aren't in the template: ${extra.join(", ")}.`);
  lines.push(added.length ? `Added from the template: ${added.join(", ")}.` : "Nothing new in the template.");
  if (newText === oldText) {
    lines.push("Already in sync.");
  } else if (dryRun) {
    lines.push("Dry run: nothing changed.");
  } else {
    copyFileSync(envPath, `${envPath}.backup`);
    chmodSync(`${envPath}.backup`, 0o600);
    writeFileSync(envPath, newText, { mode: 0o600 });
    chmodSync(envPath, 0o600);
    lines.push(`Updated it (old one saved as ${envPath}.backup).`);
  }
  return lines;
}

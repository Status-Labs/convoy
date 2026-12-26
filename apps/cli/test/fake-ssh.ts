// Puts a pretend `ssh` first on PATH and points HOME at a temporary folder, so tests never
// reach a real machine or the real settings. Import this before anything from src/.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "convoy-test-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
export const HOME = join(dir, "home");
const bin = join(dir, "bin");
const log = join(dir, "log");
const reply = join(dir, "reply");
mkdirSync(HOME);
mkdirSync(bin);

// Logs who it was asked to log in as, then acts out the reply. A stream stays open like a real one.
writeFileSync(
  join(bin, "ssh"),
  `#!/bin/sh
for a in "$@"; do case "$a" in *@[0-9]*) echo "$a" >> "${log}";; esac; done
. "${reply}"
`,
);
chmodSync(join(bin, "ssh"), 0o755);
for (const tool of ["xdg-open", "open"]) {
  writeFileSync(join(bin, tool), "#!/bin/sh\n");
  chmodSync(join(bin, tool), 0o755);
}
process.env.HOME = HOME;
process.env.PATH = bin + delimiter + process.env.PATH;

export const REPLIES = {
  denied: `echo "x@y: Permission denied (publickey)." >&2; exit 255`,
  refused: `echo "ssh: connect to host y port 22: Connection refused" >&2; exit 255`,
  ok: `exit 0`,
};

/** What ssh does from now on: a shell snippet. */
export function sshReplies(script: string): void {
  writeFileSync(reply, script);
}

/** The user@ip of every login tried since the last clearLogins(). */
export function logins(): string[] {
  return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
}

export function clearLogins(): void {
  rmSync(log, { force: true });
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function until(what: string, done: () => boolean, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for: ${what}`);
    await sleep(20);
  }
}

sshReplies(REPLIES.ok);

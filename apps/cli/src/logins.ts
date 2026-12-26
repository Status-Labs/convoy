// Remembers which machines refused our login. fail2ban on a VM blocks an address after a few
// refused logins, for longer each time, so nothing that runs on its own (metrics, polling,
// auto-sleep) may keep trying. A refusal stands until the user retries or a login works.

const refused = new Map<string, string>();
const worked = new Set<string>();
const turns = new Map<string, Promise<void>>();
const listeners = new Set<(ip: string) => void>();

/** ssh's message if it reached the machine but wasn't let in; null for any other result. */
export function loginRefusal(code: number, stderr: string): string | null {
  // 255 is ssh's own failure. Anything else is the remote command's, whatever it printed.
  if (code !== 255) return null;
  const line = stderr.split("\n").find((l) => /Permission denied \(|Too many authentication failures/.test(l));
  return line ? line.trim() : null;
}

/** Why the machine last refused us, or undefined if background logins may go ahead. */
export function refusedLogin(ip: string): string | undefined {
  return refused.get(ip);
}

/** Records how an ssh run ended. Not reaching the machine says nothing about the login. */
export function noteLogin(ip: string, code: number, stderr: string): string | null {
  const refusal = loginRefusal(code, stderr);
  if (refusal) {
    refused.set(ip, refusal);
    worked.delete(ip);
  } else if (code !== 255) loginWorked(ip);
  return refusal;
}

export function loginWorked(ip: string): void {
  worked.add(ip);
  allowLogin(ip);
}

/** For when the address moves to another machine: nothing known about the last one applies. */
export function forgetLogin(ip: string): void {
  worked.delete(ip);
  allowLogin(ip);
}

/**
 * Waits for this machine's turn and returns a function to end it. Until a login has worked,
 * background logins go one at a time, so a refusal stops the rest instead of several being
 * refused at once. Check refusedLogin() after waiting.
 */
export async function loginTurn(ip: string): Promise<() => void> {
  while (!worked.has(ip) && turns.has(ip)) await turns.get(ip);
  if (worked.has(ip)) return () => {};
  let end = () => {};
  const turn = new Promise<void>((resolve) => (end = resolve));
  turns.set(ip, turn);
  return () => {
    if (turns.get(ip) === turn) turns.delete(ip);
    end();
  };
}

/** Lets background logins try again: on one machine, or on all of them. */
export function allowLogin(ip?: string): void {
  const ips = ip === undefined ? [...refused.keys()] : refused.has(ip) ? [ip] : [];
  for (const each of ips) {
    refused.delete(each);
    for (const listener of [...listeners]) listener(each);
  }
}

/** Calls back whenever logins to this machine are allowed again. Returns an unsubscribe. */
export function onLoginAllowed(ip: string, callback: () => void): () => void {
  const listener = (allowed: string) => {
    if (allowed === ip) callback();
  };
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

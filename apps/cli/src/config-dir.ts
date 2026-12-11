import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * `convoy --demo`: a pretend cloud with sample VMs (see demo.ts). Read from
 * the command line here, before anything else loads, so the demo's settings
 * go in a throwaway folder and never touch the real ones. Anything after `--`
 * is a command for a VM (`ssh <vm> -- <command>`), not Convoy's.
 */
const args = process.argv.slice(2);
export const DEMO = (args.includes("--") ? args.slice(0, args.indexOf("--")) : args).includes("--demo");

// Local settings: prefs and the VMs' SSH host keys. Before the rename to
// Convoy they lived in ~/.config/agent-vm, so move that folder over once.
export const CONFIG_DIR = DEMO ? mkdtempSync(join(tmpdir(), "convoy-demo-")) : join(homedir(), ".config", "convoy");
const OLD_CONFIG_DIR = join(homedir(), ".config", "agent-vm");
if (DEMO) process.on("exit", () => rmSync(CONFIG_DIR, { recursive: true, force: true }));

export function configDir(): string {
  if (!DEMO && !existsSync(CONFIG_DIR) && existsSync(OLD_CONFIG_DIR)) renameSync(OLD_CONFIG_DIR, CONFIG_DIR);
  mkdirSync(CONFIG_DIR, { recursive: true });
  return CONFIG_DIR;
}

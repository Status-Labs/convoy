// The CLI's side of `convoy --demo`: answers what would otherwise go over SSH
// from the demo VMs' pretend machines (see core's providers/demo.ts), and
// fills the throwaway settings with sample projects. Nothing here touches the
// network.

import { createInterface } from "node:readline/promises";
import {
  DEMO_AUTOSLEEP,
  DEMO_PROJECT_REPOS,
  DESKTOP_INFO_SCRIPT,
  IDLE_CHECK_SCRIPT,
  METRICS_INTERVAL_S,
  UPDATE_CHECK_SCRIPT,
  VM_INFO_SCRIPT,
  configFromEnv,
  demoConfig,
  demoMachine,
  type Config,
  type DemoMachine,
  type MetricsSample,
} from "@convoy/core";
import { DEMO } from "./config-dir";
import { saveAutosleep, saveCurrentProject, saveProjectRepos } from "./prefs";

export { DEMO, demoMachine };

/** The demo cloud with --demo, else the clouds turned on in .env. */
export function cloudConfig(): Config {
  return DEMO ? demoConfig() : configFromEnv();
}

/** Puts sample projects and auto-sleep limits in the demo's throwaway settings. */
export function seedDemoSettings(): void {
  for (const [project, repos] of Object.entries(DEMO_PROJECT_REPOS)) saveProjectRepos(project, repos);
  for (const [vm, minutes] of Object.entries(DEMO_AUTOSLEEP)) saveAutosleep(vm, minutes);
  saveCurrentProject(null);
}

const GB = 1024 ** 3;
const SETUP_SECONDS = 25;
const SETUP_PHASES = ["updating packages", "applying the security baseline", "adding Claude Code", "adding Codex", "finishing up"];

const TOOL_VERSIONS: Record<string, string> = {
  "Claude Code": "2.4.1",
  Codex: "0.98.0",
  "agent-browser": "0.12.3",
  OpenCode: "1.9.2",
  "Node.js": "22.21.0",
  Python: "3.12.3",
  git: "2.43.0",
  gh: "2.83.0",
  glab: "1.71.0",
};

function vmInfoText(m: DemoMachine): string {
  const lines: [string, string][] = [
    ["setup", "ready"],
    ["convoy", String(m.setupVersion)],
    ...[...m.tools, "Node.js", "Python", "git", "gh", "glab"].map((t): [string, string] => [`tool:${t}`, TOOL_VERSIONS[t] ?? "1.0.0"]),
  ];
  if (m.desktop) lines.push(["desktop", "active"]);
  if (m.tailscale) lines.push(["tailscale", `Running ${m.name}.tail1234.ts.net`]);
  lines.push(["github", m.github]);
  lines.push(["identity", m.github ? `${m.github} <1234567+${m.github}@users.noreply.github.com>` : "<>"]);
  for (const repo of m.repos) lines.push(["repo", repo]);
  for (const session of m.tmux) lines.push(["tmux", session]);
  return lines.map(([k, v]) => `${k}\t${v}`).join("\n");
}

/** What runScript returns for a demo VM. Scripts it doesn't know succeed quietly. */
export function demoRunScript(ip: string, script: string): { code: number; stdout: string; stderr: string } {
  const m = demoMachine(ip);
  if (!m) return { code: 255, stdout: "", stderr: "demo: no such VM" };
  if (script === VM_INFO_SCRIPT) return { code: 0, stdout: vmInfoText(m), stderr: "" };
  if (script === UPDATE_CHECK_SCRIPT) return { code: 0, stdout: String(m.setupVersion), stderr: "" };
  if (script === IDLE_CHECK_SCRIPT) return { code: 0, stdout: m.busy.join("\n"), stderr: "" };
  if (script === DESKTOP_INFO_SCRIPT) return m.desktop ? { code: 0, stdout: "demo-password", stderr: "" } : { code: 3, stdout: "", stderr: "" };
  return { code: 0, stdout: "", stderr: "" };
}

/** Setup progress on a new demo VM, as the SSH setup check reports it (0 = done, 101 = running). */
export function demoSetupCheck(ip: string): { code: number; stdout: string } {
  const m = demoMachine(ip);
  if (!m) return { code: 255, stdout: "" };
  const elapsed = (Date.now() - m.bootedAt) / 1000;
  if (elapsed >= SETUP_SECONDS) return { code: 0, stdout: "" };
  const phase = SETUP_PHASES[Math.floor((elapsed / SETUP_SECONDS) * SETUP_PHASES.length)]!;
  return { code: 101, stdout: phase };
}

/** Where an interactive SSH session would start: says what would happen and waits for Enter. */
export async function demoInteractive(what: string): Promise<number> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  await rl.question(`\nDemo mode: this would ${what}. There's no real VM here.\nPress Enter to go back. `);
  rl.close();
  return 0;
}

/** Live-looking metrics for a demo VM, every couple of seconds, until stopped. */
export function demoStreamMetrics(
  ip: string,
  onSample: (sample: MetricsSample) => void,
  onStatus: (status: "connecting" | "live" | "reconnecting") => void,
): () => void {
  const m = demoMachine(ip);
  onStatus("connecting");
  if (!m) return () => {};
  let t = 0;
  const wave = (period: number, amount: number) => Math.sin((t / period) * 2 * Math.PI) * amount;
  const jitter = (amount: number) => (Math.random() - 0.5) * 2 * amount;
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

  const emit = (at = Date.now() / 1000) => {
    t++;
    const cpu = clamp(m.cpu + wave(17, m.cpu * 0.4) + jitter(m.cpu * 0.25 + 1), 0.5, 100);
    const busy = cpu / Math.max(m.cpu, 1);
    const processes = [
      m.busy.some((b) => b.startsWith("claude")) && { pid: 2417, command: "claude", cpu: cpu * m.vcpus * 0.55, memBytes: 0.62 * GB },
      m.busy.some((b) => b.startsWith("codex")) && { pid: 3120, command: "codex", cpu: cpu * m.vcpus * 0.5, memBytes: 0.31 * GB },
      m.busy.some((b) => b.includes("browser")) && { pid: 5532, command: "chrome", cpu: cpu * m.vcpus * 0.45, memBytes: 1.1 * GB },
      m.cpu > 10 && { pid: 2588, command: "node", cpu: cpu * m.vcpus * 0.2, memBytes: 0.44 * GB },
      m.cpu > 10 && { pid: 2702, command: "tsserver", cpu: cpu * m.vcpus * 0.08, memBytes: 0.38 * GB },
      { pid: 812, command: "dockerd", cpu: 0.4 + jitter(0.3), memBytes: 0.09 * GB },
      { pid: 1, command: "systemd", cpu: 0.1, memBytes: 0.012 * GB },
      { pid: 655, command: "sshd", cpu: 0.05, memBytes: 0.008 * GB },
    ].filter((p) => p !== false);
    onSample({
      at,
      cpu,
      cores: m.vcpus,
      memUsed: clamp(m.memGb + wave(41, 0.15) + jitter(0.05), 0.3, m.ramGb) * GB,
      memTotal: m.ramGb * GB,
      swapUsed: 0,
      swapTotal: 0,
      load: [(cpu / 100) * m.vcpus, (m.cpu / 100) * m.vcpus * 0.95, (m.cpu / 100) * m.vcpus * 0.9],
      uptimeS: (Date.now() - m.bootedAt) / 1000,
      diskUsed: m.diskGb * GB,
      diskTotal: m.diskTotalGb * GB,
      netRx: clamp(busy * 180_000 + jitter(60_000), 2_000, 5e7),
      netTx: clamp(busy * 45_000 + jitter(20_000), 800, 5e7),
      diskRead: clamp(busy * 30_000 + jitter(20_000), 0, 5e7),
      diskWrite: clamp(busy * 220_000 + jitter(120_000), 0, 5e7),
      processes: processes.sort((a, b) => b.cpu - a.cpu),
    });
    onStatus("live");
  };
  // Start with a history, as if it had been watching for a while.
  const history = 45;
  for (let i = history; i > 0; i--) emit(Date.now() / 1000 - i * METRICS_INTERVAL_S);
  const timer = setInterval(() => emit(), METRICS_INTERVAL_S * 1000);
  return () => clearInterval(timer);
}

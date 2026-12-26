import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createConnection, createServer } from "node:net";
import { join } from "node:path";
import {
  DESKTOP_INFO_SCRIPT,
  DESKTOP_PHONE_OFF_SCRIPT,
  DESKTOP_PHONE_SCRIPT,
  DESKTOP_PORT,
  DESKTOP_UNINSTALL_SCRIPT,
  METRICS_COLLECTOR,
  MetricsParser,
  VM_INFO_SCRIPT,
  parseVmInfo,
  type MetricsSample,
  type VmInfo,
  TAILSCALE_LEAVE_SCRIPT,
  SETUP_VERSION,
  UPDATE_CHECK_SCRIPT,
  parseUpdateCheck,
  updateScript,
  cloneScript,
  desktopInstallScript,
  parseCloneOutput,
  VM_USER,
  keySetupScript,
  tailscaleJoinScript,
  type AgentKeys,
  type CloneResult,
  type RepoRef,
  type Vm,
  assertAgentVm,
  loginUser,
} from "@convoy/core";
import { CONFIG_DIR, configDir } from "./config-dir";
import { DEMO, demoInteractive, demoMachine, demoRunScript, demoSetupCheck, demoStreamMetrics } from "./demo";
import { CLI } from "./install";
import { forgetLogin, loginTurn, loginWorked, noteLogin, onLoginAllowed, refusedLogin } from "./logins";

// VMs get recycled IPs, so keep their host keys out of ~/.ssh/known_hosts.
const KNOWN_HOSTS = join(CONFIG_DIR, "known_hosts");

// `user` is the VM's login: Convoy's agent user, or a server's own (Vm.sshUser).
function sshArgs(ip: string, extra: string[] = [], user: string = VM_USER): string[] {
  configDir();
  return [
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", `UserKnownHostsFile=${KNOWN_HOSTS}`,
    ...extra,
    `${user}@${ip}`,
  ];
}

function run(args: string[], stdio: "inherit" | "ignore"): Promise<number> {
  if (DEMO) return stdio === "inherit" ? demoInteractive("connect to the VM over SSH") : Promise.resolve(0);
  return new Promise((resolve) => {
    spawn("ssh", args, { stdio })
      .on("exit", (code) => resolve(code ?? 1))
      .on("error", () => resolve(1));
  });
}

export function sshCommand(ip: string, user: string = VM_USER): string {
  return `ssh -o UserKnownHostsFile=${KNOWN_HOSTS} ${user}@${ip}`;
}

// Collects a child's output. Waits for "close", which comes after the last of it, but only
// briefly: with ControlPersist a background ssh can hold the pipes open.
function finish(child: ChildProcess): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => (stdout += chunk));
    child.stderr?.on("data", (chunk) => (stderr += chunk));
    const done = (code: number | null) => resolve({ code: code ?? 1, stdout: stdout.trim(), stderr: stderr.trim() });
    child.on("close", done);
    child.on("exit", (code) => setTimeout(done, 500, code).unref());
    child.on("error", (err) => resolve({ code: 1, stdout: "", stderr: err.message }));
  });
}

export async function openShell(ip: string, user: string): Promise<number> {
  const code = await run(sshArgs(ip, [], user), "inherit");
  if (code !== 255 && !DEMO) loginWorked(ip);
  return code;
}

/** The tmux session `t` attaches to; created on first use. */
export const TMUX_SESSION = "agent";

// Attaches to the VM's persistent tmux session, creating it if needed.
// Programs in it keep running after you disconnect (Ctrl+B then D detaches).
export function openTmux(ip: string): Promise<number> {
  return run([...sshArgs(ip, ["-t"]), `tmux new-session -A -s ${TMUX_SESSION}`], "inherit");
}

/** Runs a command on the VM, streaming its output, and returns its exit code (255 if SSH fails). */
export function runCommand(ip: string, command: string, user: string): Promise<number> {
  if (DEMO) {
    console.error(`Demo mode: this would run \`${command}\` on the VM. There's no real VM here.`);
    return Promise.resolve(0);
  }
  return run([...sshArgs(ip, [], user), command], "inherit");
}

export function runRemote(ip: string, command: string): Promise<number> {
  return run([...sshArgs(ip), command], "inherit");
}

// Runs a bash script on the VM, passed on stdin so secrets in it never show up
// in command lines or process listings. `background` is for what runs without the user
// asking: it doesn't connect to a machine that refused our last login (see logins.ts).
export async function runScript(
  ip: string,
  script: string,
  { timeoutMs, background }: { timeoutMs?: number; background?: boolean } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  if (DEMO) return demoRunScript(ip, script);
  if (background) {
    const endTurn = await loginTurn(ip);
    try {
      const refusal = refusedLogin(ip);
      return refusal ? { code: 255, stdout: "", stderr: refusal } : await runScript(ip, script, { timeoutMs });
    } finally {
      endTurn();
    }
  }
  const child = spawn("ssh", [...sshArgs(ip, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]), "bash -s"], {
    stdio: ["pipe", "pipe", "pipe"],
    timeout: timeoutMs,
  });
  child.stdin.on("error", () => {}); // ssh can exit before reading the script
  child.stdin.end(script);
  const result = await finish(child);
  // A local failure (timed out, no ssh) isn't a login either way.
  if (child.exitCode !== null) noteLogin(ip, result.code, result.stderr);
  return result;
}

/**
 * Configures the VM's agent tools with the API keys from .env, signs git in
 * with the GitHub token and sets the commit identity from the token's account
 * (removing it when there's no token).
 */
export async function installKeys(ip: string, keys: AgentKeys): Promise<void> {
  const { code, stderr } = await runScript(ip, keySetupScript(keys), { timeoutMs: 3 * 60_000 });
  if (code !== 0) throw new Error(`couldn't set up keys on the VM: ${stderr.split("\n").at(-1) || `exit ${code}`}`);
}

/** Clones GitHub repos into the VM's home directory, skipping ones already there. */
export async function cloneRepos(ip: string, repos: { repo: RepoRef; dir?: string }[]): Promise<CloneResult[]> {
  if (repos.length === 0) return [];
  const { code, stdout, stderr } = await runScript(ip, cloneScript(repos), { timeoutMs: 15 * 60_000 });
  if (code !== 0) throw new Error(`couldn't clone repos: ${stderr.split("\n").at(-1) || `exit ${code}`}`);
  return parseCloneOutput(stdout);
}

/** Joins the VM to the user's tailnet with the auth key from .env. Returns its tailnet name. */
export async function joinTailnet(ip: string, authKey: string, hostname: string): Promise<string> {
  const { code, stdout, stderr } = await runScript(ip, tailscaleJoinScript(authKey, hostname), { timeoutMs: 5 * 60_000 });
  if (code !== 0) throw new Error(`couldn't join the tailnet: ${stderr.split("\n").at(-1) || `exit ${code}`}`);
  return stdout.split("\n").at(-1) || hostname;
}

/**
 * Signs a VM out of the tailnet before it's deleted, so it doesn't linger in
 * the user's device list. Best effort: never blocks a delete.
 */
export async function leaveTailnet(ip: string): Promise<void> {
  await runScript(ip, TAILSCALE_LEAVE_SCRIPT, { timeoutMs: 20_000 });
}

// Runs a script on the VM in an interactive terminal. The script travels
// base64-encoded in the command line, so it must not contain secrets.
export function runInteractive(ip: string, script: string): Promise<number> {
  const encoded = Buffer.from(script).toString("base64");
  return run([...sshArgs(ip, ["-t"]), `bash -c "$(echo ${encoded} | base64 -d)"`], "inherit");
}

// Tunnels localhost:<localPort> to <remotePort> on the VM until interrupted.
// Nothing is opened on the VM's firewall.
export function forwardPort(ip: string, localPort: number, remotePort: number, user: string): Promise<number> {
  return run(
    [...sshArgs(ip, ["-N", "-o", "ExitOnForwardFailure=yes", "-L", `${localPort}:localhost:${remotePort}`], user)],
    "inherit",
  );
}

/** Installs the desktop on an existing VM, showing the install's progress. */
export function installDesktop(ip: string): Promise<number> {
  if (DEMO) return demoInteractive("install a desktop on the VM");
  return new Promise((resolve) => {
    const child = spawn("ssh", [...sshArgs(ip, ["-o", "BatchMode=yes"]), "sudo bash -s"], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
    child.stdin.end(desktopInstallScript());
  });
}

/** Brings the VM to this Convoy's setup (see vm-updates.ts), showing the update's progress. */
export function updateVm(ip: string): Promise<number> {
  if (DEMO) {
    const machine = demoMachine(ip);
    if (machine) machine.setupVersion = SETUP_VERSION;
    return demoInteractive("bring the VM's setup up to date (it's now marked up to date)");
  }
  return new Promise((resolve) => {
    const child = spawn("ssh", [...sshArgs(ip, ["-o", "BatchMode=yes"]), "sudo bash -s"], {
      stdio: ["pipe", "inherit", "inherit"],
    });
    child.on("exit", (code) => resolve(code ?? 1));
    child.on("error", () => resolve(1));
    child.stdin.end(updateScript());
  });
}

/** The VM's Convoy setup version and whether it needs a reboot. */
export async function checkUpdate(
  ip: string,
  { background = false } = {},
): Promise<{ version: number; rebootRequired: boolean }> {
  const { code, stdout, stderr } = await runScript(ip, UPDATE_CHECK_SCRIPT, { timeoutMs: 20_000, background });
  if (code !== 0) throw new Error(stderr.split("\n").at(-1) || `couldn't reach the VM (exit ${code})`);
  return parseUpdateCheck(stdout);
}

/** Removes the desktop from a VM to free its RAM and disk. */
export async function uninstallDesktop(ip: string): Promise<void> {
  const { code, stderr } = await runScript(ip, DESKTOP_UNINSTALL_SCRIPT, { timeoutMs: 10 * 60_000 });
  if (code === 3) throw new Error("this VM has no desktop");
  if (code !== 0) throw new Error(`couldn't remove the desktop: ${stderr.split("\n").at(-1) || `exit ${code}`}`);
}

/** The VM's desktop password, or null if it has no desktop. */
export async function desktopPassword(ip: string): Promise<string | null> {
  const { code, stdout, stderr } = await runScript(ip, DESKTOP_INFO_SCRIPT, { timeoutMs: 60_000 });
  if (code === 3) return null;
  if (code !== 0 || !stdout) throw new Error(`couldn't read the desktop password: ${stderr || `exit ${code}`}`);
  return stdout;
}

function portIsFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer()
      .once("error", () => resolve(false))
      .once("listening", () => server.close(() => resolve(true)))
      .listen(port, "127.0.0.1");
  });
}

function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: "127.0.0.1" })
      .once("connect", () => (socket.destroy(), resolve(true)))
      .once("error", () => resolve(false));
  });
}

export interface DesktopTunnel {
  url: string;
  /** Resolves when the tunnel ends (closed, or the connection dropped). */
  closed: Promise<void>;
  close(): void;
}

/**
 * Tunnels the VM's desktop to localhost and resolves once it's reachable.
 * Uses the desktop's own port locally when it's free, so the browser
 * remembers the password for it.
 */
export async function openDesktopTunnel(ip: string): Promise<DesktopTunnel> {
  if (DEMO) throw new Error("demo mode has no real desktop to open");
  let port = DESKTOP_PORT;
  while (!(await portIsFree(port))) port++;
  const child: ChildProcess = spawn(
    "ssh",
    sshArgs(ip, ["-N", "-o", "BatchMode=yes", "-o", "ExitOnForwardFailure=yes", "-L", `${port}:127.0.0.1:${DESKTOP_PORT}`]),
    { stdio: "ignore" },
  );
  const closed = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  let exited = false;
  void closed.then(() => (exited = true));
  const deadline = Date.now() + 20_000;
  while (!(await canConnect(port))) {
    if (exited || Date.now() > deadline) {
      child.kill();
      throw new Error("couldn't open an SSH tunnel to the desktop");
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return { url: `http://localhost:${port}`, closed, close: () => child.kill() };
}

/** Serves the desktop to the tailnet over HTTPS and returns its URL. */
export async function serveDesktopToTailnet(ip: string): Promise<string> {
  const { code, stdout, stderr } = await runScript(ip, DESKTOP_PHONE_SCRIPT, { timeoutMs: 90_000 });
  if (code === 0 && stdout) return stdout.split("\n").at(-1)!;
  if (code === 3) throw new Error(`this VM has no desktop. Add one with: ${CLI} desktop <vm> --install`);
  if (code === 4) throw new Error(`this VM isn't on your tailnet. Add it with: ${CLI} tailscale <vm>`);
  if (code === 5) {
    throw new Error(
      "HTTPS is off in your tailnet. Turn on HTTPS Certificates at https://login.tailscale.com/admin/dns, then retry",
    );
  }
  throw new Error(`couldn't serve the desktop to your tailnet: ${stderr.split("\n").at(-1) || `exit ${code}`}`);
}

export async function stopServingDesktop(ip: string): Promise<void> {
  const { code, stderr } = await runScript(ip, DESKTOP_PHONE_OFF_SCRIPT, { timeoutMs: 30_000 });
  if (code !== 0) throw new Error(`couldn't stop serving the desktop: ${stderr || `exit ${code}`}`);
}

type Target = Pick<Vm, "name" | "kind" | "sshUser"> & { publicIp: string };

/** What's on an agent VM: setup state, tool versions, desktop, tailnet, GitHub, repos. */
export async function vmInfo(vm: Target): Promise<VmInfo> {
  assertAgentVm(vm, "reading its setup");
  const { code, stdout, stderr } = await runScript(vm.publicIp, VM_INFO_SCRIPT, { timeoutMs: 30_000, background: true });
  if (code !== 0) throw new Error(stderr.split("\n").at(-1) || `couldn't reach the VM (exit ${code})`);
  return parseVmInfo(stdout);
}

/**
 * Reads what's on a VM now and every intervalMs until stopped. While the VM refuses our login
 * it doesn't connect, and reads again as soon as the user retries.
 */
export function watchVmInfo(
  vm: Target,
  onInfo: (info: VmInfo) => void,
  onError: (message: string) => void,
  intervalMs = 30_000,
): () => void {
  let stopped = false;
  const load = () =>
    vmInfo(vm).then(
      (info) => {
        if (!stopped) onInfo(info);
      },
      (err: Error) => {
        if (!stopped) onError(err.message);
      },
    );
  void load();
  const timer = setInterval(load, intervalMs);
  const unsubscribe = onLoginAllowed(vm.publicIp, load);
  return () => {
    stopped = true;
    clearInterval(timer);
    unsubscribe();
  };
}

/** "refused" means the VM didn't accept our login: nothing more is tried until the user retries. */
export type StreamStatus = { state: "connecting" | "live" | "reconnecting" } | { state: "refused"; error: string };

/**
 * Streams live metrics from the VM over one long-lived SSH connection until stopped,
 * reconnecting with backoff if it drops or isn't up yet. A refused login isn't retried until
 * allowLogin(): each one counts towards a fail2ban block.
 */
export function streamMetrics(
  vm: Target,
  onSample: (sample: MetricsSample) => void,
  onStatus: (status: StreamStatus) => void = () => {},
): () => void {
  const ip = vm.publicIp;
  if (DEMO) return demoStreamMetrics(ip, onSample, (state) => onStatus({ state }));
  let user: string;
  try {
    user = loginUser(vm);
  } catch (err) {
    onStatus({ state: "refused", error: (err as Error).message });
    return () => {};
  }
  let stopped = false;
  let child: ChildProcess | null = null;
  let timer: NodeJS.Timeout | null = null;
  let failures = 0;
  let waiting = false;
  let endTurn = () => {};

  const refuse = (error: string) => {
    waiting = true;
    onStatus({ state: "refused", error });
  };
  const start = async () => {
    if (stopped) return;
    onStatus({ state: failures === 0 ? "connecting" : "reconnecting" });
    endTurn = await loginTurn(ip);
    if (stopped) return endTurn();
    const refusal = refusedLogin(ip);
    if (refusal) {
      endTurn();
      return refuse(refusal);
    }
    const parser = new MetricsParser((sample) => {
      if (stopped) return;
      failures = 0;
      onStatus({ state: "live" });
      onSample(sample);
    });
    const current = spawn("ssh", [...sshArgs(ip, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=10"], user), "sh -s"], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    child = current;
    current.stdout.setEncoding("utf8").on("data", (chunk: string) => parser.feed(chunk));
    current.stdout.once("data", () => {
      loginWorked(ip);
      endTurn();
    });
    let stderr = "";
    current.stderr.on("data", (chunk) => (stderr = (stderr + chunk).slice(-4_000)));
    let ended = false;
    const end = (code: number | null) => {
      if (ended) return;
      ended = true;
      // Noted even if this stream was stopped meanwhile, so the next one doesn't try again.
      const refused = code === 255 ? noteLogin(ip, code, stderr) : null;
      endTurn();
      if (stopped) return;
      if (refused) return refuse(refused);
      failures++;
      timer = setTimeout(start, Math.min(30_000, 1_000 * 2 ** failures));
    };
    // "close" comes after the last of stderr; see finish() for why it isn't waited on for long.
    current.on("close", end);
    current.on("exit", (code) => setTimeout(end, 500, code).unref());
    current.on("error", () => {});
    current.stdin.on("error", () => {}); // ssh can exit before reading the script
    // sh parses the whole loop before running it, so stdin can close now.
    current.stdin.end(METRICS_COLLECTOR);
  };
  const unsubscribe = onLoginAllowed(ip, () => {
    if (!waiting) return;
    waiting = false;
    failures = 0;
    void start();
  });
  void start();

  return () => {
    stopped = true;
    unsubscribe();
    if (timer) clearTimeout(timer);
    child?.kill();
  };
}

/** Opens a URL in the user's browser. Best effort. */
export function openInBrowser(url: string): void {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  spawn(command, [url], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
}

// Trusts bootstrap.sh's markers, not cloud-init's status, which reads "done"
// after a reboot even if setup failed. Exit codes: 0 ready, 1 failed (prints
// the failed step), 100 reboot pending, 101 still running (prints the phase).
const SETUP_CHECK = [
  "state=/var/lib/convoy",
  "case \"$(cloud-init status 2>/dev/null)\" in *running*|*'not started'*)",
  "  if [ -f $state/phase ]; then cat $state/phase; elif [ -f $state/ready ]; then echo 'finishing up'; else echo 'updating packages'; fi",
  "  exit 101;; esac",
  "if [ -f $state/failed ]; then cat $state/failed; exit 1; fi",
  "if [ ! -f $state/ready ]; then echo 'setup did not run'; exit 1; fi",
  "if [ -f /var/run/reboot-required ]; then exit 100; fi",
  "exit 0",
].join("\n");

function capture(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return finish(spawn("ssh", args, { stdio: ["ignore", "pipe", "pipe"] }));
}

// sshd can be up moments before first boot has added the login user, so a few refusals are
// waited out. More would get this address blocked: fail2ban allows 5 in 10 minutes.
const MAX_BOOT_REFUSALS = 4;
const BOOT_REFUSAL_WAIT_MS = 20_000;

function bootRefusals(ip: string, waitMs: number): (code: number, stderr: string) => Promise<void> {
  let count = 0;
  return async (code, stderr) => {
    const refusal = noteLogin(ip, code, stderr);
    if (refusal && ++count >= MAX_BOOT_REFUSALS) throw new Error(`couldn't log in: ${refusal}`);
    await new Promise((resolve) => setTimeout(resolve, refusal ? waitMs : 5_000));
  };
}

// Waits for sshd to come up, then until setup finishes on the VM, including
// the post-setup reboot if there is one. Reports setup's current phase
// ("adding Claude Code", "rebooting") through onPhase.
export async function waitForCloudInit(
  ip: string,
  { timeoutMs = 20 * 60_000, refusalWaitMs = BOOT_REFUSAL_WAIT_MS, onPhase = (_phase: string) => {} } = {},
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  const next = bootRefusals(ip, refusalWaitMs);
  let booted = false;
  while (Date.now() < deadline) {
    const { code, stdout, stderr } = DEMO
      ? { ...demoSetupCheck(ip), stderr: "" }
      : await capture([...sshArgs(ip, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"]), SETUP_CHECK]);
    if (code === 0) return loginWorked(ip);
    // 255 = ssh could not connect (booting or rebooting); 100 = reboot pending.
    if (code === 255) onPhase(booted ? "rebooting" : "booting");
    else if (code === 100) onPhase("rebooting");
    else if (code === 101) onPhase(stdout || "installing tools");
    else {
      throw new Error(
        `setup failed at "${stdout || "unknown step"}"; see /var/log/cloud-init-output.log on the VM`,
      );
    }
    if (code !== 255) booted = true;
    await next(code, stderr);
  }
  throw new Error("timed out waiting for setup to finish");
}

/**
 * Waits for a new server's first boot (see servers.ts): sshd up as its login user and
 * cloud-init done. Servers run no Convoy setup, so there's nothing else to wait for.
 * loginOnly skips cloud-init's status: past first boot the OS is the user's own, and its
 * cloud-init (if any) isn't ours to judge. onPhase is called once, if it isn't up yet.
 */
export async function waitForServerBoot(
  ip: string,
  user: string,
  { timeoutMs = 10 * 60_000, refusalWaitMs = BOOT_REFUSAL_WAIT_MS, loginOnly = false, onPhase = (_phase: string) => {} } = {},
): Promise<void> {
  if (DEMO) return;
  const deadline = Date.now() + timeoutMs;
  const next = bootRefusals(ip, refusalWaitMs);
  let waiting = false;
  let lastError = "";
  while (Date.now() < deadline) {
    // 0 done, 2 done with warnings; 255 means ssh couldn't connect yet.
    const { code, stderr } = await capture([
      ...sshArgs(ip, ["-o", "BatchMode=yes", "-o", "ConnectTimeout=5"], user),
      loginOnly
        ? "exit 0"
        : "command -v cloud-init >/dev/null || exit 0; cloud-init status --wait >/dev/null 2>&1; s=$?; [ $s -eq 2 ] && exit 0; exit $s",
    ]);
    if (code === 0) return loginWorked(ip);
    if (code !== 255) throw new Error(`first boot failed (cloud-init exit ${code}); see /var/log/cloud-init-output.log on the VM`);
    lastError = stderr.split("\n").at(-1)!.trim();
    if (!waiting) onPhase("booting");
    waiting = true;
    await next(code, stderr);
  }
  throw new Error(`timed out waiting for the server to boot${lastError ? ` (last SSH error: ${lastError})` : ""}`);
}

export function forgetHostKey(ip: string): void {
  // The address belongs to another machine now, so what the last one refused doesn't count.
  forgetLogin(ip);
  spawnSync("ssh-keygen", ["-R", ip, "-f", KNOWN_HOSTS], { stdio: "ignore" });
}

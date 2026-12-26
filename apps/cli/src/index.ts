import { Command } from "commander";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { createInterface } from "node:readline/promises";
import {
  ALL_TOOL_IDS,
  DESKTOP_USER,
  Fleet,
  PROVIDERS,
  SIGN_IN_SCRIPT,
  agentKeysFromEnv,
  assertProjectName,
  assertKeysFor,
  missingKey,
  formatCost,
  formatRate,
  hourlyRate,
  monthToDateCost,
  DEFAULT_AUTOSLEEP_MINUTES,
  IDLE_CHECK_MS,
  type FleetSnapshot,
  formatMinutes,
  parseIdleMinutes,
  parseRepo,
  parseToolIds,
  repoSlug,
  SETUP_VERSION,
  updateMessage,
  updateStatus,
  type AgentKeys,
  type Cloud,
  type SignInMode,
  assertAgentVm,
  isServer,
  loginUser,
} from "@convoy/core";
import QRCode from "qrcode";
import { afterSetup } from "./after-setup";
import { AutoSleeper } from "./autosleep";
import { loadAutosleep, loadProjectPrefs, loadProjectRepos, saveAutosleep, saveProjectRepos } from "./prefs";
import {
  checkUpdate,
  cloneRepos,
  desktopPassword,
  forgetHostKey,
  installDesktop,
  openDesktopTunnel,
  openInBrowser,
  serveDesktopToTailnet,
  stopServingDesktop,
  forwardPort,
  installKeys,
  joinTailnet,
  leaveTailnet,
  uninstallDesktop,
  updateVm,
  openShell,
  openTmux,
  runInteractive,
  runCommand,
  runRemote,
  sshCommand,
  waitForCloudInit,
  waitForServerBoot,
} from "./ssh";
import { checkNixosInstall, installNixos } from "./nixos";
import { runTui } from "./tui/run";
import { DEMO, cloudConfig, seedDemoSettings } from "./demo";
import { syncEnvFile } from "./env-file";
import { CLI, ENV_EXAMPLE_PATH, ENV_PATH, FROM_SOURCE, VERSION } from "./install";

// In a checkout, a .env in the current folder wins over the one at the repo root.
// The demo reads no settings, so it can't reach a real cloud.
for (const path of DEMO ? [] : FROM_SOURCE ? [".env", ENV_PATH] : [ENV_PATH]) {
  if (existsSync(path)) {
    process.loadEnvFile(path);
    break;
  }
}

let cachedFleet: Fleet | undefined;
function fleet(): Fleet {
  return (cachedFleet ??= new Fleet(cloudConfig()));
}

// Set by --provider; otherwise PROVIDER from .env, else the first enabled one.
let selectedProvider: string | undefined;
// Set by --project: `create` launches into it and `list` shows only it.
let selectedProject: string | undefined;
function cloud(): Cloud {
  return fleet().cloud(selectedProvider);
}

function expandHome(path: string): string {
  return path.startsWith("~/") ? homedir() + path.slice(1) : path;
}

const defaultSshKey = process.env.SSH_PUBLIC_KEY_PATH ?? "~/.ssh/id_ed25519.pub";

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

// Without a terminal (a script or an AI agent) there's nobody to answer, so fail
// instead of reading nothing and quietly cancelling.
async function confirm(question: string, expected = "y"): Promise<boolean> {
  if (!process.stdin.isTTY) throw new Error(`${question.replace(/:$/, "?")} No terminal to ask in: pass --yes to go ahead.`);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(expected === "y" ? `${question} [y/N] ` : `${question} `);
  rl.close();
  return answer.trim().toLowerCase() === expected;
}

function printJson(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

const JSON_HELP = "print JSON instead of text, for scripts and AI agents";

function parsePort(value: string): number {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid port "${value}"`);
  return port;
}

// `agentOnly` names the action when it only makes sense on agent VMs (not servers).
async function vmIp(idOrName: string, agentOnly?: string): Promise<{ name: string; ip: string; user: string }> {
  const { vm } = await fleet().findVm(idOrName);
  if (agentOnly) assertAgentVm(vm, agentOnly);
  if (!vm.publicIp) throw new Error(`${vm.name} has no public IP yet (status ${vm.status})`);
  return { name: vm.name, ip: vm.publicIp, user: loginUser(vm) };
}

/** Tells the user if a VM needs a Convoy update. Best effort: never fails the command. */
async function printUpdateHint(name: string, ip: string): Promise<void> {
  try {
    const message = updateMessage(name, updateStatus((await checkUpdate(ip)).version));
    if (message) console.log(`${message} Run: ${CLI} update ${name}`);
  } catch {
    // The VM answered setup checks a moment ago; a hint isn't worth an error.
  }
}

if (DEMO) seedDemoSettings();

const program = new Command()
  .name("convoy")
  .description("Launch isolated cloud VMs for running AI agent tools")
  .version(VERSION)
  .option(
    "-p, --provider <name>",
    `cloud to launch on or list regions/sizes for: ${PROVIDERS.map((p) => p.name).join(", ")} (default: PROVIDER in .env)`,
  )
  .option("--project <name>", "project to launch into, or to list")
  .option("--demo", "try Convoy with a pretend cloud and sample VMs: no account needed, nothing is created")
  .hook("preAction", (cmd) => {
    selectedProvider = cmd.opts().provider;
    const project = cmd.opts().project;
    selectedProject = project === undefined ? undefined : assertProjectName(project);
  })
  // No command: open the interactive TUI.
  .action(async () => {
    if (!process.stdin.isTTY || !process.stdout.isTTY) return program.help();
    await runTui(expandHome(defaultSshKey));
  });

program
  .command("init")
  .description(`Create your settings file (${ENV_PATH}), or add new settings to it, keeping yours`)
  .option("--dry-run", "show what would change")
  .action((opts) => {
    for (const line of syncEnvFile(ENV_PATH, ENV_EXAMPLE_PATH, { dryRun: opts.dryRun })) console.log(line);
  });

program
  .command("create")
  .description("Launch a new agent VM and wait until it is ready")
  .option("--name <name>", "VM name (default: convoy-<random>)")
  .option("--region <region>", "region (default from .env)")
  .option("--size <size>", "size / flavor name (default from .env)")
  .option("--image <image>", "image name (default from .env)")
  .option("--ssh-key <path>", "public key to install", defaultSshKey)
  .option("--tools <ids>", `comma-separated tools to install, or "none" (default: all: ${ALL_TOOL_IDS.join(",")})`)
  .option("--api-keys", "set up tools with the API keys in .env (default: sign in yourself with `login`)")
  .option("--tailscale", "put the VM on your tailnet for phone access (joins with TAILSCALE_AUTH_KEY, else `login`)")
  .option("--desktop", "install a Linux desktop you open in a browser (`desktop <vm>`); needs 4 GB+ RAM")
  .option("--snapshot <snapshot>", "launch a copy of a snapshot (id or name, see `snapshots`); tools come from it")
  .option("--server", "a server for your own services instead of an agent VM: no agent setup, never sleeps")
  .option("--ssh-user <name>", "server only: the login user (match an admin in its OS config)", process.env.USER)
  .option("--nixos <flake#host>", "server only: install this NixOS host with nixos-anywhere once it boots (wipes the stock OS)")
  .option("--nixos-extra-files <dir>", "server only: files to copy onto the new NixOS system (e.g. a pre-made SSH host key)")
  .option("--no-wait", "return as soon as the VM is created")
  .option("--json", `${JSON_HELP} (progress goes to stderr)`)
  .action(async (opts) => {
    // With --json, stdout carries only the result; progress goes to stderr.
    const log = opts.json ? console.error : console.log;
    const sshPublicKey = readFileSync(expandHome(opts.sshKey), "utf8");
    const keys = agentKeysFromEnv();
    const mode: SignInMode = opts.apiKeys ? "api-keys" : "subscription";
    if (opts.server || opts.nixos) return createServer(opts, sshPublicKey, log);
    if (opts.nixosExtraFiles) throw new Error("--nixos-extra-files goes with --nixos.");
    if (opts.snapshot) return createFromSnapshot(opts, sshPublicKey, keys, mode, log);
    const tools =
      opts.tools === undefined ? ALL_TOOL_IDS.filter((id) => !missingKey(id, keys, mode))
      : opts.tools === "none" ? []
      : parseToolIds(opts.tools.split(",").map((id: string) => id.trim()).filter(Boolean));
    assertKeysFor(tools, keys, mode);

    const target = cloud();
    const created = await target.vms.launch({
      sshPublicKey,
      tools,
      tailscale: opts.tailscale,
      desktop: opts.desktop,
      project: selectedProject,
      name: opts.name,
      region: opts.region,
      size: opts.size,
      image: opts.image,
    });
    const where = selectedProject ? ` (project ${selectedProject})` : "";
    log(`Created ${created.name} (${created.id}) on ${target.label} in ${created.region}${where}`);
    const result = { name: created.name, id: created.id, provider: target.name, region: created.region, project: selectedProject ?? null };
    if (!opts.wait) return opts.json ? printJson({ ...result, status: "creating", publicIp: null }) : undefined;

    let lastStatus = "";
    const vm = await target.vms.waitForRunning(created.id, {
      onPoll: ({ providerStatus }) => {
        if (providerStatus !== lastStatus) log(`  status: ${providerStatus}`);
        lastStatus = providerStatus;
      },
    });
    log(`  public IP: ${vm.publicIp}`);

    let lastPhase = "";
    await waitForCloudInit(vm.publicIp!, {
      onPhase: (phase) => {
        if (phase !== lastPhase) log(`  ${phase}...`);
        lastPhase = phase;
      },
    });
    const repos = loadProjectRepos(selectedProject ?? null);
    const { tailnetName, cloned, problems } = await afterSetup(vm.publicIp!, {
      name: vm.name,
      mode,
      keys,
      tailscale: Boolean(opts.tailscale),
      repos,
    });
    if (mode === "api-keys" && (keys.anthropic || keys.openai)) log("  agent tools set up with your API keys");
    if (keys.github) log("  git signed in to GitHub with GITHUB_TOKEN");
    for (const c of cloned.filter((c) => c.status !== "fail")) log(`  cloned ${c.repo}${c.status === "skip" ? " (already there)" : ""}`);
    for (const problem of problems) console.warn(`  ✗ ${problem}`);
    log(`Ready. Connect with:\n  ${CLI} ssh ${vm.name}\n  ${sshCommand(vm.publicIp!)}`);
    if (tailnetName) log(`From your phone (Tailscale app + an SSH app):\n  ssh agent@${tailnetName}`);
    if (opts.desktop) log(`Open the desktop with:\n  ${CLI} desktop ${vm.name}${tailnetName ? ` (add --phone for your phone)` : ""}`);
    const signInNeeded = mode === "subscription" || Boolean(opts.tailscale && !keys.tailscale);
    if (opts.json) {
      return printJson({ ...result, status: "ready", publicIp: vm.publicIp, ssh: sshCommand(vm.publicIp!), tailnetName, problems, signInNeeded });
    }
    if (signInNeeded) {
      log(`Sign in ${opts.tailscale && !keys.tailscale ? "agent tools and Tailscale" : "agent tools"} with:\n  ${CLI} login ${vm.name}`);
    }
  });

async function createServer(
  opts: {
    name?: string; region?: string; size?: string; image?: string; sshUser?: string; nixos?: string; nixosExtraFiles?: string;
    tools?: string; apiKeys?: boolean; tailscale?: boolean; desktop?: boolean; snapshot?: string; wait: boolean; json?: boolean;
  },
  sshPublicKey: string,
  log: (...args: unknown[]) => void,
): Promise<void> {
  const agentOnly = (["tools", "apiKeys", "tailscale", "desktop", "snapshot"] as const).filter((o) => opts[o] !== undefined && opts[o] !== false);
  if (agentOnly.length > 0) {
    throw new Error(`${agentOnly.map((o) => `--${o.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())}`).join(", ")} only work for agent VMs, not --server.`);
  }
  if (!opts.sshUser) throw new Error("Pass --ssh-user <name> (the server's login user).");
  if (opts.nixos && !opts.wait) throw new Error("--nixos waits for the server to boot; drop --no-wait.");
  if (opts.nixosExtraFiles && !opts.nixos) throw new Error("--nixos-extra-files goes with --nixos.");
  if (opts.nixos) checkNixosInstall(opts.nixos, opts.nixosExtraFiles);
  const target = cloud();
  const created = await target.vms.launchServer({
    sshPublicKey,
    sshUser: opts.sshUser,
    replaceOs: Boolean(opts.nixos),
    project: selectedProject,
    name: opts.name,
    region: opts.region,
    size: opts.size,
    image: opts.image,
  });
  const where = selectedProject ? ` (project ${selectedProject})` : "";
  log(`Created server ${created.name} (${created.id}) on ${target.label} in ${created.region}${where}`);
  const result = { name: created.name, id: created.id, provider: target.name, region: created.region, project: selectedProject ?? null, kind: "server", sshUser: opts.sshUser };
  if (!opts.wait) return opts.json ? printJson({ ...result, status: "creating", publicIp: null }) : undefined;

  const vm = await target.vms.waitForRunning(created.id);
  forgetHostKey(vm.publicIp!);
  log(`  public IP: ${vm.publicIp}`);
  await waitForServerBoot(vm.publicIp!, opts.sshUser, { onPhase: (phase) => log(`  ${phase}...`) });
  if (opts.nixos) {
    log(`  installing ${opts.nixos} with nixos-anywhere (this wipes the stock OS; about 5 minutes)...`);
    const code = await installNixos({ flake: opts.nixos, sshUser: opts.sshUser, ip: vm.publicIp!, extraFiles: opts.nixosExtraFiles, quietStdout: opts.json });
    // The new system has its own host key.
    forgetHostKey(vm.publicIp!);
    if (code !== 0) {
      throw new Error(`nixos-anywhere failed (exit ${code}). The server still exists; fix the problem and run it again, or: ${CLI} delete ${vm.name}`);
    }
    await waitForServerBoot(vm.publicIp!, opts.sshUser, { loginOnly: true, onPhase: () => log("  rebooting into NixOS...") });
  }
  log(`Ready. Connect with:\n  ${CLI} ssh ${vm.name}\n  ${sshCommand(vm.publicIp!, opts.sshUser)}`);
  if (opts.json) return printJson({ ...result, status: "ready", publicIp: vm.publicIp, ssh: sshCommand(vm.publicIp!, opts.sshUser), nixos: opts.nixos ?? null });
}

async function createFromSnapshot(
  opts: { snapshot: string; name?: string; region?: string; size?: string; wait: boolean; json?: boolean },
  sshPublicKey: string,
  keys: AgentKeys,
  mode: SignInMode,
  log: (...args: unknown[]) => void,
): Promise<void> {
  const { snapshot, cloud: target } = await fleet().findSnapshot(opts.snapshot);
  const project = selectedProject ?? snapshot.project ?? undefined;
  const created = await target.vms.launchFromSnapshot(snapshot, {
    sshPublicKey,
    name: opts.name,
    project,
    region: opts.region,
    size: opts.size,
  });
  log(`Created ${created.name} from ${snapshot.name} on ${target.label} in ${created.region}${project ? ` (project ${project})` : ""}`);
  const result = { name: created.name, id: created.id, provider: target.name, region: created.region, project: project ?? null, snapshot: snapshot.name };
  if (!opts.wait) return opts.json ? printJson({ ...result, status: "creating", publicIp: null }) : undefined;
  const vm = await target.vms.waitForRunning(created.id);
  forgetHostKey(vm.publicIp!);
  log(`  public IP: ${vm.publicIp}`);
  await waitForCloudInit(vm.publicIp!);
  const { tailnetName, cloned, problems } = await afterSetup(vm.publicIp!, {
    name: vm.name,
    mode,
    keys,
    tailscale: "if-installed",
    repos: loadProjectRepos(project ?? null),
  });
  for (const c of cloned.filter((c) => c.status === "ok")) log(`  cloned ${c.repo}`);
  for (const problem of problems) console.warn(`  ✗ ${problem}`);
  if (opts.json) {
    return printJson({ ...result, status: "ready", publicIp: vm.publicIp, ssh: sshCommand(vm.publicIp!), tailnetName, problems, signInNeeded: mode === "subscription" });
  }
  log(`Ready. Connect with:\n  ${CLI} ssh ${vm.name}`);
  if (tailnetName) log(`From your phone: ssh agent@${tailnetName}`);
  await printUpdateHint(vm.name, vm.publicIp!);
}

program
  .command("list")
  .description("List agent VMs")
  .option("--json", JSON_HELP)
  .action(async (opts) => {
    const { vms: all, errors } = await fleet().listVms();
    for (const { provider, message } of errors) console.error(`Couldn't list ${provider} VMs: ${message}`);
    const vms = selectedProject ? all.filter((vm) => vm.project === selectedProject) : all;
    if (opts.json) return printJson(vms.map((vm) => ({ ...vm, hourlyRate: hourlyRate(vm), monthToDateCost: monthToDateCost(vm) })));
    if (vms.length === 0) return console.log(selectedProject ? `No agent VMs in ${selectedProject}.` : "No agent VMs.");
    console.table(
      vms.map((vm) => {
        const rate = hourlyRate(vm);
        const cost = monthToDateCost(vm);
        return {
          name: vm.name,
          kind: vm.kind ?? "agent",
          project: vm.project ?? "",
          provider: vm.provider,
          id: vm.id,
          status: vm.status,
          region: vm.region,
          publicIp: vm.publicIp,
          "$/hr": rate === null ? "" : formatRate(rate),
          "this month (est.)": cost === null ? "" : formatCost(cost),
          createdAt: vm.createdAt,
        };
      }),
    );
  });

program
  .command("ssh <vm> [command...]")
  .description(
    "Open a shell on an agent VM (id or name), or run a command on it: ssh <vm> -- <command>. " +
      "Exits with the command's exit code",
  )
  .option("-t, --tmux", "attach to the VM's persistent tmux session (programs keep running when you disconnect)")
  .action(async (idOrName: string, command: string[], opts) => {
    const { vm } = await fleet().findVm(idOrName);
    if (!vm.publicIp) throw new Error(`${vm.name} has no public IP yet (status ${vm.status})`);
    if (command.length > 0) {
      if (opts.tmux) throw new Error("--tmux attaches to a session; to run a command in tmux, use: ssh <vm> -- tmux new -d '<command>'");
      process.exitCode = await runCommand(vm.publicIp, command.join(" "), loginUser(vm));
      return;
    }
    if (opts.tmux) assertAgentVm(vm, "--tmux");
    process.exitCode = opts.tmux ? await openTmux(vm.publicIp) : await openShell(vm.publicIp, loginUser(vm));
  });

program
  .command("login <vm>")
  .description("Sign in Claude Code and Codex on the VM with your own accounts")
  .action(async (idOrName: string) => {
    const { ip } = await vmIp(idOrName, "signing in agent tools");
    process.exitCode = await runInteractive(ip, SIGN_IN_SCRIPT);
  });

program
  .command("keys <vm>")
  .description("Set up the VM with the API keys, GITHUB_TOKEN and MCP servers in .env (e.g. after changing a key)")
  .action(async (idOrName: string) => {
    const { name, ip } = await vmIp(idOrName, "setting up keys");
    const keys = agentKeysFromEnv();
    await installKeys(ip, keys);
    const done = [
      keys.anthropic || keys.openai ? "agent tools use the API keys from .env" : null,
      keys.github
        ? "git uses GITHUB_TOKEN; commits are by its account's GitHub noreply address"
        : "no GITHUB_TOKEN in .env, so the VM has no commit identity and git won't commit",
      keys.mcp?.length ? `agents have MCP servers ${keys.mcp.map((s) => s.name).join(", ")}` : null,
    ];
    console.log(`On ${name}: ${done.filter(Boolean).join("; ")}.`);
  });

program
  .command("clone <vm> <repo> [dir]")
  .description("Clone a GitHub repo (owner/repo or URL) into the VM's home directory")
  .action(async (idOrName: string, repo: string, dir: string | undefined) => {
    const { name, ip } = await vmIp(idOrName, "cloning repos");
    const [result] = await cloneRepos(ip, [{ repo: parseRepo(repo), dir }]);
    if (result?.status === "ok") return console.log(`Cloned ${result.repo} into ~/${dir ?? parseRepo(repo).name} on ${name}.`);
    if (result?.status === "skip") return console.log(`~/${dir ?? parseRepo(repo).name} already exists on ${name}; left it alone.`);
    const hint = agentKeysFromEnv().github
      ? "Check that GITHUB_TOKEN can read it."
      : `For private repos, add GITHUB_TOKEN to .env and run: ${CLI} keys ${name}`;
    throw new Error(`couldn't clone ${result?.repo ?? repo}: ${result?.reason ?? "unknown error"}. ${hint}`);
  });

program
  .command("repos <project> [action] [repo]")
  .description("List a project's repos, or add/remove one: repos <project> add owner/repo. New VMs in the project clone them")
  .action((project: string, action: string | undefined, repo: string | undefined) => {
    assertProjectName(project);
    const repos = loadProjectRepos(project);
    if (action === undefined) {
      if (repos.length === 0) return console.log(`${project} has no repos. Add one with: ${CLI} repos ${project} add owner/repo`);
      return repos.forEach((r) => console.log(r));
    }
    if (action !== "add" && action !== "remove") throw new Error(`Unknown action "${action}": use add or remove.`);
    if (!repo) throw new Error(`Which repo? ${CLI} repos ${project} ${action} owner/repo`);
    const slug = repoSlug(parseRepo(repo));
    if (action === "add") {
      if (repos.includes(slug)) return console.log(`${slug} is already in ${project}.`);
      saveProjectRepos(project, [...repos, slug]);
      return console.log(`Added ${slug} to ${project}. VMs launched into ${project} will clone it; for existing ones: ${CLI} clone <vm> ${slug}`);
    }
    if (!repos.includes(slug)) throw new Error(`${slug} isn't in ${project}.`);
    saveProjectRepos(project, repos.filter((r) => r !== slug));
    console.log(`Removed ${slug} from ${project}. Existing clones on VMs are left alone.`);
  });

program
  .command("tailscale <vm>")
  .description("Put a VM on your tailnet with TAILSCALE_AUTH_KEY from .env, installing Tailscale if needed")
  .action(async (idOrName: string) => {
    const { name, ip } = await vmIp(idOrName, "`tailscale` (set Tailscale up in its OS config)");
    const authKey = agentKeysFromEnv().tailscale;
    if (!authKey) {
      throw new Error(`No TAILSCALE_AUTH_KEY in .env (see .env.example). Or sign in on the VM: ${CLI} ssh ${name}, then sudo tailscale up --ssh`);
    }
    const tailnetName = await joinTailnet(ip, authKey, name);
    console.log(`${name} is on your tailnet. From your phone (Tailscale app + an SSH app):\n  ssh agent@${tailnetName}`);
  });

program
  .command("desktop <vm>")
  .description("Open the VM's Linux desktop in your browser, over an SSH tunnel")
  .option("--install", "add the desktop to a VM launched without it (takes a few minutes)")
  .option("--uninstall", "remove the desktop to free RAM and disk")
  .option("--phone", "serve the desktop to your tailnet over HTTPS and show a QR code to open it on your phone")
  .option("--phone-off", "stop serving the desktop to your tailnet")
  .option("--no-open", "don't open the browser, just print the address")
  .action(async (idOrName: string, opts) => {
    const { name, ip } = await vmIp(idOrName, "`desktop`");
    if (opts.uninstall) {
      console.log(`Removing the desktop from ${name}...`);
      await uninstallDesktop(ip);
      return console.log(`Removed. Add it back with: ${CLI} desktop ${name} --install`);
    }
    if (opts.install) {
      console.log(`Installing the desktop on ${name}...`);
      const code = await installDesktop(ip);
      if (code !== 0) throw new Error(`desktop install failed (exit ${code})`);
    }
    if (opts.phoneOff) {
      await stopServingDesktop(ip);
      return console.log(`${name}'s desktop is no longer served to your tailnet.`);
    }
    const password = await desktopPassword(ip);
    if (!password) throw new Error(`${name} has no desktop. Add one with: ${CLI} desktop ${name} --install`);
    const login = `  user: ${DESKTOP_USER}\n  password: ${password}`;

    if (opts.phone) {
      const url = await serveDesktopToTailnet(ip);
      console.log(await QRCode.toString(url, { type: "terminal", small: true }));
      console.log(`On your phone (Tailscale app connected), scan the code or open:\n  ${url}\n${login}`);
      console.log(`Only devices on your tailnet can open it. Stop with: ${CLI} desktop ${name} --phone-off`);
      return;
    }

    const tunnel = await openDesktopTunnel(ip);
    console.log(`${name}'s desktop is at ${tunnel.url}\n${login}\nPress Ctrl+C to close the tunnel.`);
    if (opts.open) openInBrowser(tunnel.url);
    process.once("SIGINT", () => tunnel.close());
    await tunnel.closed;
  });

program
  .command("update [vm]")
  .description(
    "Bring a VM's Convoy setup (security baseline, CLIs, agent tools) up to date in place. No VM: show which VMs need it",
  )
  .option("--all", "update every running VM that needs it")
  .option("--force", "run the update even if the VM is up to date (repairs a drifted setup)")
  .option("--reboot", "reboot afterwards if updates need it (stops running programs)")
  .option("--json", `${JSON_HELP} (only when listing which VMs need it)`)
  .action(async (idOrName: string | undefined, opts) => {
    if (opts.json && (idOrName || opts.all)) throw new Error("--json only works for listing: update --json");
    if (idOrName) return void (await updateOne(idOrName, opts));
    const { vms: all, errors } = await fleet().listVms();
    for (const { provider, message } of errors) console.error(`Couldn't list ${provider} VMs: ${message}`);
    // Servers aren't on Convoy's setup; their OS config is deployed by other means.
    const vms = all.filter(
      (vm) => vm.status === "running" && vm.publicIp && !isServer(vm) && (!selectedProject || vm.project === selectedProject),
    );
    if (vms.length === 0) return opts.json ? printJson([]) : console.log("No running agent VMs.");
    const checked = await Promise.all(
      vms.map(async (vm) => {
        try {
          const { version, rebootRequired } = await checkUpdate(vm.publicIp!);
          return { vm, status: updateStatus(version), rebootRequired, error: null };
        } catch (err) {
          return { vm, status: null, rebootRequired: false, error: (err as Error).message };
        }
      }),
    );
    if (opts.json) {
      return printJson(
        checked.map(({ vm, status, rebootRequired, error }) => ({
          name: vm.name,
          version: status?.version ?? null,
          state: status?.state ?? null,
          notes: status?.notes ?? [],
          rebootRequired,
          error,
        })),
      );
    }
    const label = { current: "up to date", available: "update available", security: "SECURITY UPDATE", newer: "newer than this CLI" };
    for (const { vm, status, rebootRequired, error } of checked) {
      const state = status ? `v${status.version} ${label[status.state]}` : `couldn't check: ${error}`;
      console.log(`${vm.name.padEnd(28)} ${state}${rebootRequired ? " · reboot pending" : ""}`);
    }
    const outdated = checked.filter((c) => c.status?.state === "available" || c.status?.state === "security");
    if (outdated.length === 0) return console.log(`All checked VMs are on setup v${SETUP_VERSION} or newer.`);
    const notes = [...new Set(outdated.flatMap((c) => c.status!.notes))];
    console.log(`\nWhat's new:\n${notes.map((n) => `  - ${n}`).join("\n")}`);
    if (!opts.all) return console.log(`\nUpdate one with: ${CLI} update <vm>, or all with: ${CLI} update --all`);
    let failed = 0;
    for (const { vm } of outdated) {
      console.log(`\n== ${vm.name}`);
      if (!(await updateOne(vm.name, opts))) failed++;
    }
    if (failed > 0) {
      console.error(`\n${plural(failed, "update")} failed.`);
      process.exitCode = 1;
    }
  });

async function updateOne(idOrName: string, opts: { force?: boolean; reboot?: boolean }): Promise<boolean> {
  const { name, ip } = await vmIp(idOrName, "`update` (deploy its OS config instead)");
  const before = await checkUpdate(ip);
  const status = updateStatus(before.version);
  if (status.state === "newer") throw new Error(updateMessage(name, status)!);
  if (status.state === "current" && !opts.force) {
    console.log(`${name} is up to date (setup v${status.version}).`);
  } else {
    console.log(`Updating ${name} from setup v${status.version} to v${SETUP_VERSION}. Agents and SSH sessions keep running.`);
    for (const note of status.notes) console.log(`  - ${note}`);
    const code = await updateVm(ip);
    if (code !== 0) {
      console.error(`Update failed on ${name} (exit ${code}). It's safe to run again: ${CLI} update ${name} --force`);
      process.exitCode = 1;
      return false;
    }
    console.log(`${name} is on setup v${SETUP_VERSION}.`);
  }
  const { rebootRequired } = await checkUpdate(ip);
  if (!rebootRequired) return true;
  if (!opts.reboot) {
    console.log(`${name} needs a reboot to finish installing updates. When nothing's running: ${CLI} update ${name} --reboot`);
    return true;
  }
  console.log(`Rebooting ${name}...`);
  await runRemote(ip, "sudo systemctl reboot");
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  await waitForCloudInit(ip);
  console.log(`${name} is back.`);
  return true;
}

program
  .command("sleep <vm>")
  .description("Put a VM to sleep so it costs only storage (DigitalOcean: snapshot + delete; AWS: stop)")
  .option("-y, --yes", "skip confirmation")
  .action(async (idOrName: string, opts) => {
    const { vm, cloud } = await fleet().findVm(idOrName);
    assertAgentVm(vm, "sleep");
    const kind = cloud.vms.provider.sleepKind;
    if (kind === "snapshot") {
      console.warn(
        `${vm.name} will be shut down, snapshotted and deleted until you wake it. Running programs stop, ` +
          "and the snapshot includes everything on the disk, including signed-in credentials.",
      );
    }
    if (!opts.yes && !(await confirm(`Put ${vm.name} to sleep?`))) return console.log("Cancelled.");
    await cloud.vms.sleep(vm, (step) => console.log(`  ${step}...`));
    if (vm.publicIp) forgetHostKey(vm.publicIp);
    console.log(`${vm.name} is asleep. Wake it with: ${CLI} wake ${vm.name}`);
  });

program
  .command("wake <vm>")
  .description("Wake a sleeping VM and wait until it's ready (it gets a new IP)")
  .option("--ssh-key <path>", "public key to install", defaultSshKey)
  .action(async (idOrName: string, opts) => {
    const { vm, cloud } = await fleet().findVm(idOrName);
    const user = loginUser(vm);
    console.log(`Waking ${vm.name}...`);
    const woken = await cloud.vms.wake(vm, readFileSync(expandHome(opts.sshKey), "utf8"));
    forgetHostKey(woken.publicIp!);
    console.log(`  public IP: ${woken.publicIp}`);
    if (vm.kind === "server") await waitForServerBoot(woken.publicIp!, user, { loginOnly: true });
    else await waitForCloudInit(woken.publicIp!);
    console.log(`Ready. Connect with: ${CLI} ssh ${vm.name}`);
    if (vm.kind !== "server") await printUpdateHint(vm.name, woken.publicIp!);
  });

program
  .command("autosleep [vm] [after]")
  .description(
    `Put a VM to sleep after it's idle for a while (e.g. autosleep <vm> 30m; default ${DEFAULT_AUTOSLEEP_MINUTES}m; "off" to stop). ` +
      "Only while the TUI or `autosleep watch` is running. No VM: list settings",
  )
  .action(async (vmArg: string | undefined, after: string | undefined) => {
    if (vmArg === undefined) {
      const settings = Object.entries(loadAutosleep());
      if (settings.length === 0) return console.log(`No VMs auto-sleep. Turn it on with: ${CLI} autosleep <vm> ${DEFAULT_AUTOSLEEP_MINUTES}m`);
      for (const [name, minutes] of settings) console.log(`${name.padEnd(24)} after ${formatMinutes(minutes)} idle`);
      return;
    }
    if (vmArg === "watch") return watchAutosleep();
    const { vm, cloud } = await fleet().findVm(vmArg);
    const minutes = after === undefined ? DEFAULT_AUTOSLEEP_MINUTES : parseIdleMinutes(after);
    if (minutes !== null) assertAgentVm(vm, "auto-sleep");
    if (minutes !== null && !cloud.vms.provider.sleepKind) throw new Error(`Sleep isn't supported on ${cloud.label} yet.`);
    saveAutosleep(vm.name, minutes);
    if (minutes === null) return console.log(`${vm.name} won't auto-sleep.`);
    console.log(
      `${vm.name} sleeps after ${formatMinutes(minutes)} idle: no SSH session, desktop viewer, agent tool, ` +
        `program in tmux or busy CPU. This runs while the TUI is open, or keep \`${CLI} autosleep watch\` running.`,
    );
  });

async function watchAutosleep(): Promise<void> {
  const sleeper = new AutoSleeper(fleet(), (event) => {
    const time = new Date().toLocaleTimeString();
    switch (event.kind) {
      case "busy":
        return console.log(`${time} ${event.vm}: busy (${event.reasons.join(", ")})`);
      case "idle":
        return console.log(`${time} ${event.vm}: idle ${event.idleMinutes}m of ${event.limitMinutes}m`);
      case "sleeping":
        return console.log(`${time} ${event.vm}: idle long enough, putting it to sleep`);
      case "slept":
        return console.log(`${time} ${event.vm}: asleep. Wake it with: ${CLI} wake ${event.vm}`);
      case "error":
        return console.warn(`${time} ${event.vm}: ${event.message}`);
    }
  });
  console.log(`Watching for idle VMs every ${IDLE_CHECK_MS / 60_000} minutes. Press Ctrl+C to stop.`);
  for (;;) {
    const limits = loadAutosleep();
    if (Object.keys(limits).length === 0) console.log(`No VMs have auto-sleep on (${CLI} autosleep <vm> 30m).`);
    else await sleeper.check((await fleet().listVms()).vms, limits);
    await new Promise((resolve) => setTimeout(resolve, IDLE_CHECK_MS));
  }
}

program
  .command("snapshot <vm>")
  .description("Save a copy of a VM's disk to launch new VMs from (create --snapshot); the VM keeps running")
  .option("--live", "don't shut the VM down first (faster, but files being written may be inconsistent)")
  .option("-y, --yes", "skip confirmation")
  .action(async (idOrName: string, opts) => {
    const { vm, cloud } = await fleet().findVm(idOrName);
    assertAgentVm(vm, "snapshotting");
    console.warn(
      (opts.live ? "" : `${vm.name} will be shut down for a few minutes while its disk is copied, then started again. `) +
        "The snapshot includes everything on the disk, including signed-in credentials and API keys; " +
        "anyone with access to your cloud account can launch it. Storage is about $0.06/GB/month.",
    );
    if (!opts.yes && !(await confirm(`Snapshot ${vm.name}?`))) return console.log("Cancelled.");
    const snapshot = await cloud.vms.snapshot(vm, { live: opts.live, onStep: (step) => console.log(`  ${step}...`) });
    if (!opts.live && vm.publicIp) {
      console.log("  waiting for it to come back...");
      await waitForCloudInit(vm.publicIp);
    }
    console.log(`Saved ${snapshot.name} (${snapshot.sizeGb} GB). Launch a copy with:\n  ${CLI} create --snapshot ${snapshot.name}`);
  });

program
  .command("snapshots")
  .description("List saved snapshots")
  .option("--json", JSON_HELP)
  .action(async (opts) => {
    const { snapshots, errors } = await fleet().listSnapshots();
    for (const { provider, message } of errors) console.error(`Couldn't list ${provider} snapshots: ${message}`);
    const shown = selectedProject ? snapshots.filter((s) => s.project === selectedProject || s.untagged) : snapshots;
    if (opts.json) return printJson(shown);
    if (shown.length === 0) return console.log(`No snapshots. Take one with: ${CLI} snapshot <vm>`);
    console.table(
      shown.map((s) => ({
        name: s.name,
        from: s.untagged ? "(untagged)" : (s.sourceVm ?? ""),
        project: s.project ?? "",
        provider: s.provider,
        size: s.size ?? "",
        "data (GB)": s.sizeGb,
        regions: s.regions.join(" "),
        "$/mo": s.monthly === null ? "" : formatCost(s.monthly),
        created: s.createdAt,
      })),
    );
  });

program
  .command("snapshot-delete <snapshot>")
  .description("Delete a saved snapshot (id or name)")
  .option("-y, --yes", "skip confirmation")
  .action(async (idOrName: string, opts) => {
    const { snapshot, cloud } = await fleet().findSnapshot(idOrName);
    if (!opts.yes && !(await confirm(`Delete snapshot ${snapshot.name}?`))) return console.log("Cancelled.");
    await cloud.vms.provider.deleteSnapshot!(snapshot.id);
    console.log(`Deleted ${snapshot.name}.`);
  });

program
  .command("delete <vm>")
  .description("Delete an agent VM (id or name) and the snapshots taken from it")
  .option("-y, --yes", "skip confirmation")
  .option("--keep-snapshots", "delete only the VM, keeping snapshots taken from it")
  .action(async (idOrName: string, opts) => {
    const { vm, cloud } = await fleet().findVm(idOrName);
    let snapshots: FleetSnapshot[] = [];
    if (!opts.keepSnapshots) {
      try {
        snapshots = await fleet().snapshotsOf(vm);
      } catch (err) {
        // Not being able to list snapshots shouldn't keep a billed VM around.
        console.warn(`Couldn't check for ${vm.name}'s snapshots (${(err as Error).message}); deleting only the VM.`);
      }
    }
    if (snapshots.length > 0) {
      console.log(`Its snapshots go too:`);
      for (const s of snapshots) console.log(`  ${s.name} (${s.sizeGb} GB${s.monthly === null ? "" : `, ${formatCost(s.monthly)}/mo`})`);
    }
    if (!opts.yes && !(await confirm(`Delete ${vm.name} (${vm.id}) on ${cloud.label}${snapshots.length > 0 ? ` and ${plural(snapshots.length, "snapshot")}` : ""}?`))) return;
    if (vm.status === "running" && vm.publicIp && !isServer(vm)) await leaveTailnet(vm.publicIp);
    await cloud.vms.provider.deleteVm(vm.id);
    if (vm.publicIp) forgetHostKey(vm.publicIp);
    const failed = await fleet().deleteSnapshots(snapshots);
    for (const { snapshot, message } of failed) console.error(`Couldn't delete snapshot ${snapshot.name}: ${message}`);
    const gone = snapshots.length - failed.length;
    console.log(`Deleted ${vm.name}${gone > 0 ? ` and ${plural(gone, "snapshot")}` : ""}`);
    if (failed.length > 0) process.exitCode = 1;
  });

program
  .command("forward <vm> <port> [localPort]")
  .description("Reach a port on the VM at localhost over SSH, without opening it to the internet")
  .action(async (idOrName: string, port: string, localPort: string | undefined) => {
    const { name, ip, user } = await vmIp(idOrName);
    const remote = parsePort(port);
    const local = localPort ? parsePort(localPort) : remote;
    console.log(`Forwarding http://localhost:${local} -> ${name}:${remote}. Press Ctrl+C to stop.`);
    process.exitCode = await forwardPort(ip, local, remote, user);
  });

program
  .command("expose <vm> <port>")
  .description("Open a TCP port on the VM to the whole internet (prefer `forward`)")
  .option("-y, --yes", "skip confirmation")
  .action(async (idOrName: string, port: string, opts) => {
    const { name, ip } = await vmIp(idOrName, "`expose` (open ports in its OS config)");
    const p = parsePort(port);
    console.warn(
      [
        `WARNING: this makes port ${p} on ${name} (${ip}) reachable by anyone on the internet.`,
        "Automated scanners find open ports within minutes. Only expose services that require",
        "authentication, and close the port again with `convoy unexpose` when done.",
        `If you only need to reach it yourself, use instead:  ${CLI} forward ${name} ${p}`,
        "",
      ].join("\n"),
    );
    if (!opts.yes && !(await confirm(`Type the port number (${p}) to expose it:`, String(p)))) {
      console.log("Cancelled.");
      return;
    }
    process.exitCode = await runRemote(ip, `sudo convoy-firewall expose ${p}`);
  });

program
  .command("unexpose <vm> <port>")
  .description("Close a port opened with `expose`")
  .action(async (idOrName: string, port: string) => {
    const { ip } = await vmIp(idOrName, "`unexpose`");
    process.exitCode = await runRemote(ip, `sudo convoy-firewall unexpose ${parsePort(port)}`);
  });

program
  .command("firewall <vm>")
  .description("Show exposed ports and firewall rules on a VM")
  .action(async (idOrName: string) => {
    const { ip } = await vmIp(idOrName, "`firewall`");
    process.exitCode = await runRemote(ip, "sudo convoy-firewall status");
  });

program
  .command("projects")
  .description("List projects, their VMs and repos")
  .option("--json", JSON_HELP)
  .action(async (opts) => {
    const { vms } = await fleet().listVms();
    const counts = new Map<string, number>();
    for (const name of loadProjectPrefs().projects) counts.set(name, 0);
    for (const vm of vms) counts.set(vm.project ?? "(no project)", (counts.get(vm.project ?? "(no project)") ?? 0) + 1);
    if (opts.json) {
      return printJson(
        [...counts].sort().map(([name, count]) => {
          const project = name === "(no project)" ? null : name;
          return { name: project, vms: count, repos: loadProjectRepos(project) };
        }),
      );
    }
    if (counts.size === 0) return console.log(`No agent VMs. Launch into a project with: ${CLI} --project <name> create`);
    for (const [name, count] of [...counts].sort()) {
      const repos = loadProjectRepos(name === "(no project)" ? null : name);
      const reposText = repos.length > 0 ? `   repos: ${repos.join(", ")}` : "";
      console.log(`${name.padEnd(32)} ${`${count} VM${count === 1 ? "" : "s"}`.padEnd(8)}${reposText}`);
    }
  });

program
  .command("providers")
  .description("Show which cloud providers are set up")
  .option("--json", JSON_HELP)
  .action((opts) => {
    const { clouds, notEnabled, defaultProvider } = fleet().config;
    if (opts.json) {
      return printJson({
        default: defaultProvider ?? null,
        enabled: clouds.map((c) => ({ name: c.name, label: c.label, ...c.defaults })),
        notEnabled: notEnabled.map((c) => ({ name: c.name, label: c.label, setupHint: c.setupHint })),
      });
    }
    for (const c of clouds) {
      const { region, size } = c.defaults;
      console.log(`✓ ${c.label.padEnd(14)} ${c.name === defaultProvider ? "default · " : ""}${region} · ${size}`);
    }
    for (const c of notEnabled) console.log(`  ${c.label.padEnd(14)} not set up: ${c.setupHint}`);
  });

program
  .command("regions")
  .description("List available regions")
  .option("--size <size>", "only regions where this size can be created right now")
  .option("--json", JSON_HELP)
  .action(async (opts) => {
    const regions = (await cloud().vms.provider.listRegions()).filter((r) => !opts.size || r.sizes?.includes(opts.size));
    if (opts.json) return printJson(regions);
    console.table(regions.map(({ slug, name }) => ({ region: slug, name })));
  });

program
  .command("sizes")
  .description("List VM sizes in a region")
  .option("--region <region>", "region (default from .env)")
  .option("--json", JSON_HELP)
  .action(async (opts) => {
    const sizes = (await cloud().vms.provider.listSizes(opts.region)).sort((a, b) => a.vcpus - b.vcpus || a.ramGb - b.ramGb);
    if (opts.json) return printJson(sizes);
    console.table(
      sizes
        .map(({ name, vcpus, ramGb, diskGb, priceMonthly }) => ({
          name,
          vcpus,
          "ram (GB)": ramGb,
          "disk (GB)": diskGb,
          "price/mo": priceMonthly ?? "",
        })),
    );
  });

program
  .command("images")
  .description("List Linux images in a region")
  .option("--region <region>", "region (default from .env)")
  .option("--json", JSON_HELP)
  .action(async (opts) => {
    const images = (await cloud().vms.provider.listImages(opts.region)).sort();
    if (opts.json) return printJson(images);
    for (const name of images) console.log(name);
  });

program.parseAsync().catch((err: Error) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});

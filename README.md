# Convoy

Launch isolated cloud VMs, preloaded with AI agent tools (Claude Code, Codex CLI), with one command.
Supports DigitalOcean and AWS EC2 (untested against a real account yet), side by side. See [PLAN.md](PLAN.md) for where this is going.

> **Early, and looking for feedback.** Convoy is used day to day on DigitalOcean. AWS support is written but hasn't been tried on a real account yet. Expect rough edges and breaking changes. If it's useful to you, or you'd like to help build it, say hello in [Discussions](https://github.com/Status-Labs/convoy/discussions) or open an issue.

![The Convoy TUI: VMs grouped by project, with live metrics for the selected one](docs/images/tui-vms.png)

## Try it without a cloud account

```sh
npx @status-labs/convoy --demo
```

The demo runs the real TUI against a pretend cloud with sample VMs, snapshots and live-looking metrics. Nothing is created, it reads none of your settings, and connecting to a VM just says what would happen. The screenshots here come from it.

## Quick start

Requires Node.js 22+, an SSH key (`~/.ssh/id_ed25519.pub` by default), and a DigitalOcean API token or AWS credentials.

```sh
npm install -g @status-labs/convoy
convoy init   # creates ~/.config/convoy/.env: put your DigitalOcean token in it
convoy        # open the interactive TUI
```

Settings live in `~/.config/convoy/.env`, called `.env` below. After upgrading Convoy, run `convoy init` again: it adds any new settings and keeps yours. To run Convoy from a checkout instead, see [CONTRIBUTING.md](CONTRIBUTING.md).

In the TUI, tabs `1` VMs, `2` Snapshots and `3` Projects (or `tab`) switch views. The VM list is grouped by project, with the selected VM's details, live CPU/memory/disk and snapshots beside it on terminals 100+ columns wide (`i` toggles it, or opens it full screen on narrower ones; `→` opens full details). The bar at the bottom shows only the keys that work for the selected VM, and `?` shows them all. `n` opens the launch form, filled in from last time (saved in `~/.config/convoy/prefs.json`): `⏎` launches, `→` changes the selected row, and pickers filter as you type. `N` launches like last time without the form. On a VM: `enter` connects over SSH (exit the shell to come back), `t` attaches to its tmux session (programs keep running after you detach with Ctrl+B D), `l` signs in the agent tools, `g` opens its desktop, `s` puts it to sleep or wakes it, `a` turns auto-sleep on or off, `b` snapshots it and `d` deletes it along with its snapshots (`k` keeps them). `/` filters by name, `p` switches project, `r` refreshes and `q` quits.

**Details.** `i` (or `→`) on a VM shows its size and cost, installed tool versions, GitHub sign-in, cloned repos, desktop and tailnet status, and live metrics streamed over SSH (nothing is installed on the VM for this): CPU and memory with a 90-second history, disk use and I/O, network, load and the busiest processes.

![A VM's details: setup, tools, GitHub sign-in, repos and live metrics](docs/images/tui-details.png)

**Sleep** a VM you're not using so it costs only storage, and wake it when you need it, with its disk exactly as you left it:
- **DigitalOcean** bills powered-off droplets in full, so sleep shuts the droplet down, snapshots it, and deletes it. Waking creates a new droplet from the snapshot (same name, size, region and project) and deletes the snapshot. A snapshot costs $0.06 per GB of disk in use per month: a VM with ~3 GB in use goes from $24/mo to about $0.16/mo. In testing, sleeping took about 1 minute and waking about 1.5 minutes.
- **AWS** stops the instance: you pay only for its disk (~$3.20/mo for 40 GB) until you start it again.
- Either way the VM gets a new IP when it wakes, and running programs stop.
- **Auto-sleep:** press `a` on a VM (or `convoy autosleep <vm> 30m`) to put it to sleep once it's been idle for 30 minutes: no SSH session, no desktop viewer, no agent tool or program in tmux running, and a quiet CPU. The check runs over SSH from your machine while the TUI is open, or while `convoy autosleep watch` runs (e.g. on a home server); nothing on the VM can sleep it, so no cloud token goes onto VMs. The list shows `zz 30m` on VMs with auto-sleep on.

**Snapshots.** Set a VM up once, press `b` to save a snapshot, then launch copies of it from the Snapshots view (`tab`): each copy is ready in about a minute with the same tools, files and API keys. Copies come up signed out of Claude and ChatGPT plans, which are never copied between machines. DigitalOcean only for now; $0.06 per GB per month. The list also shows `untagged` snapshots named like a Convoy VM (`convoy-…`, or `agent-vm-…` from before the rename), such as ones from older versions, so you can delete them. See [docs/snapshots.md](docs/snapshots.md).

![Saved snapshots, with where they came from and what they cost](docs/images/tui-snapshots.png)

**Updates.** When a new Convoy changes what's on VMs (a security fix to the baseline, a newer Node.js, a new tool version), existing VMs get it without being recreated. The list marks VMs that are behind with `↑ update`, or `↑ security` in red, and the inspector shows what's new. Press `u` on the VM, or run `convoy update <vm>`. The update runs over SSH: it re-applies the security baseline and updates the CLIs and agent tools, while agents and SSH sessions keep running. Nothing reboots unless you ask (`--reboot`). `convoy update` with no VM shows which VMs need it, and `--all` updates them all. See [docs/updates.md](docs/updates.md).

**Projects** group VMs, e.g. one per codebase or client. Press `p` to create or switch projects; new VMs launch into the current one and the list shows only its VMs (or all projects). A project can list GitHub repos (`e` in the project list) that every new VM in it clones. A VM's project is stored as a tag on the VM at the cloud provider (DigitalOcean tag `convoy-project:<name>`, AWS tag `convoy-project`), so it's the same from any machine.

The list shows each VM's hourly rate and its estimated cost so far this month, with totals at the top. Estimates come from list prices and run time: DigitalOcean bills per second (60s minimum, capped at the monthly price), so compute matches the bill; AWS rates come from the AWS Pricing API (needs `pricing:GetProducts`) and include the 40 GB disk and public IPv4 address. Not included: extra bandwidth, snapshots, DigitalOcean backups, and AWS burst-credit charges. DigitalOcean bills stopped VMs in full, which the list flags as `stopped, billed`.

**Signing in agent tools.** At launch, choose *Sign in yourself* to use your Claude or ChatGPT plan (press `l` on the VM when it's ready), or *API keys from .env* for swarms: tools are signed in on boot, and you can launch up to 10 VMs at once. See [docs/agent-credentials.md](docs/agent-credentials.md).

**GitHub.** Every VM has `git`, `gh` and GitLab's `glab`. Put a fine-grained `GITHUB_TOKEN` in `.env` and VMs can clone, pull and push your private repos (in either sign-in mode); commits are by the token's GitHub account, with its private noreply address. `convoy clone <vm> owner/repo` clones one-off. See [docs/github.md](docs/github.md).

**Backups.** Set `DO_BACKUPS=daily` (or `weekly`) in `.env` and new DigitalOcean VMs get DigitalOcean's automatic backups: no credentials on the VM, whole-disk restore. See [docs/backups.md](docs/backups.md).

**MCP servers.** Each `MCP_<NAME>_URL` (and optional `MCP_<NAME>_TOKEN`) in `.env` is added to Claude Code and Codex on every VM, so agents share tools such as a task manager. See [docs/mcp.md](docs/mcp.md).

**Servers.** `convoy create --server` makes a long-lived machine for your own services instead of an agent VM: no agent setup, never sleeps, listed with its cost and metrics like any VM. Add `--nixos .#web1` to install a NixOS host from a flake with nixos-anywhere as soon as it boots. See [docs/servers.md](docs/servers.md).

**From your phone.** Tick *Tailscale* at the tools step (`create --tailscale`) to put the VM on your private Tailscale network. Your phone's SSH app can then connect from anywhere with `ssh agent@<vm-name>`, signed in with your Tailscale account, and no port is opened to the internet. See [docs/phone-access.md](docs/phone-access.md).

**A desktop.** Tick *Desktop* at the tools step (`create --desktop`) for a Linux desktop (XFCE on the VM's Ubuntu 24.04, with Firefox) that you open in a browser: press `g` on the VM, or use `convoy desktop <vm> --phone` for a QR code to open it on your phone over Tailscale. Nothing is opened to the internet. See [docs/desktop.md](docs/desktop.md).

The same actions are available as commands for scripting:

```sh
convoy providers     # which clouds are set up
convoy regions       # check credentials, pick a region
convoy sizes         # VM sizes and prices in the default region
convoy create        # launch a VM and wait for tools to install (--api-keys for API-key sign-in)
convoy create --server --nixos .#web1   # a server for your own services, installed from a NixOS flake
convoy list          # VMs on every enabled cloud
convoy ssh <name>    # --tmux for the persistent tmux session
convoy ssh <name> -- npm test   # run a command; exits with its exit code
convoy login <name>  # sign in agent tools with your own accounts
convoy keys <name>   # re-apply API keys, GITHUB_TOKEN and MCP servers to a VM
convoy clone <name> owner/repo
convoy tailscale <name>  # put an existing VM on your tailnet
convoy desktop <name>    # open the VM's desktop (--install, --uninstall, --phone, --phone-off)
convoy update [name]     # bring a VM's setup up to date (no name: show which need it; --all)
convoy delete <name>

convoy --provider aws create   # launch on a non-default cloud
convoy --project my-app create # launch into a project
convoy --project my-app list   # only that project's VMs
convoy projects                # projects, their VM counts and repos
convoy repos my-app add owner/repo   # new VMs in my-app clone it
convoy sleep <name>            # stop paying for compute until you wake it
convoy wake <name>
convoy autosleep <name> 30m    # sleep after 30 idle minutes ("off" to stop)
convoy autosleep watch         # keep checking without the TUI open
convoy snapshot <name>         # save a copy of the VM's disk
convoy snapshots
convoy create --snapshot <snapshot>   # launch a copy
convoy snapshot-delete <snapshot>
```

**For scripts and AI agents.** List commands and `create` take `--json`, and `sleep`, `snapshot` and `delete` take `--yes` (without a terminal they fail rather than ask). No command takes a secret as an argument: keys stay in your settings file. There's a Claude Code skill that teaches an agent to use Convoy: see [docs/agents.md](docs/agents.md).

## What every VM gets

**Tools (your choice):** Claude Code, Codex CLI, agent-browser (Vercel), OpenCode. The TUI asks when you press `n`; the CLI takes `--tools claude-code,codex` (default: all, or `none`).
Tools are installed for the `agent` user under `~/.local`, so they can update themselves without sudo.

**Security baseline (always):**
- Full package upgrade at first boot, then automatic security updates (`unattended-upgrades`); Convoy's own setup updates with `convoy update`
- SSH: key-only, `agent` user only, no root login, no passwords, limited auth attempts
- Firewall (`ufw`): all inbound traffic denied except SSH
- `fail2ban` bans IPs that repeatedly fail SSH login
- Basic kernel network hardening (no ICMP redirects or source routing, SYN cookies)
- Base toolchain: git, GitHub CLI (`gh`), GitLab CLI (`glab`), Node.js 22, Python 3, build tools, ripgrep, jq, tmux

**Docker never exposes ports by accident.** Docker normally bypasses `ufw` when publishing ports. On these VMs:
- Published ports bind to `127.0.0.1` by default (`/etc/docker/daemon.json`), even if Docker is installed later.
- Firewall rules in Docker's `DOCKER-USER` chain drop inbound connections to containers unless the port was explicitly exposed.

To reach a service on the VM, tunnel it over SSH. Nothing is opened to the internet:

```sh
convoy forward <vm> 3000     # http://localhost:3000 -> port 3000 on the VM
```

If you really need a public port, `expose` asks you to type the port number to confirm, after a warning:

```sh
convoy expose <vm> 8080      # opens 8080 in ufw and for Docker
convoy unexpose <vm> 8080
convoy firewall <vm>         # what's open
```

On the VM itself the same thing is `sudo convoy-firewall status|expose|unexpose <port>`.

More detail, including troubleshooting: [docs/port-forwarding.md](docs/port-forwarding.md).

## Layout

- `packages/core`: provider-independent VM logic, the tool catalog (`src/tools.ts`), the VM setup scripts (`src/vm-setup/`), one module per cloud provider (`src/providers/`; add a provider by writing a `ProviderDefinition` and listing it in `providers/index.ts`), and the VM setup script (cloud-init), shared by the CLI and the future web app
- `apps/cli`: the `convoy` TUI and CLI (Ink + commander)

## Contributing

Contributions are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## License

[Apache-2.0](LICENSE)

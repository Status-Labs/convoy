# Convoy: Plan

> Status: v1 plan. Last updated 2026-12-08.
> The long-term concept lives in [docs/archive/VISION.md](docs/archive/VISION.md). Ignore it for now.

## 1. What we're building

A web app where a user signs up, clicks one button, and gets their own **isolated cloud VM** (DigitalOcean, AWS, more later) with AI agent tools already installed. They connect to it and run agents there without risking their own machine.

That's the whole product for v1. We will add features in later iterations.

### Open source + hosted service
- **Open source:** anyone can deploy it themselves against their own cloud account (their API credentials, their bill).
- **Our hosted cloud:** the same software run by us, so people can just sign up instead of deploying. It has extra features on top (e.g. billing, teams, more sizes and regions, managed images).
- **Rule:** the hosted version is the open source core plus add-ons, not a fork. Anything specific to us (billing, our cloud accounts) stays configuration or a separate module.

### Repository layout
- **Public repo (this one, Apache-2.0):** the full open source product. It must build, run and self-host on its own, with no references to private code.
- **Private company repo:** depends on the public packages and adds:
  - hosted-only features (billing, teams, advanced features)
  - our deployment config and infrastructure
  - anything that touches our cloud accounts or secrets
- **How they connect:** the core exposes a few **extension points** (interfaces/hooks), and the private repo plugs into them. Examples: auth providers, a "can this user launch a VM?" quota check, VM lifecycle events for billing, extra dashboard pages.
- **Add extension points only when the first hosted feature needs one.** Don't design a plugin system up front.
- **Never fork.** Changes the core needs go into the public repo first; the private repo only adds on top.
- **Day-to-day:** the private repo pulls the public one in as a git submodule (fast while both change often). Later it switches to published npm packages with pinned versions.

## 2. The user flow

1. Sign up / log in.
2. Click **"Launch agent VM"**.
3. Wait about a minute while the status goes `provisioning → booting → ready`.
4. Connect to the VM and run `claude`, `codex`, etc.
5. Stop or delete the VM when done.

Goal: from sign-up to a working agent shell in **under 3 minutes**, with no cloud account or setup on the user's side.

## 3. Architecture

```
 CLI ─────────────────┐
                      ▼
 Browser ──► Web app ──► Core library ──► Cloud provider API (DigitalOcean, AWS)
                   │                        │
                   ▼                        ▼
               Database              User VM (one per user)
          (users, vms, status)       cloud-init installs tools,
                   ▲                 then calls back "ready"
                   └────────────────────────┘
```

Four pieces, nothing more:

- **Core library:** all the VM logic (create, check, sleep, update, delete VM; setup scripts). Shared by the CLI and the web app so we write it once. Cloud providers plug in behind one small interface (see 4.2).
- **CLI:** built first, and already a full tool on its own: a TUI plus scriptable commands. Stays the main tool for self-hosters and admins.
- **Web app:** one deployable (UI and API together). Handles auth, shows the dashboard, calls the core library. Not started.
- **Database:** Postgres. Two main tables: `users` and `vms`.

## 4. Components

### 4.1 Accounts
- Email + password, or "Sign in with GitHub" (pick one for v1).
- **Invite-only / allowlist** at first, so we control cost before billing exists.

### 4.2 VM provisioning
- **Multiple providers** behind one `VmProvider` interface (create, get, list, delete, list sizes/images), so an outage or account problem at one provider doesn't block us, and self-hosters can pick theirs.
  - Implemented: **DigitalOcean** (default; REST API with a token), **AWS EC2** (AWS SDK; not yet tried on a real account).
  - **Several at once:** every provider configured in `.env` is enabled. The TUI lists VMs from all of them and the user picks a cloud when launching. One provider failing doesn't hide the others.
  - Each provider is one module exporting a `ProviderDefinition` (name, label, how to tell it's enabled, how to build it from env), registered in `providers/index.ts`.
  - Candidates later: Hetzner Cloud (cheapest), Vultr, Scaleway, OVHcloud.
  - The setup scripts are shared; only the API calls differ per provider.
- The core already supports region and size choice, projects, sleep/wake, auto-sleep, snapshots and DigitalOcean backups. The web app's first release exposes only what it needs.
- **Web app v1:** one region, one size, one Ubuntu LTS image, **one VM per user**.
- Track state in the `vms` table: `provisioning`, `booting`, `ready`, `stopped`, `error`, `deleted`.
- A small background job polls the providers for state changes and cleans up failed VMs.

### 4.3 Preinstalled tools
- Installed at first boot by cloud-init, then kept current by `converge.sh` (see [Keeping VMs up to date](#keeping-vms-up-to-date)).
- **User picks tools** at creation: Claude Code, Codex CLI, agent-browser, OpenCode (catalog in `packages/core/src/tools.ts`). Optional: Tailscale, a browser-viewable desktop.
- Always installed: git, `gh`, `glab`, Node.js, Python, common build tools, tmux.
- Every VM gets the **security baseline**: upgrades + automatic security updates, hardened SSH, ufw (SSH only), fail2ban, and Docker ports closed unless explicitly exposed (see README).
- For the web app: the setup calls back to our API when finished, which flips the VM to `ready`.
- Later, bake a base image so boot is faster.

### 4.4 Connecting to the VM
- **v1: SSH.** The user pastes their public key once; we inject it via cloud-init and show a copy-paste `ssh` command. The CLI also offers Tailscale (e.g. from a phone) and a desktop in the browser over an SSH tunnel.
- Later: an in-browser terminal so there is zero setup at all.

### 4.5 Agent credentials
- **CLI:** the user either signs in to the tools themselves on the VM (`convoy login`), or puts model API keys, a `GITHUB_TOKEN` and MCP server tokens in `.env`, which are copied to VMs over SSH. Never through cloud-init, and never cloud provider tokens. See [docs/agent-credentials.md](docs/agent-credentials.md).
- **Web app v1: we don't touch them.** The user logs in inside the VM (`claude login`, etc.) or sets their own API key. Nothing secret passes through our app.

### 4.6 Isolation and safety
- Each user gets their own VM. No shared private network between user VMs.
- Firewall (security group): inbound SSH only.
- Auto-sleep after N minutes idle, to cap cost (built for the CLI; the web app runs the same check from its backend).
- Admin-level cap on total running VMs.

## 5. Out of scope for the web app v1

Billing, teams, multiple VMs per user, VM sizes, region choice, browser terminal, snapshots, our own model gateway, secrets handling, custom tool selection. Several of these already work in the CLI and core; the web app adds them in later iterations.

## 6. Build order

### Stage 1: CLI (done, still growing)
An interactive TUI (`convoy`) for day-to-day use, plus plain subcommands for scripting. See the README for what it does. Shipped so far: launch on several clouds at once, projects with repos to clone, live metrics, sleep/wake and auto-sleep, snapshots, DigitalOcean backups, sign-in with plans or API keys, GitHub access with a private commit identity, MCP servers from `.env`, Tailscale, a desktop, port forwarding, and updating VMs in place.

Open items from earlier plans live in [docs/plans/](docs/plans/).

### Keeping VMs up to date

A VM used to be set up once, by cloud-init at first boot, with nothing to bring it forward later. Ubuntu's security updates arrive through `unattended-upgrades`, but Convoy's own setup didn't: the SSH config, firewall, AppArmor profile, sysctl, Node, and the npm-installed agent tools.

We tell the user and let them choose when to update. Convoy never changes a running VM on its own, because an agent may be mid-task. How it works for users is in [docs/updates.md](docs/updates.md).

1. [x] **Re-runnable setup.** `bootstrap.sh` does only what a new machine needs (lock root, mark migrations as applied, install the extras picked at launch). Everything else is in `converge.sh`, which is safe to repeat. CI runs the update twice on a fresh Ubuntu runner and fails if the second run changes anything.
2. [x] **Migrations** for what re-running can't express (removing a file, renaming a folder): `vm-setup/migrations/NNNN-<what>.sh`, applied in order, each once. The VM records the last one applied.
3. [x] **Setup versions.** `SETUP_RELEASES` in `vm-updates.ts` lists each change to what's on VMs, with a note and an optional security flag. `converge.sh` writes the version to `/etc/convoy/version`. CI fails a PR that changes VM setup without a new entry.
4. [x] **Telling the user, in the CLI and TUI.** The TUI reads each running VM's version over SSH every 10 minutes. The list shows `↑ update` or a red `↑ security`, and the inspector shows what's new. `convoy update` lists every VM's status. `wake` and `create --snapshot` say when a VM is behind. A VM newer than the CLI is never downgraded.
5. [x] **Updating from the CLI:** `convoy update <vm>`, `--all`, or `u` in the TUI. It sends the CLI's own setup files over SSH and runs `converge.sh`. `--reboot` reboots if updates need it; nothing reboots otherwise.
6. [ ] **Updating on the VM.**
   - Tagged Convoy releases, with each release's setup files as a signed bundle.
   - A daily timer on the VM checks the latest release of the repo it came from (`/etc/convoy/source`, so forks check their own). It only reads; it runs nothing it downloads.
   - The login message shows the new version, its note and the command to run.
   - `sudo convoy-update` downloads the bundle, checks its signature against a public key put on the VM at first boot, and runs the same `converge.sh`.

### Secrets on your machine

Every secret Convoy uses (the cloud token, model API keys, `GITHUB_TOKEN`, MCP tokens) sits in plain text in `~/.config/convoy/.env`, where anything running as the user can read it, an AI agent included. DigitalOcean has no way to log in without a stored key, so the aim is a weak, short-lived key, kept in a store that asks before each use. Details in [docs/plans/secrets.md](docs/plans/secrets.md).

1. [ ] **Scoped, expiring cloud tokens:** document the exact DigitalOcean scopes Convoy needs (checked against a real token) and recommend a 30–90 day expiry and a token just for Convoy.
2. [ ] **Settings from a command:** `<NAME>_CMD` and `SECRETS_CMD` read secrets from a keychain, password manager or cloud secret service, with a recipe per store.
3. [ ] **Keeping agents out:** document sandbox rules that stop local agents reading the settings file and other credentials.
4. [ ] **Warnings:** Convoy warns about secrets written directly in its settings file, and `convoy doctor` checks the token's scopes and expiry.

### Stage 2: web app and backend
1. **Skeleton:** auth, database, empty dashboard.
2. **Launch button:** dashboard calls the same core library the CLI uses; show status.
3. **Ready callback + SSH details:** the user can actually connect.
4. **Stop / delete + idle cleanup job.**
5. **Invite a few users,** watch what breaks, plan iteration 3.

### Stage 3: make it self-hostable
Docs, a sample config and a one-command deploy (e.g. Docker Compose) so others can run it against their own cloud account.

## 7. Decisions to make before building

- [x] **Stack: TypeScript everywhere**, chosen for build speed. One language for the CLI, backend and UI, so the core library is shared directly.
  - Monorepo with pnpm workspaces: `packages/core`, `apps/cli`, `apps/web`
  - Core: the providers' own APIs (DigitalOcean REST, the AWS SDK)
  - CLI: Node + `commander`, TUI with Ink
  - Web: Next.js (UI and API routes in one app)
  - Database: Postgres + Drizzle ORM
  - Auth: Better Auth (supports both email/password and GitHub)
  - **Possible later move to Rust** for the core, CLI and backend. The UI stays TypeScript either way. To keep that cheap, the UI talks to the backend only through a plain JSON API, never through Next.js server actions or shared server code.
- [ ] **Auth method:** email/password or GitHub OAuth.
- [ ] **Provider, region and size** for the web app v1, and the per-VM cost that implies.
- [ ] **Idle policy:** how long before auto-sleep, and sleep vs. delete.
- [ ] **Hosting** for the web app itself.
- [x] **License: Apache-2.0** (see [LICENSE](LICENSE)). Permissive for adoption, with an explicit patent grant. We accept that others could resell it and compete on the hosted features instead. Hosted-only add-ons can stay closed.
- [ ] **Hosted-only features:** which features stay closed or hosted-only vs. go in the open source core.

## 8. Likely next iterations

- In-browser terminal (no SSH key needed)
- Pre-baked images for faster boot
- Tool presets
- Billing and usage limits
- GitHub App for agent git access: one-hour tokens scoped to one repo, replacing the shared token on every VM

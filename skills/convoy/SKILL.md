---
name: convoy
description: Launch, use and clean up isolated cloud VMs with AI agent tools (Claude Code, Codex, OpenCode) preinstalled, using the `convoy` CLI. Use when the user wants work done on a fresh cloud VM, wants several agents running in parallel on separate machines, or asks to create, list, run commands on, update, sleep, snapshot or delete Convoy VMs.
---

# Convoy

`convoy` launches cloud VMs (DigitalOcean today) with agent tools, `git`, `gh` and a security baseline already set up. Run `convoy <command> --help` for every flag. If `convoy` isn't installed: `npm install -g @status-labs/convoy`.

## Rules

- **Secrets stay in the settings file.** Cloud tokens, API keys, `GITHUB_TOKEN` and MCP tokens live in `~/.config/convoy/.env` (`convoy init` creates it). Don't read, print or edit that file. When a key is missing, tell the user which setting to add and let them edit the file themselves.
- **Never put a secret in a command line.** Convoy's commands never need one. Whatever you type, including a command run with `convoy ssh <vm> -- ...`, ends up in shell history, in the VM's process list and in your transcript. To get keys onto a VM, the user adds them to the settings file, then run `convoy keys <vm>`.
- **Pass `--yes` to `sleep`, `snapshot`, `snapshot-delete` and `delete`.** Without a terminal, Convoy fails instead of asking. Pass it only once you're sure the action is what the user wants.
- **VMs cost money by the hour.** Check with the user before creating several VMs or large sizes. When the work is done, `delete` (or `sleep`) the VMs you created, unless the user wants them kept. Never delete a VM you didn't create without asking.
- **Use `--json`** on `list`, `snapshots`, `projects`, `providers`, `regions`, `sizes`, `images`, `update` (listing only) and `create`. It prints one JSON document on stdout; progress and warnings go to stderr.
- **Don't run commands that wait for a person or never exit:**
  - `convoy` with no command (the TUI)
  - `ssh <vm>` without a command
  - `login`
  - `desktop`
  - `forward`
  - `autosleep watch`

  If the user wants one, tell them the command to run themselves.
- **Don't run `expose` unless the user asks for it.** It opens a port to the whole internet.

## What's on a VM

- Ubuntu 24.04. You work as the user `agent` (home `/home/agent`), with passwordless `sudo`.
- The agent tools picked at launch (`claude`, `codex`, `opencode`, `agent-browser`), installed under `~/.local`.
- `git`, `gh`, `glab`, Node.js 22, Python 3, build tools, `ripgrep`, `jq` and `tmux`.
- **Not Docker.** Install it with `sudo` if the task needs it. Its published ports stay closed to the internet anyway.
- A firewall that allows only SSH in. To reach a web server on the VM, the user runs `convoy forward <vm> <port>` on their machine.

## Exit codes

- `0`: success.
- `1`: Convoy failed. The reason is on stderr, after `Error:`.
- `convoy ssh <vm> -- <command>` exits with the command's own exit code, or `255` if SSH couldn't connect.

## Typical session

```sh
convoy providers --json            # which clouds are set up, default region and size
convoy list --json                 # existing VMs
convoy create --api-keys --json --name convoy-fix-login --tools claude-code
convoy clone convoy-fix-login owner/repo
convoy ssh convoy-fix-login -- 'cd ~/repo && npm ci && npm test'
convoy delete convoy-fix-login --yes
```

- `list --json` is an array of VMs. The fields are:
  - `name`, `id`, `status` (`running`, `asleep`, `stopped`, `provisioning` or `error`)
  - `region`, `publicIp` (null while asleep), `project` (null if none)
  - `spec.size`, `spec.vcpus`, `spec.ramGb`
  - `kind` (`server` for servers, absent for agent VMs) and `sshUser` (a server's login user). Agent-only commands such as `login`, `clone` and `update` refuse servers
  - `hourlyRate` and `monthToDateCost` (USD), and `createdAt`

  There's no command for a single VM: filter the list by `name`.
- `create` waits until the VM is ready, which takes a few minutes. Its JSON includes `name`, `publicIp`, `problems` (setup steps that failed) and `signInNeeded`.
- Pass `--api-keys` so the tools use the API keys from the settings file. Without it, the tools need `convoy login`, which needs a person in a browser. If `create` fails because a key is missing, tell the user which key to add.
- `--project <name>` (before or after the command) launches into a project: its VMs clone the project's repos (`convoy repos <project>`), and `list` shows only that project.
- `create --snapshot <name>` launches a copy of a saved snapshot in about a minute (`convoy snapshots --json`).

## Running agents on a VM

A command run with `ssh <vm> --` stops when the SSH connection does. For long work, start it in a detached tmux session on the VM, then check on it later. Give each job its own session name and log, and write the exit code to the log at the end. Otherwise a crashed job looks the same as a finished one:

```sh
convoy ssh convoy-fix-login -- "tmux new -d -s fix-login 'cd ~/repo && claude -p \"Fix the failing login test\" > ~/fix-login.log 2>&1; echo \"exit=\$?\" >> ~/fix-login.log'"

# Is it still running? (The log may not exist until the job first writes to it.)
convoy ssh convoy-fix-login -- 'tmux has-session -t fix-login 2>/dev/null && echo running || echo done'

# Or wait in one call, then show the end of the log:
convoy ssh convoy-fix-login -- 'while tmux has-session -t fix-login 2>/dev/null; do sleep 10; done; tail -n 50 ~/fix-login.log'
```

- **Waiting:** the waiting call holds SSH open the whole time. For jobs longer than your own command timeout, make the one-shot check every minute or so.
- **Session names:** `tmux new` fails if a session with that name already exists.
- **Permissions:** `claude -p` can't stop to ask for permission. For a job that edits files or runs commands, the user may want `--dangerously-skip-permissions` on a throwaway VM. Ask them first.

The user can watch it with `convoy ssh <vm> --tmux`. Commits on the VM are made by the `GITHUB_TOKEN`'s account, and `gh` is signed in with it.

## Other commands

- `update --json`: setup status of the running VMs (sleeping VMs aren't checked).
  - `version` is the VM's Convoy setup version.
  - `state` is one of:
    - `current`
    - `available`: an update is ready
    - `security`: an update with a security fix; tell the user
    - `newer`: the VM is newer than this CLI
  - `notes` says what's new.

  `update <vm>` brings one VM up to date while its programs keep running.
- `sleep <vm> --yes` / `wake <vm>`: stop paying for compute and keep the disk. The VM gets a new IP when it wakes.
- `snapshot <vm> --yes`: save the disk to launch copies from. It includes any credentials on the VM.
- `keys <vm>`: reapply the settings file's keys to a VM, e.g. after the user changes one.
- `firewall <vm>`: show which ports are open.

## Trying it safely

Put `--demo` on any command to use a pretend cloud with sample VMs. Nothing is created and nothing is billed. Each command starts a fresh demo, so a VM created in one command isn't there in the next.

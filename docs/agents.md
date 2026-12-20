# Letting an AI agent use Convoy

An agent such as Claude Code or Codex can drive Convoy from your machine. It can launch VMs, run commands and agents on them, and clean up afterwards. Every action is a plain `convoy` command:

- Commands that list things take `--json`.
- Commands that delete or stop things take `--yes`.
- `convoy ssh <vm> -- <command>` runs a command on a VM and exits with that command's exit code.

## Claude Code skill

[`skills/convoy/SKILL.md`](../skills/convoy/SKILL.md) teaches Claude Code how to use Convoy safely. It covers which commands to run, keeping secrets out of command lines, passing `--yes`, cleaning up VMs, and running long jobs in tmux on the VM. To install it for all your projects:

```sh
mkdir -p ~/.claude/skills/convoy
curl -fsSL https://raw.githubusercontent.com/Status-Labs/convoy/main/skills/convoy/SKILL.md -o ~/.claude/skills/convoy/SKILL.md
```

To install it for one project only, put it in that project's `.claude/skills/convoy/` instead. Other agents can follow the same file: point them at it from your `AGENTS.md`.

## Keeping secrets out of the agent's hands

Your cloud token, API keys, `GITHUB_TOKEN` and MCP tokens stay in your settings file, `~/.config/convoy/.env`, and you edit it yourself. No Convoy command takes a secret as an argument, so keys never end up in shell history, the VM's process list or the agent's transcript:

- `convoy create --api-keys` sets up the agent tools on the VM with the keys from the settings file.
- `convoy keys <vm>` reapplies them after you change one.
- Keys reach VMs over SSH, never through cloud-init. Cloud provider tokens never go to VMs.

The skill tells the agent not to read or print the settings file, and to ask you when a key is missing. An agent running on your machine as you could still open the file, so give it only the keys you're happy for it to use.

## What still needs you

- **Signing in with a Claude or ChatGPT plan** (`convoy login`) happens in your browser. Agents use `--api-keys` instead.
- **Interactive commands**: the TUI (`convoy` with no command), `ssh <vm>` without a command, `desktop`, `forward` and `autosleep watch`. They wait for a person or run until stopped.
- **Costs**: VMs bill by the hour until they're deleted or asleep. The skill tells the agent to check with you before launching several VMs or large sizes.

To try any of this without a cloud account, add `--demo` to a command: `convoy list --demo --json`.

# Security

Convoy creates machines on the internet and puts API keys on them, so security reports matter a lot to us. Thank you for taking the time.

## Reporting a vulnerability

**Please don't open a public issue.** Report it privately on GitHub instead: go to the repo's [Security tab](https://github.com/Status-Labs/convoy/security) and click **Report a vulnerability**. Only the maintainers can see the report.

Include what you can:

- what an attacker could do, and what they need first (network access to a VM, a shell on it, access to your machine)
- steps to reproduce, or a proof of concept
- the commit or version you tested

We'll acknowledge the report within a week, keep you posted while we fix it, and credit you in the fix unless you'd rather we didn't. Convoy is early and has no releases yet, so fixes land on `main`. VMs that are already running get them with `convoy update` (see [docs/updates.md](docs/updates.md)), and fixes that affect security are marked so the CLI flags those VMs in red.

## What's in scope

- **The VM security baseline** in the [README](README.md#what-every-vm-gets): SSH, the firewall, fail2ban, Docker ports, kernel settings, and anything that opens a VM to the network when it shouldn't.
- **Secrets:** model API keys, `GITHUB_TOKEN`, MCP tokens and anything else from `.env` ending up somewhere it shouldn't: in cloud-init or user data, in logs, on a command line, readable by the wrong user, or on a VM that wasn't meant to have it. Cloud provider tokens must never reach a VM at all.
- **The CLI:** shell or command injection through VM names, repo names, project names or other input, and host key checks when connecting to VMs.
- **VM updates:** anything that lets someone other than the user change what `convoy update` runs on a VM.

Out of scope: problems in the agent tools themselves (Claude Code, Codex, OpenCode, agent-browser), in Ubuntu, or at the cloud providers. Please report those to the people who make them. What an agent you run on a VM does with the access you gave it is also out of scope. Isolating that agent from your own machine is what Convoy is for.

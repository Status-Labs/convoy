# Contributing to Convoy

Thanks for your interest! Convoy is early, so feedback is as useful as code: what you'd use it for, what got in your way, which cloud you'd want next. [Discussions](https://github.com/Status-Labs/convoy/discussions) is the place for that.

## Before you start

- **Small fixes** (typos, docs, an obvious bug): open a pull request directly.
- **Anything bigger** (a new feature, a new cloud provider, a change to what's on VMs): open an issue or a discussion first, so we can agree on the approach before you spend time on it.
- **Security problems:** don't open an issue. See [SECURITY.md](SECURITY.md).

[PLAN.md](PLAN.md) says where the project is going. [AGENTS.md](AGENTS.md) has the project's ground rules in a few lines. It's written for coding agents, but people should read it too.

## Setting up

You need Node.js 22+ and pnpm. `corepack enable` installs the pnpm version the repo pins.

```sh
pnpm install
cp .env.example .env   # add a DigitalOcean token, or AWS credentials
pnpm cli               # the TUI
pnpm cli --help        # the commands
```

In a checkout, `pnpm cli` stands in for the `convoy` command used in the docs, settings are in `.env` at the repo root, and `pnpm env:sync` adds new settings from `.env.example` to it. [docs/releasing.md](docs/releasing.md) covers building and publishing the npm package.

Launching a VM costs money with your cloud provider, typically a few cents an hour. Delete VMs when you're done (`d` in the TUI, or `pnpm cli delete <name>`).

## Making a change

- **Keep it simple.** Make the smallest change that solves the problem, and don't add an abstraction until there's a second real use for it.
- **VM logic goes in `packages/core`**, which the CLI and the planned web app share. `apps/cli` only drives it.
- **A new cloud provider is one module** in `packages/core/src/providers/`, registered in `providers/index.ts`. Please say whether you've tested it on a real account.
- **Changing what's on a VM** (`packages/core/src/vm-setup/`, `tools.ts`, the gh/glab installs) needs a new `SETUP_RELEASES` entry in `vm-updates.ts`, and setup must stay safe to run twice. Removing or renaming something on existing VMs needs a migration. CI checks both. See [docs/updates.md](docs/updates.md).
- **Never weaken the security baseline** in the README, and never send secrets through cloud-init or user data. Secrets go to VMs over SSH.
- **Update the docs** (README, `docs/`) when you change how something works.

To try the TUI without a cloud account, run `pnpm cli --demo`: a pretend cloud with sample VMs (`packages/core/src/providers/demo.ts`). If you change how the TUI looks, retake the README screenshots from it with `apps/cli/scripts/screenshots.sh` (needs tmux and Chrome).

Run `pnpm typecheck` and `pnpm test` before opening a pull request. If your change affects VMs, say in the PR how you tested it: which cloud, and whether you tried both a new VM and `convoy update` on an existing one.

## License

Convoy is licensed under [Apache-2.0](LICENSE). By contributing, you agree that your contributions are licensed under it too.

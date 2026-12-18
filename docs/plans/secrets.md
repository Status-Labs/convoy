# Keeping secrets out of plaintext files

> Status: on the roadmap ([PLAN.md](../../PLAN.md), "Secrets on your machine"). Last updated 2026-12-18.
> Builds on [agent-credentials.md](../agent-credentials.md) and [agents.md](../agents.md).

## 1. Goal

Today every secret Convoy uses sits in plaintext in `~/.config/convoy/.env`. These are the cloud token, the model API keys, `GITHUB_TOKEN`, `TAILSCALE_AUTH_KEY` and the MCP tokens. Anything running as the user can read that file without asking, including an AI agent driving Convoy.

Users should be able to keep these secrets in a store they already trust, such as an OS keychain, a password manager or a cloud secret service. Convoy should read them from there when it runs. Nothing should be written to disk, and no secret should ever be typed on a command line.

## 2. What "more secure" means

There are three separate threats, and each fix covers only some of them:

| Threat | Fixed by |
|---|---|
| The file leaks: a backup, synced dotfiles, a stolen disk | Any encrypted store, including the Linux keyring (Secret Service) |
| Something running as the user reads it: a malicious package, a prompt-injected agent | Only a store that asks for approval on each use, such as 1Password with system authentication or a hardware key. The Linux keyring doesn't help: once the user is logged in, any process running as them can read any item over D-Bus without a prompt. A sandbox that blocks the agent from reading the files also helps |
| The token can do too much for too long | Scoped, expiring tokens, whatever the store |

DigitalOcean has no way to log in without a stored key (nothing like AWS SSO's short-lived credentials), so a key always exists somewhere. The aim is to make it weak and short-lived, and keep it in a store that asks before each use.

### Scoped tokens

DigitalOcean tokens can have custom scopes and an expiry date. Convoy's DigitalOcean module uses only these API areas:
- Droplets: create, read, delete, plus actions for power and snapshots.
- Images and snapshots: read and delete.
- Actions: read.
- Tags: create and read, and tagging resources.
- Regions and sizes: read.

The docs should give the exact scope list, checked against a real token, and recommend:
- A token just for Convoy, separate from `doctl`'s.
- An expiry of 30–90 days.

### Keeping agents out

Local agents can be stopped from reading `~/.config/convoy`, `~/.config/doctl`, `~/.aws` and `~/.ssh`, for example with Claude Code's sandbox rules for filesystem reads. Document this in `agents.md`.

### Warnings

- Convoy warns when its settings file contains a secret written out directly instead of as a `_CMD`.
- `convoy doctor` checks the cloud token's scopes and expiry.

## 3. What already works

A real environment variable beats the same setting in `.env`, because `process.loadEnvFile` doesn't overwrite variables that are already set. So a secret manager's runner can pass keys in today:

```sh
op run --env-file=convoy.env -- convoy create --api-keys   # 1Password; convoy.env holds op:// references
doppler run -- convoy
aws-vault exec me -- convoy
```

This needs only docs. The catch is that every command has to be wrapped.

## 4. Plan: settings that come from a command

Any setting can be given as `<NAME>_CMD`: a shell command whose output is the value. This works like git credential helpers.

```sh
# ~/.config/convoy/.env: no secrets in it, just where to get them
DIGITALOCEAN_TOKEN_CMD="security find-generic-password -s convoy-do -w"     # macOS Keychain
ANTHROPIC_API_KEY_CMD="secret-tool lookup service convoy key anthropic"    # Linux keyring (libsecret)
GITHUB_TOKEN_CMD="op read op://Private/convoy/github-token"                 # 1Password
```

`SECRETS_CMD` gets several secrets in one call. The command prints a JSON object of names to values:

```sh
SECRETS_CMD="aws secretsmanager get-secret-value --secret-id convoy --query SecretString --output text"
```

### Rules

1. **Where it happens.** The CLI resolves commands once at startup, right after loading `.env` and before anything reads settings. Core already reads every setting from one environment object, so nothing in core changes.
2. **Precedence:**
   - A variable that's already set in the real environment wins.
   - Next comes the `_CMD` value.
   - Then `SECRETS_CMD`.
   - A plain value in `.env` comes last.

   A `<NAME>` set both directly and with `_CMD` in `.env` is an error.
3. **Output.** Trailing newlines are trimmed. If the command fails, Convoy stops with `Error: ANTHROPIC_API_KEY_CMD failed (exit 1)` plus the command's stderr. The output itself is never printed.
4. **Prompts.** Commands run with the terminal available, so they can show their own prompts, such as Touch ID, a keychain "Allow" or a pinentry. In the TUI they run before Ink starts.
5. **Demo mode.** `--demo` reads no settings, so it runs no commands.
6. **Commands come only from the user's own settings file.** That's `~/.config/convoy/.env`, or in a Convoy checkout its repo-root `.env`. They never come from a `.env` in whatever folder Convoy runs in. Someone else could have written that file, and running commands from it would let them run code on the user's machine.

### Docs

`docs/secrets.md` gives a recipe for each store:
- Store a key, then add the `_CMD` line: macOS Keychain (`security`), Linux keyring (`secret-tool`), 1Password (`op read`), Bitwarden (`bw get`) and `pass`.
- One-call setups with `SECRETS_CMD`: AWS Secrets Manager, GCP Secret Manager, HashiCorp Vault and Doppler.
- The runner approach from section 3.

`.env.example` and `convoy init` point to it. `agents.md` explains why it matters for agents: a keychain or password manager can ask before every read, and a plaintext file can't.

## 5. Limits

- **VMs still hold the keys they work with** (model API keys, `GITHUB_TOKEN`, MCP tokens). They sit in files readable only by the VM's user, because agents there call those APIs. Cloud provider tokens still never go to VMs. This plan only covers the user's machine.
- **Every run asks for approval when the store asks for it.** Keys are resolved at startup, so even `convoy list` gets the cloud token. 1Password and the keychain can remember approval for a while.
- **Cloud secret services need credentials of their own.** AWS SSO or `aws-vault` avoids putting long-lived keys in `~/.aws/credentials`.

## 6. Later, if people want it

- **Lazy loading:** resolve only the settings a command needs, so `convoy list` doesn't ask for API keys. Core would read secrets through a getter instead of the environment object.
- **`convoy init --keychain`:** move secrets from an existing `.env` into the OS keychain, through `security` or `secret-tool` so no native module is needed. Then rewrite those lines as `_CMD` entries and keep a backup.
- **Built-in AWS or GCP clients:** add one only if the command approach proves too awkward. It hasn't so far.

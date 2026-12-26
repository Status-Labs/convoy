# Servers

Besides agent VMs, Convoy can create **servers**: long-lived machines that run your own
services, like a website, an API or a database. Convoy handles the cloud side. It creates the
server, keeps it in its project, shows its cost and live metrics, and deletes it. What runs on
the server comes from the server's own OS config, typically NixOS.

```sh
convoy --project my-app create --server --name web1 --size s-2vcpu-4gb --nixos .#web1
```

This:
1. Creates the VM from the stock Ubuntu image. First boot only adds your login user with
   your SSH key and passwordless sudo, locks root and turns off password logins. There are no
   agent tools and no Convoy setup.
2. Waits until it boots.
3. With `--nixos <flake>#<host>`, installs that NixOS host with
   [nixos-anywhere](https://github.com/nix-community/nixos-anywhere). **This wipes the stock OS.**
   It uses `nixos-anywhere` from your `PATH`, or runs it with Nix, and takes about 5 minutes.

Without `--nixos`, you get an Ubuntu server to set up however you like. First boot also gives it
a firewall (`ufw`: only SSH, HTTP, HTTPS and HTTP/3 get in), `fail2ban`, and Docker ports bound to
localhost by default. With `--nixos`, all of that is up to your NixOS config.

## Options
| Option | What it does |
| --- | --- |
| `--server` | Create a server instead of an agent VM (implied by `--nixos`) |
| `--ssh-user <name>` | The login user, by default your local user name (not `root`). Use the same name as an admin in the server's OS config, so `convoy ssh` works before and after the install |
| `--nixos <flake>#<host>` | Install this NixOS host once the server boots |
| `--nixos-extra-files <dir>` | Copy these files onto the new system. For example, a pre-made `etc/ssh/ssh_host_ed25519_key`, so secrets encrypted for that key (sops-nix, agenix) work on first boot |

`--tools`, `--api-keys`, `--tailscale`, `--desktop` and `--snapshot` are for agent VMs only.

If your NixOS config enables cloud-init (common on DigitalOcean, for the network settings), also set
`services.cloud-init.settings.ssh_deletekeys = false`. Otherwise cloud-init replaces the SSH host
keys on first boot, including any you passed with `--nixos-extra-files`.

## How servers differ from agent VMs
- **They never sleep.** On DigitalOcean, waking makes a new droplet with a new IP, which would
  break DNS. `s`, `a` and `convoy autosleep` refuse them.
- **No Convoy updates.** `convoy update` skips them, because their OS config is deployed by its
  own tools (e.g. `nixos-rebuild`, deploy-rs).
- **Agent-only commands don't apply:** `login`, `keys`, `clone`, `tailscale`, `desktop`,
  `expose`, `firewall`, `ssh --tmux` and `snapshot`. For backups, use `DO_BACKUPS` or the
  server's own backups.
- **These still work:** `ssh` (as `--ssh-user`), `ssh <server> -- <command>`, `forward`,
  `delete`, `list`, costs and live metrics.
- **Refused logins:** if a server or agent VM refuses your login, the dashboard shows the error and
  stops trying until you press `r`. `fail2ban` blocks an address after a few refused logins.
- **Firewall:** on AWS, servers get the `convoy-web` security group (SSH, HTTP, HTTPS and
  HTTP/3) instead of SSH only. On DigitalOcean there's no cloud firewall, only the server's own:
  `ufw` on Ubuntu, or whatever your NixOS config sets (NixOS's firewall is on by default).

Servers are tagged `convoy-kind:server` and `convoy-ssh-user:<name>` (on AWS: `convoy-kind=server`
and `convoy-ssh-user`), so any machine running Convoy sees them the same way. `convoy list --json`
includes `kind` and `sshUser`, which deploy tools can use to look up a server's address by name.

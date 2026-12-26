// Servers: long-lived VMs you run services on (a website, an API, a database), as opposed to
// agent VMs. Convoy creates them and lists them with their cost and metrics; what runs on them
// comes from their own OS config. Typically that's NixOS, installed over the stock image right
// after creation with nixos-anywhere (`convoy create --server --nixos <flake>#<host>`).
//
// So unlike agent VMs, servers:
//   - get only a login user at first boot (plus a firewall and fail2ban, unless NixOS is about
//     to replace the stock OS), no agent tools or Convoy updates;
//   - never sleep (waking makes a new VM with a new IP, which breaks DNS);
//   - are reached as their own user (Vm.sshUser), since the OS config decides who can log in.

import { stringify } from "yaml";
import type { Vm } from "./types";
import { DOCKER_DAEMON, ROOT_LOCK, VM_USER } from "./cloud-init";

export function isServer(vm: Pick<Vm, "kind">): boolean {
  return vm.kind === "server";
}

/** Who to log in as: Convoy's agent user, or a server's own. Never guesses a server's user. */
export function loginUser(vm: Pick<Vm, "kind" | "name" | "sshUser">): string {
  if (!isServer(vm)) return VM_USER;
  if (!vm.sshUser) throw new Error(`${vm.name} is a server with no convoy-ssh-user tag, so Convoy doesn't know who to log in as.`);
  return vm.sshUser;
}

const SSH_USER = /^[a-z_][a-z0-9_-]{0,31}$/;

export function assertSshUser(user: string): void {
  if (user === "root") throw new Error("Servers don't allow root logins: pass --ssh-user <name> with another user.");
  if (!SSH_USER.test(user)) throw new Error(`"${user}" isn't a valid Linux user name (a-z, 0-9, _ and -, up to 32).`);
}

/** Throws a clear error when an agent-only action is tried on a server. */
export function assertAgentVm(vm: Pick<Vm, "kind" | "name">, action: string): void {
  if (isServer(vm)) {
    throw new Error(`${vm.name} is a server: ${action} is only for agent VMs. Its own OS config manages what's on it.`);
  }
}

// cloud-init reports failure if this does (it's the last command), so `create` does too.
const SERVER_BASELINE = [
  "set -e",
  "ufw default deny incoming",
  "ufw default allow outgoing",
  "for p in 22/tcp 80/tcp 443/tcp 443/udp; do ufw allow $p; done",
  "ufw --force enable",
  "systemctl enable --now fail2ban unattended-upgrades",
].join("\n");

/**
 * First boot for a server: just the login user with the SSH key and passwordless sudo
 * (what nixos-anywhere needs), root locked, and no password logins. The user name should
 * match an admin in the server's OS config, so the same `convoy ssh` works before and after.
 *
 * A server that keeps its stock OS also gets the security baseline: ufw (SSH and web only),
 * fail2ban, and Docker ports bound to localhost. `replaceOs` skips it, for a stock OS that's
 * wiped minutes later.
 */
export function buildServerCloudInit(sshPublicKey: string, sshUser: string, { replaceOs = false } = {}): string {
  assertSshUser(sshUser);
  const config = {
    users: [
      {
        name: sshUser,
        groups: ["sudo"],
        shell: "/bin/bash",
        sudo: "ALL=(ALL) NOPASSWD:ALL",
        ssh_authorized_keys: [sshPublicKey.trim()],
      },
    ],
    disable_root: true,
    ssh_pwauth: false,
    ...(replaceOs
      ? { runcmd: [ROOT_LOCK] }
      : {
          package_update: true,
          packages: ["ufw", "fail2ban", "python3-systemd", "unattended-upgrades"],
          write_files: [{ path: "/etc/docker/daemon.json", content: DOCKER_DAEMON, permissions: "0644" }],
          runcmd: [ROOT_LOCK, ["bash", "-c", SERVER_BASELINE]],
        }),
  };
  return `#cloud-config\n${stringify(config, { lineWidth: 0 })}`;
}

export function assertFlakeHost(flake: string): void {
  if (!/#./.test(flake)) throw new Error(`--nixos takes <flake>#<host>, e.g. .#web1 (got "${flake}").`);
}

/** Arguments for nixos-anywhere to install a flake's NixOS host onto a fresh server. */
export function nixosAnywhereArgs(options: {
  flake: string;
  sshUser: string;
  ip: string;
  /** A directory copied onto the new system, e.g. with a pre-made SSH host key. */
  extraFiles?: string;
}): string[] {
  assertFlakeHost(options.flake);
  return [
    "--flake", options.flake,
    "--target-host", `${options.sshUser}@${options.ip}`,
    ...(options.extraFiles ? ["--extra-files", options.extraFiles] : []),
  ];
}

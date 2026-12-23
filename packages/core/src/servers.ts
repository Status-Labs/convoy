// Servers: long-lived VMs you run services on (a website, an API, a database), as opposed to
// agent VMs. Convoy creates them and lists them with their cost and metrics; what runs on them
// comes from their own OS config. Typically that's NixOS, installed over the stock image right
// after creation with nixos-anywhere (`convoy create --server --nixos <flake>#<host>`).
//
// So unlike agent VMs, servers:
//   - get only a login user at first boot, no Convoy setup, tools or updates;
//   - never sleep (waking makes a new VM with a new IP, which breaks DNS);
//   - are reached as their own user (Vm.sshUser), since the OS config decides who can log in.

import { stringify } from "yaml";
import type { Vm } from "./types";

export function isServer(vm: Pick<Vm, "kind">): boolean {
  return vm.kind === "server";
}

const SSH_USER = /^[a-z_][a-z0-9_-]{0,31}$/;

export function assertSshUser(user: string): void {
  if (!SSH_USER.test(user)) throw new Error(`"${user}" isn't a valid Linux user name (a-z, 0-9, _ and -, up to 32).`);
}

/** Throws a clear error when an agent-only action is tried on a server. */
export function assertAgentVm(vm: Pick<Vm, "kind" | "name">, action: string): void {
  if (isServer(vm)) {
    throw new Error(`${vm.name} is a server: ${action} is only for agent VMs. Its own OS config manages what's on it.`);
  }
}

/**
 * First boot for a server: just the login user with the SSH key and passwordless sudo
 * (what nixos-anywhere needs), root locked, and no password logins. The user name should
 * match an admin in the server's OS config, so the same `convoy ssh` works before and after.
 */
export function buildServerCloudInit(sshPublicKey: string, sshUser: string): string {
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
    // DigitalOcean sets an expiring root password; lock root instead.
    runcmd: [["bash", "-c", 'usermod -L root && chage -d "$(date +%F)" -M -1 root']],
  };
  return `#cloud-config\n${stringify(config, { lineWidth: 0 })}`;
}

/** Arguments for nixos-anywhere to install a flake's NixOS host onto a fresh server. */
export function nixosAnywhereArgs(options: {
  flake: string;
  sshUser: string;
  ip: string;
  /** A directory copied onto the new system, e.g. with a pre-made SSH host key. */
  extraFiles?: string;
  /** Known-hosts file to use, so the install doesn't touch ~/.ssh/known_hosts. */
  knownHosts?: string;
}): string[] {
  if (!/#./.test(options.flake)) throw new Error(`--nixos takes <flake>#<host>, e.g. .#web1 (got "${options.flake}").`);
  return [
    "--flake", options.flake,
    "--target-host", `${options.sshUser}@${options.ip}`,
    ...(options.extraFiles ? ["--extra-files", options.extraFiles] : []),
    ...(options.knownHosts
      ? ["--ssh-option", `UserKnownHostsFile=${options.knownHosts}`, "--ssh-option", "StrictHostKeyChecking=accept-new"]
      : []),
  ];
}

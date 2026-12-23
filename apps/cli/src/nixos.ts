import { spawn, spawnSync } from "node:child_process";
import { nixosAnywhereArgs } from "@convoy/core";
import { knownHostsPath } from "./ssh";

/**
 * Installs a NixOS host from a flake onto a fresh server with nixos-anywhere, which wipes its
 * disk. Uses nixos-anywhere from PATH, or runs it with Nix. Output goes to the terminal
 * (stderr when the caller wants stdout for JSON).
 */
export function installNixos(options: { flake: string; sshUser: string; ip: string; extraFiles?: string; quietStdout?: boolean }): Promise<number> {
  const args = nixosAnywhereArgs({ ...options, knownHosts: knownHostsPath() });
  const onPath = spawnSync("sh", ["-c", "command -v nixos-anywhere"], { stdio: "ignore" }).status === 0;
  const [cmd, cmdArgs] = onPath
    ? ["nixos-anywhere", args]
    : ["nix", ["--extra-experimental-features", "nix-command flakes", "run", "github:nix-community/nixos-anywhere", "--", ...args]];
  if (!onPath && spawnSync("sh", ["-c", "command -v nix"], { stdio: "ignore" }).status !== 0) {
    throw new Error("--nixos needs nixos-anywhere or Nix installed (https://nixos.org/download).");
  }
  return new Promise((resolve) => {
    spawn(cmd, cmdArgs, { stdio: ["inherit", options.quietStdout ? process.stderr : "inherit", "inherit"] })
      .on("exit", (code) => resolve(code ?? 1))
      .on("error", () => resolve(1));
  });
}

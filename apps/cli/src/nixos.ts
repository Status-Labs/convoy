import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { assertFlakeHost, nixosAnywhereArgs } from "@convoy/core";
import { DEMO } from "./demo";

const onPath = (command: string) => spawnSync("sh", ["-c", `command -v ${command}`], { stdio: "ignore" }).status === 0;

/** Throws if an install can't start. Call it before creating the server, which is billed. */
export function checkNixosInstall(flake: string, extraFiles?: string): void {
  assertFlakeHost(flake);
  if (extraFiles && !existsSync(extraFiles)) throw new Error(`--nixos-extra-files: no such directory "${extraFiles}".`);
  if (!DEMO && !onPath("nixos-anywhere") && !onPath("nix")) {
    throw new Error("--nixos needs nixos-anywhere or Nix installed (https://nixos.org/download).");
  }
}

/**
 * Installs a NixOS host from a flake onto a fresh server with nixos-anywhere, which wipes its
 * disk. Uses nixos-anywhere from PATH, or runs it with Nix. Output goes to the terminal
 * (stderr when the caller wants stdout for JSON).
 */
export function installNixos(options: { flake: string; sshUser: string; ip: string; extraFiles?: string; quietStdout?: boolean }): Promise<number> {
  if (DEMO) {
    console.error("Demo mode: this would install NixOS on the server. There's no real server here.");
    return Promise.resolve(0);
  }
  const args = nixosAnywhereArgs(options);
  const [cmd, cmdArgs] = onPath("nixos-anywhere")
    ? ["nixos-anywhere", args]
    : ["nix", ["--extra-experimental-features", "nix-command flakes", "run", "github:nix-community/nixos-anywhere", "--", ...args]];
  return new Promise((resolve) => {
    spawn(cmd, cmdArgs, { stdio: ["inherit", options.quietStdout ? process.stderr : "inherit", "inherit"] })
      .on("exit", (code) => resolve(code ?? 1))
      .on("error", () => resolve(1));
  });
}

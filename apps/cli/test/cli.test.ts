import { clearLogins, logins } from "./fake-ssh";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

function convoy(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", "--import", here("cloud-mock.mjs"), here("../src/index.ts"), ...args],
      {
        cwd: here(".."),
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          PROVIDER: "digitalocean",
          DIGITALOCEAN_TOKEN: "fake",
          AWS_ACCESS_KEY_ID: "",
          AWS_SECRET_ACCESS_KEY: "",
          AWS_REGION: "",
          TAILSCALE_AUTH_KEY: "fake",
        },
      },
      (err, stdout, stderr) => resolve({ code: err ? Number(err.code ?? 1) : 0, stdout, stderr }),
    );
  });
}

test("list --json says which VMs are servers and who logs in", async () => {
  const { stdout, stderr } = await convoy("list", "--json");
  const web1 = (JSON.parse(stdout || "[]") as { name: string; kind?: string; sshUser?: string }[]).find((vm) => vm.name === "web1");
  assert.equal(web1?.kind, "server", stderr);
  assert.equal(web1?.sshUser, "ops");
});

const AGENT_ONLY = [
  ["login", "web1"], ["keys", "web1"], ["clone", "web1", "o/r"], ["tailscale", "web1"], ["desktop", "web1"],
  ["desktop", "web1", "--install"], ["desktop", "web1", "--uninstall"], ["desktop", "web1", "--phone"], ["desktop", "web1", "--phone-off"],
  ["update", "web1"], ["update", "web1", "--force"], ["ssh", "web1", "--tmux"], ["expose", "web1", "80", "--yes"],
  ["unexpose", "web1", "80"], ["firewall", "web1"], ["sleep", "web1", "--yes"], ["snapshot", "web1", "--yes"], ["autosleep", "web1", "30m"],
];

test("agent-only commands refuse servers without connecting", async () => {
  clearLogins();
  for (let i = 0; i < AGENT_ONLY.length; i += 4) {
    await Promise.all(
      AGENT_ONLY.slice(i, i + 4).map(async (args) => {
        const { code, stderr } = await convoy(...args);
        assert.equal(code, 1, args.join(" "));
        assert.match(stderr, /web1 is a server: .* only for agent VMs/, args.join(" "));
      }),
    );
  }
  assert.deepEqual(logins(), []);
});

test("ssh and forward log in to a server as its own user, or not at all", async () => {
  clearLogins();
  await convoy("ssh", "web1");
  await convoy("ssh", "web1", "--", "uptime");
  await convoy("forward", "web1", "8080");
  assert.deepEqual(logins(), Array(3).fill("ops@10.1.0.1"));
  clearLogins();
  for (const args of [["ssh", "untagged1"], ["ssh", "untagged1", "--", "uptime"], ["forward", "untagged1", "8080"]]) {
    assert.match((await convoy(...args)).stderr, /no convoy-ssh-user tag/);
  }
  assert.deepEqual(logins(), []);
});

test("update without a VM checks only agent VMs", async () => {
  clearLogins();
  await convoy("update", "--json");
  assert.deepEqual(logins(), ["agent@10.1.0.3"]);
});

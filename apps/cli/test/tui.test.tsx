import { REPLIES, clearLogins, logins, sleep, sshReplies, until } from "./fake-ssh";
import assert from "node:assert/strict";
import { PassThrough, Writable } from "node:stream";
import { afterEach, beforeEach, test } from "node:test";
import { render } from "ink";
import type { Fleet, FleetVm } from "@convoy/core";
import { App } from "../src/tui/app";
import { forgetLogin } from "../src/logins";

const SERVER_IP = "10.2.0.1";
const AGENT_IP = "10.2.0.2";
const base = {
  provider: "digitalocean", status: "running", providerStatus: "active", region: "nyc3", project: null,
  spec: { size: "s-1vcpu-2gb" },
} as unknown as FleetVm;
// The newest is listed, and so selected, first.
const web1: FleetVm = { ...base, id: "1", name: "web1", kind: "server", sshUser: "ops", publicIp: SERVER_IP, createdAt: "2026-01-02T00:00:00Z" };
const vm1: FleetVm = { ...base, id: "2", name: "vm1", publicIp: AGENT_IP, createdAt: "2026-01-01T00:00:00Z" };

let close = () => {};
beforeEach(() => {
  clearLogins();
  forgetLogin(SERVER_IP);
  forgetLogin(AGENT_IP);
});
afterEach(() => close());

function dashboard(vms: FleetVm[]) {
  let frame = "";
  const stdout = Object.assign(new Writable({ write: (chunk, _enc, done) => ((frame = String(chunk).trim() ? String(chunk) : frame), done()) }), {
    columns: 160, rows: 40, isTTY: true,
  });
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const provider = { sleepKind: "snapshot", snapshotVm: async () => {} };
  const fleet = {
    clouds: [{ name: "digitalocean", label: "DigitalOcean" }],
    listVms: async () => ({ vms: [...vms], errors: [] }),
    listSnapshots: async () => ({ snapshots: [], errors: [] }),
    cloud: () => ({ vms: { provider } }),
  } as unknown as Fleet;
  const app = render(
    <App fleet={fleet} launchPrefs={{} as never} sshKeyPath="/nonexistent" keys={{} as never} projects={{ projects: [], current: null }} />,
    { stdout: stdout as never, stdin: stdin as never, debug: true, patchConsole: false, exitOnCtrlC: false },
  );
  close = () => app.unmount();
  return {
    screen: () => frame.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").replace(/\s+/g, " "),
    press: (key: string) => stdin.write(key),
  };
}

test("a server's keys never log in as the agent user", async () => {
  sshReplies("exec sh");
  const { screen, press } = dashboard([web1]);
  await until("live metrics", () => logins().length === 1 && /CPU .*%/.test(screen()));
  for (const key of ["t", "l", "g", "u", "b", "a", "s"]) {
    press(key);
    await until(`${key} refused`, () => /web1 is a server/.test(screen()));
    press("\x1b");
    await until("message cleared", () => !/web1 is a server/.test(screen()));
  }
  press("\x1b[C"); // full details
  await until("details", () => /← web1/.test(screen()));
  for (const key of ["t", "l", "g"]) {
    press(key);
    await sleep(200);
  }
  assert.match(screen(), /web1 is a server/);
  assert.deepEqual([...new Set(logins())], [`ops@${SERVER_IP}`]);
});

test("a refused login is shown and not retried until r", async () => {
  sshReplies(REPLIES.denied);
  const { screen, press } = dashboard([web1]);
  await until("the error", () => /Can't log in/.test(screen()));
  press("\x1b[C");
  await until("the error in details", () => /← web1 .*Permission denied .*Press r to retry/.test(screen()));
  await sleep(2_500);
  assert.equal(logins().length, 1);
  sshReplies("exec sh");
  press("r");
  await until("live metrics", () => /CPU .*%/.test(screen()) && !/Permission denied/.test(screen()));
  assert.deepEqual(logins(), Array(2).fill(`ops@${SERVER_IP}`));
});

test("a refusing agent VM gets one login, though the list refreshes", async () => {
  sshReplies(REPLIES.denied);
  const { screen } = dashboard([vm1]);
  await until("the error", () => /Can't log in/.test(screen()));
  await sleep(11_000); // past a refresh, which checks the setup version again
  assert.deepEqual(logins(), [`agent@${AGENT_IP}`]);
});

test("moving between a server and an agent VM uses each one's own user", async () => {
  sshReplies("exec sh");
  const { press } = dashboard([web1, vm1]);
  for (let i = 0; i < 3; i++) {
    await sleep(700);
    press("j");
    await sleep(700);
    press("k");
  }
  await sleep(500);
  assert.deepEqual([...new Set(logins())].sort(), [`agent@${AGENT_IP}`, `ops@${SERVER_IP}`]);
});

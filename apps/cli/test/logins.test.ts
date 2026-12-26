import { REPLIES, clearLogins, logins, sleep, sshReplies, until } from "./fake-ssh";
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { FleetVm } from "@convoy/core";
import { AutoSleeper } from "../src/autosleep";
import { allowLogin, loginRefusal } from "../src/logins";
import {
  checkUpdate,
  forgetHostKey,
  runScript,
  streamMetrics,
  vmInfo,
  waitForCloudInit,
  waitForServerBoot,
  watchVmInfo,
  type StreamStatus,
} from "../src/ssh";

const agent = (publicIp: string) => ({ name: "vm1", publicIp });
const server = (publicIp: string, sshUser?: string) => ({ name: "web1", kind: "server" as const, sshUser, publicIp });
const states = (seen: StreamStatus[]) => seen.map((s) => s.state);

beforeEach(clearLogins);

test("only ssh's own refusal counts as a refused login", () => {
  assert.match(loginRefusal(255, "Warning: x\na@b: Permission denied (publickey).")!, /^a@b: Permission denied/);
  assert.ok(loginRefusal(255, "Received disconnect from b port 22:2: Too many authentication failures"));
  assert.equal(loginRefusal(1, "a@b: Permission denied (publickey)."), null);
  assert.equal(loginRefusal(255, "cat: /etc/shadow: Permission denied"), null);
  assert.equal(loginRefusal(255, "ssh: connect to host b port 22: Connection refused"), null);
});

test("metrics stop at a refused login, say why, and try again when the user retries", async () => {
  sshReplies(REPLIES.denied);
  const seen: StreamStatus[] = [];
  const stop = streamMetrics(server("10.0.0.1", "ops"), () => {}, (s) => seen.push(s));
  await until("refused", () => seen.at(-1)?.state === "refused");
  assert.match((seen.at(-1) as { error: string }).error, /Permission denied \(publickey\)/);
  await sleep(2_500); // the first reconnect would be after 2s
  assert.deepEqual(logins(), ["ops@10.0.0.1"]);

  // Selecting the VM again isn't a retry.
  const again: StreamStatus[] = [];
  const stopAgain = streamMetrics(server("10.0.0.1", "ops"), () => {}, (s) => again.push(s));
  await until("refused again", () => again.at(-1)?.state === "refused");
  stopAgain();
  assert.equal(logins().length, 1);

  sshReplies("exec sh"); // runs the real collector here
  allowLogin("10.0.0.1");
  await until("live", () => seen.at(-1)?.state === "live");
  assert.equal(logins().length, 2);
  stop();
});

test("metrics keep retrying a VM that's still booting, and after a dropped connection", async () => {
  sshReplies(REPLIES.refused);
  const seen: StreamStatus[] = [];
  const stop = streamMetrics(server("10.0.0.2", "ops"), () => {}, (s) => seen.push(s));
  await until("a retry", () => logins().length === 2);
  sshReplies(`echo "@hz 100 1"; echo "Connection reset by peer" >&2; exit 255`);
  await until("two more", () => logins().length >= 4, 20_000);
  stop();
  assert.ok(!states(seen).includes("refused"));
});

test("a server's login user is never guessed", async () => {
  const seen: StreamStatus[] = [];
  streamMetrics(server("10.0.0.3"), () => {}, (s) => seen.push(s))();
  assert.match((seen[0] as { error: string }).error, /no convoy-ssh-user tag/);
  await assert.rejects(vmInfo(server("10.0.0.3", "ops")), /is a server/);
  assert.deepEqual(logins(), []);
});

test("everything in the background shares one refusal, even when started together", async () => {
  sshReplies(REPLIES.denied);
  const vm = agent("10.0.0.4");
  const seen: StreamStatus[] = [];
  const errors: string[] = [];
  const stopStream = streamMetrics(vm, () => {}, (s) => seen.push(s));
  const stopInfo = watchVmInfo(vm, () => assert.fail("no info expected"), (e) => errors.push(e), 100);
  await assert.rejects(checkUpdate(vm.publicIp, { background: true }), /Permission denied/);
  await until("several polls", () => errors.length > 3);
  const sleeper = new AutoSleeper(null as never, () => {});
  await sleeper.check([{ ...vm, status: "running" } as FleetVm], { vm1: 30 });
  assert.deepEqual(logins(), ["agent@10.0.0.4"]);

  // One retry is one more login, not one for each of them.
  allowLogin();
  await until("refused again", () => logins().length === 2 && seen.at(-1)?.state === "refused");
  await sleep(500);
  assert.equal(logins().length, 2);
  stopStream();
  stopInfo();
});

test("info polling goes on once a login works, or the address is another machine's", async () => {
  sshReplies(REPLIES.denied);
  const vm = agent("10.0.0.5");
  let infos = 0;
  let errors = 0;
  const stop = watchVmInfo(vm, () => infos++, () => errors++, 60_000);
  await until("refused", () => errors === 1);
  sshReplies(REPLIES.ok);
  await runScript(vm.publicIp, "true"); // something the user asked for
  await until("info", () => infos === 1);
  sshReplies(REPLIES.denied);
  await assert.rejects(vmInfo(vm));
  sshReplies(REPLIES.ok);
  forgetHostKey(vm.publicIp);
  await until("info again", () => infos === 2);
  stop();
});

test("info polling keeps retrying a VM that can't be reached yet", async () => {
  sshReplies(REPLIES.refused);
  let errors = 0;
  const stop = watchVmInfo(agent("10.0.0.6"), () => {}, () => errors++, 100);
  await until("retries", () => errors >= 3);
  stop();
  assert.ok(logins().length >= 3);
});

test("waiting for a boot gives up after a few refused logins, below fail2ban's limit", async () => {
  sshReplies(REPLIES.denied);
  await assert.rejects(waitForServerBoot("10.0.0.7", "ops", { refusalWaitMs: 10 }), /couldn't log in: .*Permission denied/);
  await assert.rejects(waitForCloudInit("10.0.0.8", { refusalWaitMs: 10 }), /couldn't log in: .*Permission denied/);
  assert.equal(logins().filter((l) => l === "ops@10.0.0.7").length, 4);
  assert.equal(logins().filter((l) => l === "agent@10.0.0.8").length, 4);
});

test("waiting for a boot survives a refusal before the login user exists", async () => {
  sshReplies(REPLIES.denied);
  const booted = waitForServerBoot("10.0.0.9", "ops", { refusalWaitMs: 300 });
  await until("a refusal", () => logins().length === 1);
  sshReplies(REPLIES.ok);
  await booted;
});

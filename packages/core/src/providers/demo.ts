// A pretend cloud for `convoy --demo`: sample VMs, snapshots and projects in
// memory, so people can try Convoy (and we can take screenshots) without a
// cloud account. Nothing here talks to the network. It isn't in PROVIDERS, so
// it can't be turned on from .env by accident.
//
// Each VM also has a pretend machine behind its IP (demoMachine), which the
// CLI answers SSH calls from: tool versions, live metrics, setup progress.

import type { Config } from "../config";
import { SETUP_VERSION } from "../vm-updates";
import type { CreateVmRequest, Region, Size, Snapshot, Vm, VmProvider } from "../types";

const HOURS_PER_MONTH = 672;
const SNAPSHOT_GB_MONTH = 0.06;

const REGIONS: Region[] = [
  { slug: "nyc3", name: "New York 3" },
  { slug: "sfo3", name: "San Francisco 3" },
  { slug: "ams3", name: "Amsterdam 3" },
  { slug: "fra1", name: "Frankfurt 1" },
  { slug: "sgp1", name: "Singapore 1" },
];

const SIZES: Size[] = [
  { name: "s-2vcpu-4gb", vcpus: 2, ramGb: 4, diskGb: 80, priceMonthly: 24 },
  { name: "s-4vcpu-8gb", vcpus: 4, ramGb: 8, diskGb: 160, priceMonthly: 48 },
  { name: "s-8vcpu-16gb", vcpus: 8, ramGb: 16, diskGb: 320, priceMonthly: 96 },
];

const IMAGE = "Ubuntu 24.04 (LTS) x64";

/** The pretend machine behind a demo VM's IP. */
export interface DemoMachine {
  name: string;
  /** When setup started; setup takes about 25 seconds in the demo. */
  bootedAt: number;
  setupVersion: number;
  tools: string[];
  github: string;
  repos: string[];
  tmux: string[];
  desktop: boolean;
  tailscale: boolean;
  /** Why it isn't idle (for auto-sleep); empty when idle. */
  busy: string[];
  /** Typical CPU use, percent of all cores. */
  cpu: number;
  memGb: number;
  ramGb: number;
  diskGb: number;
  diskTotalGb: number;
  vcpus: number;
}

interface DemoVm extends Vm {
  /** Running VMs become this once provisioning is over. */
  readyAt?: number;
  sizeGb?: number;
}

const machines = new Map<string, DemoMachine>();

/** The pretend machine at this IP, if it's a demo VM. */
export function demoMachine(ip: string): DemoMachine | undefined {
  return machines.get(ip);
}

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const HOUR = 3_600_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function sizeOf(name: string): Size {
  return SIZES.find((s) => s.name === name) ?? SIZES[0]!;
}

let nextIp = 40;
function newIp(): string {
  return `203.0.113.${nextIp++}`;
}

let nextId = 41_800_000;
function newId(): string {
  return String(nextId++);
}

function runningVm(name: string, size: string, region: string, project: string | null, createdAt: string): DemoVm {
  const s = sizeOf(size);
  return {
    id: newId(),
    name,
    status: "running",
    providerStatus: "active",
    region,
    publicIp: newIp(),
    createdAt,
    project,
    pricing: { hourly: s.priceMonthly! / HOURS_PER_MONTH, stoppedHourly: s.priceMonthly! / HOURS_PER_MONTH, monthlyCap: s.priceMonthly },
    spec: { size, vcpus: s.vcpus, ramGb: s.ramGb, diskGb: s.diskGb, image: IMAGE },
  };
}

function addMachine(vm: Vm, machine: Partial<DemoMachine>): void {
  const s = sizeOf(vm.spec!.size);
  machines.set(vm.publicIp!, {
    name: vm.name,
    bootedAt: Date.parse(vm.createdAt),
    setupVersion: SETUP_VERSION,
    tools: ["Claude Code", "Codex"],
    github: "",
    repos: [],
    tmux: ["agent"],
    desktop: false,
    tailscale: false,
    busy: [],
    cpu: 3,
    memGb: 0.9,
    ramGb: s.ramGb,
    diskGb: 6,
    diskTotalGb: s.diskGb,
    vcpus: s.vcpus,
    ...machine,
  });
}

function asleepVm(name: string, project: string | null, sizeGb: number, createdAt: string): DemoVm {
  const hourly = (sizeGb * SNAPSHOT_GB_MONTH) / HOURS_PER_MONTH;
  return {
    id: `asleep-${newId()}`,
    name,
    status: "asleep",
    providerStatus: "snapshot",
    region: "nyc3",
    publicIp: null,
    createdAt,
    project,
    pricing: { hourly, stoppedHourly: hourly, monthlyCap: null },
    sizeGb,
  };
}

function sampleData(): { vms: DemoVm[]; snapshots: Snapshot[] } {
  const lead = runningVm("convoy-web-lead", "s-4vcpu-8gb", "nyc3", "web-app", ago(3 * 24 * HOUR));
  addMachine(lead, {
    github: "octo-dev",
    repos: ["web", "docs"],
    tmux: ["agent (attached)"],
    tools: ["Claude Code", "Codex", "agent-browser"],
    tailscale: true,
    busy: ["claude running", "1 SSH session(s)"],
    cpu: 38,
    memGb: 3.4,
    diskGb: 14.2,
  });
  const review = runningVm("convoy-web-review", "s-2vcpu-4gb", "nyc3", "web-app", ago(26 * HOUR));
  addMachine(review, {
    github: "octo-dev",
    repos: ["web"],
    setupVersion: SETUP_VERSION - 1,
    busy: ["codex running"],
    cpu: 17,
    memGb: 1.6,
    diskGb: 9.1,
  });
  const browser = runningVm("convoy-qa-browser", "s-4vcpu-8gb", "sfo3", "web-app", ago(5 * HOUR));
  addMachine(browser, {
    github: "octo-dev",
    repos: ["web"],
    tools: ["Claude Code", "agent-browser"],
    desktop: true,
    tailscale: true,
    busy: ["agent browser open"],
    cpu: 24,
    memGb: 4.1,
    diskGb: 11.7,
  });
  const scratch = runningVm("convoy-scratch", "s-2vcpu-4gb", "ams3", null, ago(40 * 60_000));
  addMachine(scratch, { tools: ["Claude Code", "Codex", "OpenCode"] });
  const etl = asleepVm("convoy-etl", "data-pipeline", 3.2, ago(9 * 24 * HOUR));

  const snapshots: Snapshot[] = [
    {
      id: newId(),
      name: "convoy-web-lead-20261204-1730",
      sourceVm: "convoy-web-lead",
      project: "web-app",
      size: "s-4vcpu-8gb",
      regions: ["nyc3"],
      sizeGb: 7.4,
      minDiskGb: 160,
      createdAt: ago(4 * 24 * HOUR),
      monthly: 7.4 * SNAPSHOT_GB_MONTH,
    },
    {
      id: newId(),
      name: "convoy-etl-20261128-0912",
      sourceVm: "convoy-etl",
      project: "data-pipeline",
      size: "s-2vcpu-4gb",
      regions: ["nyc3"],
      sizeGb: 3.1,
      minDiskGb: 80,
      createdAt: ago(11 * 24 * HOUR),
      monthly: 3.1 * SNAPSHOT_GB_MONTH,
    },
  ];
  return { vms: [lead, review, browser, scratch, etl], snapshots };
}

/** Sample projects and their repos, for the demo's settings. */
export const DEMO_PROJECT_REPOS: Record<string, string[]> = {
  "web-app": ["octo-dev/web", "octo-dev/docs"],
  "data-pipeline": ["octo-dev/pipeline"],
};

/** Sample auto-sleep limits (minutes), by VM name. */
export const DEMO_AUTOSLEEP: Record<string, number> = { "convoy-qa-browser": 30, "convoy-scratch": 60 };

export class DemoProvider implements VmProvider {
  readonly name = "demo";
  readonly sleepKind = "snapshot" as const;
  private vms: DemoVm[];
  private snapshots: Snapshot[];

  constructor() {
    ({ vms: this.vms, snapshots: this.snapshots } = sampleData());
  }

  private settle(vm: DemoVm): DemoVm {
    if (vm.readyAt && Date.now() >= vm.readyAt) {
      vm.status = "running";
      vm.providerStatus = "active";
      vm.publicIp = newIp();
      delete vm.readyAt;
      addMachine(vm, { bootedAt: Date.now(), tmux: [], busy: [], cpu: 2 });
    }
    return vm;
  }

  async listVms(): Promise<Vm[]> {
    await sleep(150);
    return this.vms.map((vm) => ({ ...this.settle(vm) }));
  }

  async getVm(id: string): Promise<Vm> {
    const vm = this.vms.find((v) => v.id === id);
    if (!vm) throw new Error(`No demo VM ${id}`);
    return { ...this.settle(vm) };
  }

  async createVm(request: CreateVmRequest): Promise<Vm> {
    await sleep(600);
    const vm = runningVm(request.name, request.size ?? "s-2vcpu-4gb", request.region ?? "nyc3", request.project ?? null, new Date().toISOString());
    Object.assign(vm, { status: "provisioning", providerStatus: "new", publicIp: null, readyAt: Date.now() + 6_000 });
    if (request.server) Object.assign(vm, { kind: "server", sshUser: request.server.sshUser });
    this.vms.push(vm);
    return { ...vm };
  }

  async deleteVm(id: string): Promise<void> {
    await sleep(500);
    const vm = this.vms.find((v) => v.id === id);
    if (vm?.publicIp) machines.delete(vm.publicIp);
    this.vms = this.vms.filter((v) => v.id !== id);
  }

  async listRegions(): Promise<Region[]> {
    return REGIONS.map((r) => ({ ...r, sizes: SIZES.map((s) => s.name) }));
  }

  async listSizes(): Promise<Size[]> {
    return SIZES;
  }

  async listImages(): Promise<string[]> {
    return ["ubuntu-24-04-x64"];
  }

  async sleepVm(id: string, onStep?: (step: string) => void): Promise<void> {
    const vm = this.vms.find((v) => v.id === id);
    if (!vm) throw new Error(`No demo VM ${id}`);
    for (const step of ["shutting down", "snapshotting", "deleting the VM"]) {
      onStep?.(step);
      await sleep(1_500);
    }
    if (vm.publicIp) machines.delete(vm.publicIp);
    this.vms = this.vms.map((v) => (v.id === id ? asleepVm(vm.name, vm.project, 3.4, vm.createdAt) : v));
  }

  async wakeVm(id: string): Promise<Vm> {
    const vm = this.vms.find((v) => v.id === id);
    if (!vm) throw new Error(`No demo VM ${id}`);
    await sleep(800);
    const woken = runningVm(vm.name, "s-2vcpu-4gb", vm.region, vm.project, vm.createdAt);
    Object.assign(woken, { status: "provisioning", providerStatus: "new", publicIp: null, readyAt: Date.now() + 5_000 });
    this.vms = this.vms.map((v) => (v.id === id ? woken : v));
    return { ...woken };
  }

  async snapshotVm(id: string, options: { name: string; onStep?: (step: string) => void }): Promise<Snapshot> {
    const vm = this.vms.find((v) => v.id === id);
    if (!vm) throw new Error(`No demo VM ${id}`);
    for (const step of ["shutting down", "snapshotting", "starting again"]) {
      options.onStep?.(step);
      await sleep(1_500);
    }
    const sizeGb = machines.get(vm.publicIp ?? "")?.diskGb ?? 5;
    const snapshot: Snapshot = {
      id: newId(),
      name: options.name,
      sourceVm: vm.name,
      project: vm.project,
      size: vm.spec?.size ?? null,
      regions: [vm.region],
      sizeGb,
      minDiskGb: vm.spec?.diskGb ?? 80,
      createdAt: new Date().toISOString(),
      monthly: sizeGb * SNAPSHOT_GB_MONTH,
    };
    this.snapshots.push(snapshot);
    return snapshot;
  }

  async listSnapshots(): Promise<Snapshot[]> {
    return this.snapshots;
  }

  async deleteSnapshot(id: string): Promise<void> {
    await sleep(400);
    this.snapshots = this.snapshots.filter((s) => s.id !== id);
  }
}

/** Config with only the demo cloud. Labeled DigitalOcean, which it imitates. */
export function demoConfig(): Config {
  return {
    defaultProvider: "demo",
    clouds: [
      {
        name: "demo",
        label: "DigitalOcean (demo)",
        defaults: { region: "nyc3", size: "s-2vcpu-4gb", image: "ubuntu-24-04-x64" },
        provider: new DemoProvider(),
      },
    ],
    notEnabled: [],
  };
}

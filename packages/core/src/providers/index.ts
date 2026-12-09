import type { ProviderDefinition } from "../types";
import { aws } from "./aws";
import { digitalocean } from "./digitalocean";

export { AwsProvider } from "./aws";
export { DigitalOceanProvider } from "./digitalocean";
export { VM_NAME_PREFIX } from "./shared";

/** Every supported cloud, in the order they're offered. Add new providers here. */
export const PROVIDERS: ProviderDefinition[] = [digitalocean, aws];
export { DEMO_AUTOSLEEP, DEMO_PROJECT_REPOS, DemoProvider, demoConfig, demoMachine, type DemoMachine } from "./demo";

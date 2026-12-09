// Brings .env up to date with .env.example, keeping every value already set
// (see src/env-file.ts). Run with `pnpm env:sync` (add --dry-run to preview).

import { syncEnvFile } from "../src/env-file";
import { ENV_EXAMPLE_PATH, ENV_PATH } from "../src/install";

try {
  for (const line of syncEnvFile(ENV_PATH, ENV_EXAMPLE_PATH, { dryRun: process.argv.includes("--dry-run") })) console.log(line);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}

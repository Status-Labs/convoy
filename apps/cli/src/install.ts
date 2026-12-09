import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { CONFIG_DIR } from "./config-dir";

// Convoy runs either from a checkout (`pnpm cli`, TypeScript through tsx) or
// from the npm package (`convoy`, bundled into dist/). They differ only in
// where settings live and in the command shown to the user.

/** True in a checkout, false in the npm package. */
export const FROM_SOURCE = /\.tsx?$/.test(import.meta.url);

declare const __CONVOY_VERSION__: string | undefined;

/** The package version, set when bundling; "dev" in a checkout. */
export const VERSION = typeof __CONVOY_VERSION__ === "string" ? __CONVOY_VERSION__ : "dev";

/** The command the user types, for messages: `pnpm cli` in a checkout, `convoy` when installed. */
export const CLI = FROM_SOURCE ? "pnpm cli" : "convoy";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));

/** The user's settings: `.env` at the repo root in a checkout, ~/.config/convoy/.env when installed. */
export const ENV_PATH = FROM_SOURCE ? join(repoRoot, ".env") : join(CONFIG_DIR, ".env");

/** The documented template for ENV_PATH. The package ships it in dist/. */
export const ENV_EXAMPLE_PATH = FROM_SOURCE
  ? join(repoRoot, ".env.example")
  : fileURLToPath(new URL("./env.example", import.meta.url));

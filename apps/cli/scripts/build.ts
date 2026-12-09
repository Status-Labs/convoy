// Builds the npm package into dist/: one bundle with @convoy/core inside, the
// VM setup files core reads at runtime, and the settings template for
// `convoy init`. Other dependencies stay external and are installed from npm,
// so every runtime dependency of core must be listed in this package too.

import { build } from "esbuild";
import { chmodSync, cpSync, readFileSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const pkg = JSON.parse(readFileSync(here("../package.json"), "utf8"));
const core = JSON.parse(readFileSync(here("../../../packages/core/package.json"), "utf8"));

const missing = Object.keys(core.dependencies ?? {}).filter((dep) => !pkg.dependencies[dep]);
if (missing.length) throw new Error(`Add core's dependencies to apps/cli/package.json: ${missing.join(", ")}`);

rmSync(here("../dist"), { recursive: true, force: true });
await build({
  entryPoints: [here("../src/index.ts")],
  outfile: here("../dist/convoy.js"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  external: Object.keys(pkg.dependencies),
  banner: { js: "#!/usr/bin/env node" },
  define: { __CONVOY_VERSION__: JSON.stringify(pkg.version) },
  logLevel: "warning",
});
chmodSync(here("../dist/convoy.js"), 0o755);
cpSync(here("../../../packages/core/src/vm-setup"), here("../dist/vm-setup"), { recursive: true });
cpSync(here("../../../.env.example"), here("../dist/env.example"));
console.log(`Built ${pkg.name}@${pkg.version} into dist/`);

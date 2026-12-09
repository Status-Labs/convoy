# Releasing

The CLI is published to npm as [`@status-labs/convoy`](https://www.npmjs.com/package/@status-labs/convoy) from `apps/cli`. The package is one bundle (`dist/convoy.js`) with `@convoy/core` inside, plus the VM setup files and the settings template (`.env.example`) that `convoy init` copies.

## Try the package locally

```sh
cd apps/cli
pnpm pack                       # builds dist/ and writes status-labs-convoy-<version>.tgz
npm install -g ./status-labs-convoy-*.tgz
convoy --version
```

Installed, Convoy reads its settings from `~/.config/convoy/.env`. In a checkout, `convoy` keeps reading `.env` at the repo root.

## Publish a release

1. Bump `version` in `apps/cli/package.json` and merge it to `main`.
2. Tag that commit and push the tag:

   ```sh
   git tag v0.2.0
   git push origin v0.2.0
   ```

The [release workflow](../.github/workflows/release.yml) checks that the tag matches the version, typechecks, packs, and **stages** the release on npm with provenance. It uses npm trusted publishing, so no npm token is stored in the repo.

3. Approve the staged release to publish it. This needs a maintainer's 2FA, so the workflow can't publish on its own. Approve it on the package's page on npmjs.com, or from a terminal:

   ```sh
   npm stage list @status-labs/convoy
   npm stage approve <stage-id>
   ```

## Trusted publishing

The package's npm settings (**Settings → Trusted publishing**) trust GitHub Actions in `Status-Labs/convoy`, workflow `release.yml`, with the **stage publish** permission. That's what lets the workflow stage releases without a token. npm marks a new trusted-publisher setup as pending until it's used, so the first release after setting it up should be a tagged one, not a manual `npm publish`.

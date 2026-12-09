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

The [release workflow](../.github/workflows/release.yml) checks that the tag matches the version, typechecks, packs and publishes with provenance. It uses npm trusted publishing, so no npm token is stored in the repo.

## First publish (once)

npm needs the package to exist before trusted publishing can be turned on for it, so the first version goes up by hand, from an npm account that's an owner of the `status-labs` org:

```sh
npm login
cd apps/cli
pnpm pack
npm publish status-labs-convoy-0.1.0.tgz --access public
```

Then on npmjs.com, open the package's **Settings → Trusted publishing**, choose GitHub Actions, and enter organization `Status-Labs`, repository `convoy` and workflow `release.yml`. Every later release goes through the workflow.

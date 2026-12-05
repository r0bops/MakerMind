# Scaffold HBAR release verification

This page separates the checks that have actually run from the checks that still need a published ref. The release is not announced from a local tree.

## Candidate-tree smoke

On 5 December 2026 the candidate tree was generated in a clean directory with Scaffold HBAR 1.1.1. Because the worktree was not published, the CLI read it through its local-template smoke seam:

```sh
SCAFFOLD_HBAR_TEMPLATE_DIR=/path/to/MakerMind \
  npx --yes scaffold-hbar@1.1.1 makermind-smoke \
  --template 'r0bops/MakerMind#main' --yes \
  --frontend nextjs-app --solidity-framework foundry \
  --network testnet --package-manager npm --skip-hedera-skills
```

Environment: Node `v24.16.0`, npm `11.13.0`, Foundry `1.10.1`. Scaffold HBAR 1.1.1 rewrites the generated `packageManager` field to `npm@10.0.0`; the release check installs npm 11.13.0 explicitly.

The ordinary install ran at the generated root with dependency installation enabled. The private root package's `install` lifecycle ran `npm ci --prefix packages/decision` and `npm ci --prefix packages/dashboard`, so both package lockfiles were used and both `node_modules` directories existed. Formatting completed and the CLI removed `template.json` after reading its outro.

The generated tree retained:

- `packages/dashboard` with its Next.js App Router source, API routes, and `package-lock.json`
- `packages/decision` with the replay, scoring, decision, budget, and receipt tooling, fixtures, and `package-lock.json`
- `packages/foundry` with `MandateVault`, `BridgeTransferVault`, `AquaPolicyConsumer`, and the tests
- `compose.yaml`, `Dockerfile`, `data/`, and the market fixtures

## Results

| Check | Result |
| --- | --- |
| `npm run replay` | Passed; emitted the weekend-shock and quiet-market decisions. |
| `npm run foundry:test` | Passed; 37 tests across `MandateVault.t.sol` and `BridgeTransferVault.t.sol`. |
| `npm run next:dev` then `GET /desk?mode=live&source=verified` | HTTP 200 with no wallet, model key, or database configured. |
| `GET /desk?mode=depeg` | HTTP 200. |
| `docker compose config --quiet` | Passed. |
| `docker compose up --build --wait` followed by `GET /desk` | Passed; PostgreSQL became healthy, the ledger preparation exited successfully, and the dashboard became healthy on `127.0.0.1:3117`. |
| `npm run format` | Passed after the CLI removed `template.json`; the root formatter only targets checked-in root files. |

The desk check used the development server because it is the command the release smoke publishes. The existing dashboard workflow separately runs the production build and browser tests.

The generated tree also served `/api/desk/verified?asset=nvda`. The snapshot reported `source.status: partial` while the chain and Robinhood position reads were live, because the owner exposure ledger, venue-shift journal, and source-revision scoring verification were unavailable in the clean tree. The chain descriptor kept its own observation timestamp instead of using the request time. This is the intended partial state, not a zero position or a complete snapshot.

## Published-ref check

The release workflow is [`.github/workflows/scaffold-hbar.yml`](../.github/workflows/scaffold-hbar.yml). It:

1. generates from `r0bops/MakerMind#<ref>` with `scaffold-hbar@1.1.1`;
2. asserts the dashboard, decision package, Foundry tests, Compose file, and market fixtures survived;
3. asserts both package `node_modules` directories were installed;
4. runs the replay and Foundry tests;
5. starts the generated Next.js app and requests the verified and replay desks;
6. validates the Compose definitions.

For a same-repository pull request the workflow uses the PR head commit. For a fork it uses the checked-out merge tree and labels the run as local. On `main`, on a manual dispatch, and for same-repository PRs it reports the exact published ref it used.

The stable-ref acceptance is a manual dispatch after the candidate ref is published:

```text
template_ref: <candidate branch or tag>
scaffold_version: 1.1.1
npm_version: 11.13.0
```

Repeat the dispatch with the stable branch or tag before announcing the template. A successful local copy is not evidence that `npx scaffold-hbar@1.1.1 --template r0bops/MakerMind#<ref>` works for another developer.

## Docker

`docker compose config --quiet` and `docker compose up --build --wait` both passed against the generated tree. The Docker image uses the package-level lockfiles through the existing `Dockerfile`; the root package's install lifecycle is not needed inside the image. PostgreSQL became healthy, `packages/decision/prepare-local-ledger.mjs` completed, and the dashboard health check passed. The Docker-backed verified snapshot returned `source.status: partial` with live chain/vault reads, an empty shift journal, and no initialized exposure mandate. This is the expected clean-ledger state.

The Docker run used `MAKERMIND_LOCAL_DASHBOARD_PORT=3117` and `MAKERMIND_LOCAL_POSTGRES_PORT=55442` to avoid occupying the default ports. It did not sign a transaction, load a funded owner, or exercise the executor.

## Remaining live-data work

The release checklist is separate from the live decision path. The verified snapshot now reports `partial` when a required read is cached, missing, unavailable, or unverifiable, and keeps the chain observation timestamp on cache hits. The P0 market snapshot, owner-scoped budget, live agent activity, and the first owner-approved testnet decision remain tracked in [the Hedera testnet settlement issue](https://github.com/r0bops/MakerMind/issues/55).

# Changelog

All notable changes to the Label 309 PoE Attest action are documented in this
file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/). Consume
the action by major tag — `uses: cardanowall/poe-attest@v1` — to track the newest
compatible release.

## [1.2.0] - 2026-12-26

Check your workflow before you take this version: names of artifacts and release
assets have changed (see Breaking), and a `paths` pattern that selects no file
fails the step (see Changed). A workflow on `@v1` gets it by itself.

### Security

- The seed, the workflow token and the secrets of other steps no longer reach
  the environment of the CLI or of the `git` it runs. The CLI starts from a list
  of the variables it needs.
- Every field the CLI reports is held to its exact form before it becomes an
  output, so an answer of the gateway cannot add lines to the outputs or the
  summary.

### Breaking

- The `idempotency-key` input is gone. Every run takes a new quote, so a fixed
  key could only fail.
- The workflow artifact is named `poe-attest-<record id>` unless
  `artifact-name` is given, and release assets are named
  `<record id>-<file name>`. Several jobs of one run no longer collide.

### Changed

- Pin the default `cardanowall` CLI to 0.13.0, with refreshed per-target archive
  and binary SHA-256 digests. What it changes for a workflow:
  - A `paths` pattern that selects no file fails the step before anything is
    paid, and the message names the pattern. It used to be skipped when another
    pattern selected something. Remove patterns that may match nothing.
  - A key without `poe:read` is refused before anything is paid.
  - A `commits` range over a shallow checkout is refused. Check out with
    `fetch-depth: 0`.

### Added

- `hash-alg`: the hash algorithms of a record with one leaf.
- `uris`: where the content of a one-leaf record is already stored.
- The `artifact-name` output: the name of the uploaded artifact.

### Fixed

- A step that fails after the publish still sets the outputs and uploads the
  receipt.
- Replacing a release asset leaves no moment without one, and files outside the
  working directory are uploaded.
- `cli-path` works on every platform, and a damaged copy in the tool cache is
  downloaded again.
- A record that had already failed before is reported as that, with its id. The
  action called the answer malformed, because it names no balance. In that case
  `balance-usd` is empty.

## [1.1.1] - 2026-10-23

### Security

- Rebuild the bundled `dist/` against undici 6.29.1 (previously 6.28.0), the
  HTTP client the `@actions/*` toolkit uses for its GitHub API, artifact, and
  tool-cache requests. This picks up the fixes for a TLS certificate validation
  bypass via dropped Agent `tls` options (GHSA-2m5v-pch6-74hx), denial of
  service via excessive content-encodings (GHSA-xjj6-f33q-929c) and TLS 1.2
  renegotiation (GHSA-qrxm-fqhp-jwvm), and the earlier 6.28.1 fixes. The
  action's inputs, outputs, behaviour, and pinned CLI are unchanged.

## [1.1.0] - 2026-07-28

### Changed

- Pin the default `cardanowall` CLI to 0.12.0, with refreshed per-target archive
  and binary SHA-256 digests. The action's inputs, outputs, and default
  behaviour are unchanged; the pinned CLI gains streaming passphrase sealing and
  opening, which matters only to a workflow that seals large payloads with
  `cli-version` left at the default.

## [1.0.1] - 2026-07-06

### Changed

- Pin the default `cardanowall` CLI to 0.11.0, with refreshed per-target archive
  SHA-256 digests. The action's default behaviour is unchanged; the new CLI's
  capabilities (co-hashes across the publishing commands, passphrase seal/open,
  local and out-of-band verification) are available to advanced workflows via
  the `cli-version` input.

## [1.0.0] - 2026-07-04

### Added

- Initial public release of the **Label 309 PoE Attest** GitHub Action. Anchor
  file hashes (`paths`), git commit provenance (`commits`), or precomputed
  digests (`leaves`) on Cardano as a Label 309 Proof of Existence, directly from
  a workflow. One leaf publishes a single-item record; multiple leaves publish an
  RFC 9162 Merkle record (`full-tree` uploads the leaf list, `root` keeps it
  private).
- Supply-chain-pinned CLI acquisition: the embedded `cardanowall` CLI release is
  verified against committed SHA-256 digests for both the downloaded archive and
  the extracted binary, on every run — including tool-cache hits on long-lived
  self-hosted runners. `cli-version` / `cli-sha256` / `cli-path` override the
  default for pinned, self-hosted, or air-gapped runners.
- Secret hygiene: the `api-key` is masked and passed only through the
  environment; an optional signing `seed` is masked and passed only through
  stdin; inherited `CARDANOWALL_*` environment variables are stripped before the
  CLI spawns.
- Lifecycle waiting (`wait`, `timeout`, `fail-on-timeout`), a price ceiling
  (`max-usd`), byte-identical publish dedup, optional per-leaf inclusion
  certificates, a versioned JSON receipt, a step-summary card, and optional
  workflow-artifact upload and release-asset attachment.

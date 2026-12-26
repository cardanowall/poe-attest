// Best-effort attachment of the receipt/manifest/certificates to a GitHub
// release. Which release is resolved from (in order) the release-tag input, a
// release event payload, or a pushed tag ref. Requires `contents: write`. Like
// artifact upload, this runs after the record is published, so failures here warn.

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as core from '@actions/core';
import * as github from '@actions/github';

import { collectArtifactFiles } from './artifact';
import type { Config } from './inputs';
import type { AttestSummary } from './outcome';
import { errorMessage } from './util';

export type ReleaseSource =
  { via: 'input'; tag: string } | { via: 'payload' } | { via: 'ref'; tag: string } | null;

const TAG_REF_PREFIX = 'refs/tags/';

/**
 * Resolve which release to attach to. An explicit `release-tag` wins; otherwise
 * a `release` event's payload; otherwise a pushed tag ref. Null means no release
 * is resolvable and the caller should warn.
 */
export function resolveReleaseSource(
  explicitTag: string | null,
  hasPayloadRelease: boolean,
  ref: string | undefined,
): ReleaseSource {
  if (explicitTag !== null && explicitTag !== '') return { via: 'input', tag: explicitTag };
  if (hasPayloadRelease) return { via: 'payload' };
  if (ref !== undefined && ref.startsWith(TAG_REF_PREFIX)) {
    return { via: 'ref', tag: ref.slice(TAG_REF_PREFIX.length) };
  }
  return null;
}

interface ResolvedRelease {
  id: number;
  tag: string;
  draft: boolean;
}

/** The operations on one release's assets that attaching needs; injectable for tests. */
export interface ReleaseAssets {
  list(): Promise<{ id: number; name: string }[]>;
  upload(name: string, data: Buffer): Promise<number>;
  rename(id: number, name: string): Promise<void>;
  remove(id: number): Promise<void>;
}

/**
 * Attach every file under a name that starts with the record id, so that the
 * legs of a matrix, or two steps of one release, keep a receipt each. A name that
 * is taken therefore belongs to an earlier run of the same record.
 *
 * Replacing an asset never leaves the release without one: the new file goes up
 * under a temporary name first, and takes the final name once the old one is
 * gone. Failures warn, file by file.
 */
export async function attachFiles(
  assets: ReleaseAssets,
  files: readonly string[],
  recordId: string,
  overwrite: boolean,
): Promise<string[]> {
  const existing = new Map<string, number>();
  try {
    for (const { id, name } of await assets.list()) existing.set(name, id);
  } catch (error) {
    core.warning(`Could not list existing release assets: ${errorMessage(error)}`);
  }

  const attached: string[] = [];
  for (const file of files) {
    const name = `${recordId}-${path.basename(file)}`;
    try {
      const data = await fs.readFile(file);
      const priorId = existing.get(name);
      if (priorId === undefined) {
        await assets.upload(name, data);
      } else if (overwrite) {
        const temporaryName = `${name}.new`;
        const leftoverId = existing.get(temporaryName);
        if (leftoverId !== undefined) await assets.remove(leftoverId);
        const newId = await assets.upload(temporaryName, data);
        await assets.remove(priorId);
        await assets.rename(newId, name);
      } else {
        core.warning(
          `Release asset '${name}' already exists; set overwrite-release-assets: true to replace it. Skipping.`,
        );
        continue;
      }
      attached.push(name);
    } catch (error) {
      core.warning(`Could not attach '${name}' to the release: ${errorMessage(error)}`);
    }
  }
  return attached;
}

/** Upload every output file to the resolved release; warn (never fail) on error. */
export async function attachToRelease(config: Config, summary: AttestSummary): Promise<void> {
  if (!config.attachToRelease) return;

  const { context } = github;
  const payloadRelease = context.payload['release'] as
    { id: number; tag_name: string; draft?: boolean } | undefined;
  const source = resolveReleaseSource(config.releaseTag, payloadRelease != null, context.ref);
  if (source === null) {
    core.warning(
      'attach-to-release is set but no release could be resolved: pass release-tag, run on a release event, or push a tag.',
    );
    return;
  }

  const octokit = github.getOctokit(config.githubToken);
  const { owner, repo } = context.repo;

  let release: ResolvedRelease;
  try {
    if (source.via === 'payload' && payloadRelease !== undefined) {
      release = {
        id: payloadRelease.id,
        tag: payloadRelease.tag_name,
        draft: payloadRelease.draft ?? false,
      };
    } else if (source.via === 'payload') {
      core.warning('Release event payload had no release object; nothing to attach to.');
      return;
    } else {
      const { data } = await octokit.rest.repos.getReleaseByTag({ owner, repo, tag: source.tag });
      release = { id: data.id, tag: data.tag_name, draft: data.draft };
    }
  } catch (error) {
    core.warning(`Could not resolve the release to attach to: ${errorMessage(error)}`);
    return;
  }

  if (release.draft) {
    core.warning(
      `Release '${release.tag}' is a draft; asset attachment may be rejected until it is published.`,
    );
  }

  const files = await collectArtifactFiles(config, summary);
  if (files.length === 0) {
    core.warning('No receipt/manifest/certificate files were found to attach to the release.');
    return;
  }

  const { repos } = octokit.rest;
  const assets: ReleaseAssets = {
    list: () =>
      octokit.paginate(repos.listReleaseAssets, {
        owner,
        repo,
        release_id: release.id,
        per_page: 100,
      }),
    upload: async (name, data) =>
      (
        await repos.uploadReleaseAsset({
          owner,
          repo,
          release_id: release.id,
          name,
          data: data as unknown as string,
        })
      ).data.id,
    rename: async (id, name) => {
      await repos.updateReleaseAsset({ owner, repo, asset_id: id, name });
    },
    remove: async (id) => {
      await repos.deleteReleaseAsset({ owner, repo, asset_id: id });
    },
  };
  const attached = await attachFiles(assets, files, summary.id, config.overwriteReleaseAssets);
  for (const name of attached) core.info(`Attached '${name}' to release '${release.tag}'.`);
}

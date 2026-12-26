import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { attachFiles, resolveReleaseSource, type ReleaseAssets } from './release';

describe('resolveReleaseSource', () => {
  it('prefers an explicit release-tag', () => {
    expect(resolveReleaseSource('v1.2.3', true, 'refs/tags/v9')).toEqual({
      via: 'input',
      tag: 'v1.2.3',
    });
  });

  it('falls back to a release event payload', () => {
    expect(resolveReleaseSource(null, true, 'refs/heads/main')).toEqual({ via: 'payload' });
  });

  it('falls back to a pushed tag ref', () => {
    expect(resolveReleaseSource(null, false, 'refs/tags/v2.0.0')).toEqual({
      via: 'ref',
      tag: 'v2.0.0',
    });
  });

  it('returns null when nothing resolves a release', () => {
    expect(resolveReleaseSource(null, false, 'refs/heads/main')).toBeNull();
    expect(resolveReleaseSource('', false, undefined)).toBeNull();
  });
});

describe('attachFiles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'poe-attest-release-'));
  const receipt = join(dir, 'poe-receipt.json');
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  // The action reports failures as warnings on stdout.
  beforeEach(() => {
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    writeFileSync(receipt, 'new');
  });

  /** A release that refuses a taken name, as GitHub does. */
  function fakeRelease(initial: Record<string, string> = {}) {
    const assets = new Map(
      Object.entries(initial).map(([name, data], id) => [id, { name, data }] as const),
    );
    let nextId = assets.size;
    const refuseTaken = (name: string) => {
      if ([...assets.values()].some((asset) => asset.name === name)) throw new Error('taken');
    };
    const operations: ReleaseAssets = {
      list: async () => [...assets].map(([id, { name }]) => ({ id, name })),
      upload: async (name, data) => {
        refuseTaken(name);
        assets.set(nextId, { name, data: data.toString() });
        return nextId++;
      },
      rename: async (id, name) => {
        refuseTaken(name);
        assets.set(id, { name, data: assets.get(id)?.data ?? '' });
      },
      remove: async (id) => {
        assets.delete(id);
      },
    };
    const content = () =>
      Object.fromEntries([...assets.values()].map(({ name, data }) => [name, data]));
    return { operations, content };
  }

  it('keeps one receipt per record', async () => {
    const { operations, content } = fakeRelease();
    await attachFiles(operations, [receipt], 'poe_a', true);
    await attachFiles(operations, [receipt], 'poe_b', true);
    expect(content()).toEqual({ 'poe_a-poe-receipt.json': 'new', 'poe_b-poe-receipt.json': 'new' });
  });

  it('replaces the asset of the same record, also after an interrupted attempt', async () => {
    const { operations, content } = fakeRelease({
      'poe_a-poe-receipt.json': 'old',
      'poe_a-poe-receipt.json.new': 'interrupted',
    });
    expect(await attachFiles(operations, [receipt], 'poe_a', true)).toHaveLength(1);
    expect(content()).toEqual({ 'poe_a-poe-receipt.json': 'new' });
  });

  it('leaves the old asset in place when it may not be replaced or the upload fails', async () => {
    const old = { 'poe_a-poe-receipt.json': 'old' };
    const kept = fakeRelease(old);
    expect(await attachFiles(kept.operations, [receipt], 'poe_a', false)).toEqual([]);
    expect(kept.content()).toEqual(old);

    const broken = fakeRelease(old);
    broken.operations.upload = async () => {
      throw new Error('502');
    };
    expect(await attachFiles(broken.operations, [receipt], 'poe_a', true)).toEqual([]);
    expect(broken.content()).toEqual(old);
  });
});

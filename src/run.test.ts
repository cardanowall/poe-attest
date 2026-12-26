import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AttestReceipt, AttestSummary } from './outcome';
import { run } from './run';
import type { SpawnFn, SpawnResult } from './run-cli';
import { receiptOf, SIGNER, singleItem, unreached } from './test-support';

const dir = mkdtempSync(join(tmpdir(), 'poe-attest-run-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** What the Actions runtime would see of one step. */
interface StepResult {
  outputs: Record<string, string>;
  summary: string;
  failure: string | null;
  spawned: Parameters<SpawnFn>[];
}

// The Actions toolkit remembers this path for the life of the process.
const stepSummary = join(dir, 'summary');

let workspace: string;
let count = 0;

beforeEach(() => {
  workspace = join(dir, `step-${count++}`);
  mkdirSync(workspace);
  writeFileSync(join(workspace, 'cardanowall'), 'a preinstalled binary');
  writeFileSync(join(workspace, 'output'), '');
  writeFileSync(stepSummary, '');
  vi.stubEnv('GITHUB_OUTPUT', join(workspace, 'output'));
  vi.stubEnv('GITHUB_STEP_SUMMARY', stepSummary);
  // The runtime's log; the tests read the failure from the exit code and here.
  vi.spyOn(process.stdout, 'write').mockReturnValue(true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

/** GITHUB_OUTPUT holds `name<<delimiter`, the value, and the delimiter again. */
function readOutputs(): Record<string, string> {
  const outputs: Record<string, string> = {};
  const text = readFileSync(join(workspace, 'output'), 'utf8');
  for (const [, name, , value] of text.matchAll(/^(\S+)<<(\S+)\n([\s\S]*?)\n\2$/gm)) {
    if (name !== undefined && value !== undefined) outputs[name] = value;
  }
  return outputs;
}

/**
 * Run the action with a CLI that writes `receipt` where it is told to and ends
 * with `result`.
 */
async function step(
  result: Partial<SpawnResult>,
  receipt: AttestReceipt | string | null,
  inputs: Record<string, string> = {},
): Promise<StepResult> {
  const all: Record<string, string> = {
    'gateway-url': 'https://gateway.example/api/v1',
    'api-key': 'cw_test_key',
    leaves: 'ab'.repeat(32),
    'cli-path': join(workspace, 'cardanowall'),
    'working-directory': workspace,
    'upload-artifact': 'false',
    ...inputs,
  };
  for (const [name, value] of Object.entries(all)) {
    vi.stubEnv(`INPUT_${name.toUpperCase()}`, value);
  }

  const spawned: Parameters<SpawnFn>[] = [];
  await run({
    spawn: async (...call) => {
      spawned.push(call);
      const [, args] = call;
      const receiptPath = args[args.indexOf('--receipt-out') + 1] ?? '';
      if (receipt !== null) {
        writeFileSync(receiptPath, typeof receipt === 'string' ? receipt : JSON.stringify(receipt));
      }
      return { exitCode: 0, stdout: '', stderr: '', signal: null, ...result };
    },
  });

  const log = vi
    .mocked(process.stdout.write)
    .mock.calls.map(([chunk]) => String(chunk))
    .join('');
  return {
    outputs: readOutputs(),
    summary: readFileSync(stepSummary, 'utf8'),
    failure: process.exitCode === 1 ? (/^::error::(.*)$/m.exec(log)?.[1] ?? '') : null,
    spawned,
  };
}

const printed = (summary: AttestSummary) => `${JSON.stringify(summary)}\n`;
const cliError = (code: number, message: string) =>
  `${JSON.stringify({ error: { code, message, command: 'attest' } })}\n`;

describe('run', () => {
  it('sets every output of a confirmed record and succeeds', async () => {
    const receipt = receiptOf(singleItem, { signer_ed25519: SIGNER, signed: true });
    const result = await step({ stdout: printed(singleItem) }, receipt);
    expect(result.failure).toBeNull();
    expect(result.outputs).toMatchObject({
      'record-id': singleItem.id,
      tx: singleItem.tx_hash,
      signer: SIGNER,
      'timed-out': 'false',
      'artifact-name': '',
    });
    expect(result.summary).toContain(singleItem.id);
  });

  it('gives the CLI the seed on stdin and no other secret of the step', async () => {
    const { spawned } = await step({ stdout: printed(singleItem) }, receiptOf(singleItem), {
      seed: 'ef'.repeat(32),
      'github-token': 'gh_token',
    });
    const [[, args, options] = []] = spawned;
    expect(options?.stdin).toBe('ef'.repeat(32));
    expect(options?.env['CARDANOWALL_API_KEY']).toBe('cw_test_key');
    const visible = JSON.stringify([args, options?.env]);
    expect(visible).not.toContain('ef'.repeat(32));
    expect(visible).not.toContain('gh_token');
  });

  it('needs no released binary for its platform when it is given one', async () => {
    vi.spyOn(process, 'arch', 'get').mockReturnValue('riscv64');
    const result = await step({ stdout: printed(singleItem) }, receiptOf(singleItem));
    expect(result.failure).toBeNull();
    expect(result.spawned).toHaveLength(1);
  });

  it('warns about a pending record, or fails on request, with the outputs set either way', async () => {
    const pending = unreached();
    const exit3 = { exitCode: 3, stdout: printed(pending) };
    const warned = await step(exit3, receiptOf(pending));
    expect(warned.failure).toBeNull();
    expect(warned.outputs).toMatchObject({ 'record-id': pending.id, 'timed-out': 'true' });

    const failed = await step(exit3, receiptOf(pending), { 'fail-on-timeout': 'true' });
    expect(failed.failure).toContain(pending.id);
  });

  it('reports the published record when the CLI fails after the publish', async () => {
    const failed = unreached({ status: 'failed' });
    const result = await step(
      { exitCode: 1, stdout: printed(failed), stderr: cliError(1, 'the publish failed') },
      receiptOf(failed),
    );
    expect(result.failure).toBe('integrity: the publish failed');
    expect(result.outputs).toMatchObject({ 'record-id': failed.id, status: 'failed' });
    expect(result.summary).toContain(failed.id);
  });

  it('reports a record that had failed before, for which the CLI names no balance', async () => {
    const failed = unreached({ status: 'failed', replayed: true });
    const { balance_after_usd_micros: balance, ...withoutBalance } = failed;
    expect(balance).toBeDefined();
    const result = await step(
      { exitCode: 1, stdout: printed(withoutBalance), stderr: cliError(1, 'it failed for good') },
      receiptOf(failed),
    );
    expect(result.failure).toBe('integrity: it failed for good');
    expect(result.outputs).toMatchObject({ 'record-id': failed.id, 'balance-usd': '' });
    expect(result.summary).not.toContain('Balance');
  });

  it('sets no outputs when the CLI fails before the publish', async () => {
    const result = await step(
      { exitCode: 1, stderr: cliError(1, 'quoted price exceeds --max-usd') },
      null,
    );
    expect(result.failure).toBe('integrity: quoted price exceeds --max-usd');
    expect(result.outputs).toEqual({});
  });

  it('passes nothing on when the summary and the receipt cannot both be trusted', async () => {
    const good = printed(singleItem);
    const cases: [string, AttestReceipt | string | null][] = [
      [good, null],
      [good, 'not json'],
      [good, receiptOf(singleItem, { poe_id: 'poe_other' })],
      [good, receiptOf(singleItem, { tx_hash: 'b'.repeat(64) })],
      [good, receiptOf(singleItem, { wait: { reached: false } })],
      [good, receiptOf(singleItem, { signer_ed25519: '$(id)' })],
      [printed({ ...singleItem, tx_hash: '$(id)' }), receiptOf(singleItem, { tx_hash: '$(id)' })],
      ['', receiptOf(singleItem)],
    ];
    for (const [stdout, receipt] of cases) {
      const result = await step({ stdout }, receipt);
      expect(result.failure).toMatch(/^integrity: /);
      expect(result.outputs).toEqual({});
      expect(result.summary).toBe('');
    }
  });

  it('never takes the receipt of an earlier step for its own', async () => {
    writeFileSync(join(workspace, 'poe-receipt.json'), JSON.stringify(receiptOf(singleItem)));
    const result = await step({ stdout: printed(singleItem) }, null);
    expect(result.failure).toMatch(/was not written/);
  });

  it('creates the directory the receipt goes to', async () => {
    const result = await step({ stdout: printed(singleItem) }, receiptOf(singleItem), {
      'receipt-out': 'reports/today/poe.json',
    });
    expect(result.failure).toBeNull();
    expect(dirname(result.outputs['receipt-path'] ?? '')).toBe(join(workspace, 'reports/today'));
  });
});

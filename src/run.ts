// The orchestrator: read inputs, acquire the CLI, spawn it, interpret the
// outcome, publish outputs / summary / artifact / release, and decide the step's
// success. The result-interpretation seam (`interpretResult`) is factored out so
// the outcome mapping can be tested against a canned spawn result.

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import * as core from '@actions/core';

import { acquireCli } from './acquire';
import { attachToRelease } from './release';
import { uploadArtifacts } from './artifact';
import { readInputs, type Config } from './inputs';
import {
  buildOutputs,
  crossCheckReceipt,
  failureMessage,
  parseSummary,
  type ActionOutputs,
  type AttestReceipt,
  type AttestSummary,
} from './outcome';
import { buildArgs, buildChildEnv, spawnCli, type SpawnFn, type SpawnResult } from './run-cli';
import { writeStepSummary } from './summary';
import { errorMessage } from './util';

/** Dependencies the orchestrator injects; overridden in tests. */
export interface RunDeps {
  spawn: SpawnFn;
}

const defaultDeps: RunDeps = { spawn: spawnCli };

/** What a run published, whether or not the step succeeds. */
export interface PublishedRecord {
  summary: AttestSummary;
  receipt: AttestReceipt;
  outputs: ActionOutputs;
}

/** The interpreted result of one CLI run. */
export type InterpretedOutcome =
  | ({ kind: 'success' | 'pending' } & PublishedRecord)
  // `published` is set when the record went out, and was paid for, before the
  // failure: its id must reach the user although the step fails.
  | { kind: 'failure'; message: string; published: PublishedRecord | null };

async function readReceipt(receiptPath: string): Promise<AttestReceipt | null> {
  try {
    return JSON.parse(await fs.readFile(receiptPath, 'utf8')) as AttestReceipt;
  } catch {
    return null;
  }
}

/**
 * Interpret a spawn result. Exit 0 is success and exit 3 is pending (the record
 * is published, its target state not reached yet). Any other exit is a failure;
 * the CLI still prints its summary when the failure came after the publish.
 */
export async function interpretResult(
  config: Config,
  result: SpawnResult,
): Promise<InterpretedOutcome> {
  const ended = result.signal === null && (result.exitCode === 0 || result.exitCode === 3);
  const cliFailure = failureMessage(result.exitCode, result.stderr, result.signal);
  const fail = (message: string): InterpretedOutcome => ({
    kind: 'failure',
    message: ended ? `integrity: ${message}` : `${cliFailure} (${message})`,
    published: null,
  });

  let summary: AttestSummary | null;
  try {
    summary = parseSummary(result.stdout);
  } catch (error) {
    return fail(errorMessage(error));
  }
  if (summary === null) {
    return ended
      ? fail('the CLI printed no JSON summary')
      : { kind: 'failure', message: cliFailure, published: null };
  }

  // The action always passes --receipt-out, so once a record is published the
  // receipt must exist and agree with the summary. Absence or a mismatch means
  // our own outputs are inconsistent, and none of them is passed on.
  const receipt = await readReceipt(config.receiptOut);
  if (receipt === null) {
    return fail(
      `record ${summary.id} was published, but the attest receipt at ${config.receiptOut} was not written or could not be parsed`,
    );
  }
  const mismatch = crossCheckReceipt(summary, receipt);
  if (mismatch !== null) return fail(mismatch);

  const published = { summary, receipt, outputs: buildOutputs(summary, receipt, config) };
  if (!ended) return { kind: 'failure', message: cliFailure, published };
  return { kind: result.exitCode === 3 ? 'pending' : 'success', ...published };
}

function setOutputs(outputs: ActionOutputs): void {
  for (const [name, value] of Object.entries(outputs)) core.setOutput(name, value);
}

/** What to tell the user about a record whose target state was not reached. */
function pendingMessage(config: Config, { summary }: PublishedRecord): string {
  const reason =
    summary.wait_error === undefined
      ? `wait '${config.wait}' timed out after ${config.timeout}s`
      : `its progress could not be followed: ${summary.wait_error}`;
  return `Record ${summary.id} is published but still pending (${reason}). The gateway keeps working on it.`;
}

/** Run the action end to end. */
export async function run(deps: RunDeps = defaultDeps): Promise<void> {
  const config = readInputs();
  const binaryPath = await acquireCli(config);

  // A receipt left by an earlier step must never pass for this run's, and the
  // action owns the certificates directory: recreate it empty so no stale or
  // planted (symlinked) entry can be uploaded or attached.
  await fs.rm(config.receiptOut, { force: true });
  await fs.mkdir(path.dirname(config.receiptOut), { recursive: true });
  if (config.certificates) {
    await fs.rm(config.certificatesDir, { recursive: true, force: true });
    await fs.mkdir(config.certificatesDir, { recursive: true });
  }

  core.info(`Running cardanowall attest (${config.mode} mode) ...`);
  const result = await deps.spawn(binaryPath, buildArgs(config), {
    cwd: config.workingDirectory,
    env: buildChildEnv(process.env, config.apiKey),
    stdin: config.seed,
  });

  const outcome = await interpretResult(config, result);
  const published = outcome.kind === 'failure' ? outcome.published : outcome;
  if (published !== null) {
    setOutputs(published.outputs);
    await writeStepSummary({ ...published, kind: outcome.kind });
    core.setOutput('artifact-name', (await uploadArtifacts(config, published.summary)) ?? '');
  }

  if (outcome.kind === 'failure') {
    core.setFailed(outcome.message);
    return;
  }
  await attachToRelease(config, outcome.summary);

  if (outcome.kind === 'pending') {
    const message = pendingMessage(config, outcome);
    if (config.failOnTimeout) core.setFailed(message);
    else core.warning(message);
  }
}

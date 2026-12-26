// Parsing the CLI's machine output and mapping it to the action's outputs. The
// `--json` stdout summary is the success/pending contract; the `{"error":{…}}`
// stderr object is the failure contract; the receipt file carries the signer.

import type { Config } from './inputs';
import { microsToUsd } from './usd';
import { explorerUrl, verifyUrl } from './urls';

/** The single-line `--json` stdout summary from `cardanowall attest`. */
export interface AttestSummary {
  mode: string;
  record: string;
  id: string;
  tx_hash: string | null;
  status: string;
  item_sha2_256?: string;
  root?: string;
  leaf_count?: number;
  ar_uri?: string;
  price_usd_micros?: string;
  /** Absent when the gateway answered with a record that had failed before. */
  balance_after_usd_micros?: string;
  replayed: boolean;
  manifest_path?: string;
  manifest_sha2_256?: string;
  receipt_path?: string;
  certificates_written?: number;
  wait_target: string;
  wait_reached: boolean;
  /** Why the wait ended early although the record is published, when it did. */
  wait_error?: string;
}

/** The fields of the receipt file the action reads (the signer is receipt-only). */
export interface AttestReceipt {
  poe_id?: string;
  tx_hash?: string | null;
  status?: string;
  signer_ed25519?: string;
  signed?: boolean;
  wait?: { reached?: boolean; timed_out?: boolean };
}

/** The structured CLI error printed to stderr in `--json` mode. */
export interface CliErrorJson {
  code: number;
  message: string;
  command: string;
}

/** The full output surface the action sets. Keys are the literal output names. */
export interface ActionOutputs {
  tx: string;
  root: string;
  'leaf-count': string;
  'ar-uri': string;
  'record-id': string;
  status: string;
  'price-usd': string;
  'balance-usd': string;
  replayed: string;
  signer: string;
  'verify-url': string;
  'explorer-url': string;
  'receipt-path': string;
  'manifest-path': string;
  'certificates-dir': string;
  'wait-target': string;
  'wait-reached': string;
  'timed-out': string;
}

/** Try to JSON-parse a string into an object, returning null on any failure. */
function tryParseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === 'object') return value as Record<string, unknown>;
  } catch {
    // fall through
  }
  return null;
}

/** What each summary field has to look like, and whether it may be absent. */
interface FieldRule {
  type: 'string' | 'number' | 'boolean';
  optional: boolean;
  pattern?: RegExp;
}

const HEX64 = /^[0-9a-f]{64}$/;
const MICROS = /^-?[0-9]{1,20}$/;

/**
 * The gateway is chosen by the user and trusted by nobody: several of these
 * values are its words, passed on by the CLI. They end up in step outputs, which
 * workflows paste into shell commands, and in the markdown of the job summary,
 * so each is held to its exact form here, before any of them is used.
 */
const SUMMARY_FIELDS: Record<string, FieldRule> = {
  mode: { type: 'string', optional: false, pattern: /^[a-z][a-z-]{0,31}$/ },
  record: { type: 'string', optional: false, pattern: /^(items|merkle)$/ },
  id: { type: 'string', optional: false, pattern: /^poe_[0-9a-hj-km-np-tv-z]{26}$/ },
  tx_hash: { type: 'string', optional: true, pattern: HEX64 },
  status: { type: 'string', optional: false, pattern: /^[a-z][a-z_-]{0,63}$/ },
  item_sha2_256: { type: 'string', optional: true, pattern: HEX64 },
  root: { type: 'string', optional: true, pattern: HEX64 },
  leaf_count: { type: 'number', optional: true },
  ar_uri: { type: 'string', optional: true, pattern: /^ar:\/\/[A-Za-z0-9_-]{1,128}$/ },
  price_usd_micros: { type: 'string', optional: true, pattern: MICROS },
  balance_after_usd_micros: { type: 'string', optional: true, pattern: MICROS },
  replayed: { type: 'boolean', optional: false },
  manifest_path: { type: 'string', optional: true },
  certificates_written: { type: 'number', optional: true },
  wait_target: { type: 'string', optional: false, pattern: /^(confirmed|submitted)$/ },
  wait_reached: { type: 'boolean', optional: false },
  wait_error: { type: 'string', optional: true },
};

function checkSummary(value: Record<string, unknown>): AttestSummary {
  for (const [name, rule] of Object.entries(SUMMARY_FIELDS)) {
    const field = value[name];
    if (field === undefined || field === null) {
      if (rule.optional) continue;
      throw new Error(`the CLI JSON summary has no ${name}`);
    }
    const wellFormed =
      typeof field === rule.type &&
      (rule.type !== 'number' || (Number.isSafeInteger(field) && (field as number) >= 0)) &&
      (rule.pattern === undefined || rule.pattern.test(field as string));
    if (!wellFormed) {
      throw new Error(`the CLI JSON summary has a malformed ${name}: ${JSON.stringify(field)}`);
    }
  }
  return value as unknown as AttestSummary;
}

/**
 * Read the CLI's `--json` summary from captured stdout: the last line that is a
 * JSON object with an `id`, so a stray line around it never defeats the parse.
 * Returns null when there is none, and throws when one is there but malformed.
 */
export function parseSummary(stdout: string): AttestSummary | null {
  for (const line of stdout.split('\n').reverse()) {
    const parsed = tryParseObject(line);
    if (parsed !== null && 'id' in parsed) return checkSummary(parsed);
  }
  return null;
}

/**
 * Extract the structured `{"error":{…}}` object from captured stderr, scanning
 * from the last line (progress chatter precedes it). Returns null when no
 * structured error is present so the caller can fall back to the raw tail.
 */
export function parseCliError(stderr: string): CliErrorJson | null {
  const lines = stderr.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i]?.trim();
    if (line === undefined || line === '') continue;
    const parsed = tryParseObject(line);
    const error = parsed?.['error'];
    if (error !== null && typeof error === 'object' && error !== undefined) {
      const e = error as Record<string, unknown>;
      const code = e['code'];
      const message = e['message'];
      const command = e['command'];
      if (typeof message === 'string' && typeof code === 'number') {
        return { code, message, command: typeof command === 'string' ? command : 'attest' };
      }
    }
  }
  return null;
}

/** Human label for a CLI exit code, used to prefix a failure message. */
export function exitClass(code: number): string {
  switch (code) {
    case 1:
      return 'integrity';
    case 2:
      return 'network';
    case 4:
      return 'usage';
    default:
      return `exit ${code}`;
  }
}

/**
 * Compose a failure message for a non-recoverable CLI exit (1/2/4). Prefers the
 * structured error's message, falling back to the last non-empty stderr line.
 */
export function failureMessage(
  exitCode: number,
  stderr: string,
  signal: NodeJS.Signals | null = null,
): string {
  if (signal !== null) return `cardanowall attest was stopped by ${signal}`;
  const structured = parseCliError(stderr);
  if (structured !== null) return `${exitClass(exitCode)}: ${structured.message}`;
  const tail = stderr
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .pop();
  return `${exitClass(exitCode)}: cardanowall attest exited ${exitCode}${tail !== undefined ? `, ${tail}` : ''}`;
}

/** Map a parsed summary + receipt to the action's output surface. */
export function buildOutputs(
  summary: AttestSummary,
  receipt: AttestReceipt,
  config: Config,
): ActionOutputs {
  const tx = summary.tx_hash ?? '';
  const certificatesWritten = summary.certificates_written ?? 0;
  return {
    tx,
    root: summary.root ?? '',
    'leaf-count': summary.leaf_count === undefined ? '' : String(summary.leaf_count),
    'ar-uri': summary.ar_uri ?? '',
    'record-id': summary.id,
    status: summary.status,
    'price-usd':
      summary.price_usd_micros === undefined ? '' : microsToUsd(summary.price_usd_micros),
    'balance-usd':
      summary.balance_after_usd_micros === undefined
        ? ''
        : microsToUsd(summary.balance_after_usd_micros),
    replayed: String(summary.replayed),
    signer: receipt.signer_ed25519 ?? '',
    'verify-url': verifyUrl(config.verifyBase, tx || null),
    'explorer-url': explorerUrl(config.network, tx || null),
    'receipt-path': config.receiptOut,
    'manifest-path': summary.manifest_path ?? '',
    'certificates-dir': certificatesWritten > 0 ? config.certificatesDir : '',
    'wait-target': summary.wait_target,
    'wait-reached': String(summary.wait_reached),
    'timed-out': String(receipt.wait?.timed_out === true),
  };
}

/**
 * Cross-check the receipt file against the stdout summary. The action always
 * asks for a receipt, so whenever a record was published it must exist and agree
 * with the summary on the record id, transaction hash, and wait state; a
 * mismatch means our own outputs are internally inconsistent. Returns an error
 * message, or null when the receipt is consistent.
 */
export function crossCheckReceipt(summary: AttestSummary, receipt: AttestReceipt): string | null {
  if (receipt.poe_id !== summary.id) {
    return `receipt poe_id (${receipt.poe_id ?? 'absent'}) does not match the summary record id (${summary.id})`;
  }
  const receiptTx = receipt.tx_hash ?? null;
  const summaryTx = summary.tx_hash ?? null;
  if (receiptTx !== summaryTx) {
    return `receipt tx_hash (${receiptTx ?? 'none'}) does not match the summary tx (${summaryTx ?? 'none'})`;
  }
  if (receipt.wait?.reached !== summary.wait_reached) {
    return `receipt wait.reached (${String(receipt.wait?.reached)}) does not match the summary wait_reached (${String(summary.wait_reached)})`;
  }
  const signer = receipt.signer_ed25519;
  if (signer !== undefined && !(typeof signer === 'string' && HEX64.test(signer))) {
    return 'receipt signer_ed25519 is not a 64-hex public key';
  }
  return null;
}

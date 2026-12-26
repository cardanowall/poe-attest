// Canned CLI results shared by the tests: a summary per record kind and the
// receipt that agrees with it.

import type { AttestReceipt, AttestSummary } from './outcome';

export const TX = 'a'.repeat(64);
export const SIGNER = '11'.repeat(32);

export const singleItem: AttestSummary = {
  mode: 'leaves',
  record: 'items',
  id: 'poe_01h9x5v8q2k3m4n5p6r7s8t9va',
  tx_hash: TX,
  status: 'confirmed',
  item_sha2_256: 'ab'.repeat(32),
  price_usd_micros: '1500000',
  balance_after_usd_micros: '5000000',
  replayed: false,
  receipt_path: '/work/poe-receipt.json',
  wait_target: 'confirmed',
  wait_reached: true,
};

export const merkle: AttestSummary = {
  mode: 'paths',
  record: 'merkle',
  id: 'poe_01h9x5v8q2k3m4n5p6r7s8t9vb',
  tx_hash: TX,
  status: 'confirmed',
  root: 'cd'.repeat(32),
  leaf_count: 5,
  ar_uri: `ar://${'K'.repeat(43)}`,
  price_usd_micros: '3000000',
  balance_after_usd_micros: '2000000',
  replayed: false,
  manifest_path: '/work/poe-manifest.json',
  manifest_sha2_256: 'ef'.repeat(32),
  receipt_path: '/work/poe-receipt.json',
  certificates_written: 5,
  wait_target: 'confirmed',
  wait_reached: true,
};

/** The summary of a record whose target state was not reached. */
export function unreached(overrides: Partial<AttestSummary> = {}): AttestSummary {
  return {
    ...singleItem,
    tx_hash: null,
    status: 'submitting',
    wait_reached: false,
    ...overrides,
  };
}

export function receiptOf(
  summary: AttestSummary,
  overrides: Partial<AttestReceipt> = {},
): AttestReceipt {
  return {
    poe_id: summary.id,
    tx_hash: summary.tx_hash,
    status: summary.status,
    signed: false,
    wait: {
      reached: summary.wait_reached,
      timed_out: !summary.wait_reached && summary.wait_error === undefined,
    },
    ...overrides,
  };
}

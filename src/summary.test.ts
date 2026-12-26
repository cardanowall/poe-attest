import { describe, expect, it } from 'vitest';

import type { Config } from './inputs';
import { buildOutputs, type AttestReceipt, type AttestSummary } from './outcome';
import { buildSummaryMarkdown, type SummaryInput } from './summary';
import { merkle, receiptOf, SIGNER, singleItem, TX, unreached } from './test-support';

function config(overrides: Partial<Config> = {}): Config {
  return {
    verifyBase: 'https://cardanowall.com',
    network: 'mainnet',
    receiptOut: '/work/poe-receipt.json',
    certificatesDir: '/work/poe-certificates',
    ...overrides,
  } as unknown as Config;
}

function render(
  summary: AttestSummary,
  kind: SummaryInput['kind'] = 'success',
  receipt: AttestReceipt = receiptOf(summary),
): string {
  return buildSummaryMarkdown({ kind, summary, outputs: buildOutputs(summary, receipt, config()) });
}

describe('buildSummaryMarkdown', () => {
  it('links a single item to its transaction and shows what it cost', () => {
    const md = render(singleItem);
    expect(md).toContain(singleItem.id);
    expect(md).toContain('$1.50');
    expect(md).toContain('$5.00');
    expect(md).toContain(`https://cardanoscan.io/transaction/${TX}`);
    expect(md).toContain(`https://cardanowall.com/m/${TX}`);
  });

  it('links the leaves list of a Merkle record', () => {
    expect(render(merkle)).toContain(`https://arweave.net/${'K'.repeat(43)}`);
    expect(render(singleItem)).not.toContain('arweave.net');
  });

  it('puts an alert with the record id on top unless the target state was reached', () => {
    const summary = unreached();
    expect(render(summary, 'pending')).toMatch(/> \[!WARNING\]\n.*poe_/);
    expect(render(summary, 'failure')).toMatch(/> \[!CAUTION\]\n.*poe_/);
    expect(render(singleItem)).not.toContain('> [!');
  });

  it('claims no price for a replayed run', () => {
    const replayed: AttestSummary = { ...singleItem, replayed: true };
    delete replayed.price_usd_micros;
    expect(render(replayed)).toContain('nothing debited');
  });

  it('shows the signer only when the record is signed', () => {
    const signed = receiptOf(singleItem, { signer_ed25519: SIGNER, signed: true });
    expect(render(singleItem, 'success', signed)).toContain(SIGNER.slice(0, 12));
    expect(render(singleItem)).not.toContain(SIGNER.slice(0, 12));
  });
});

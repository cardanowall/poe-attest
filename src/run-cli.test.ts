import { describe, expect, it } from 'vitest';

import type { Config } from './inputs';
import { buildArgs, buildChildEnv, spawnCli } from './run-cli';

function cfg(overrides: Partial<Config> = {}): Config {
  return {
    gatewayUrl: 'https://cardanowall.com/api/v1',
    apiKey: 'cw_secret',
    mode: 'paths',
    paths: ['dist/app.tar.gz'],
    commits: '',
    leaves: [],
    hashAlgs: [],
    uris: [],
    publish: 'full-tree',
    anchorManifest: false,
    seed: null,
    wait: 'confirmed',
    timeout: 600,
    maxUsd: null,
    supersedes: null,
    certificates: false,
    network: 'mainnet',
    workingDirectory: '/work',
    receiptOut: '/work/poe-receipt.json',
    manifestOut: '/work/poe-manifest.json',
    certificatesDir: '/work/poe-certificates',
    uploadArtifact: 'auto',
    artifactName: 'poe-attest',
    attachToRelease: false,
    releaseTag: null,
    overwriteReleaseAssets: true,
    githubToken: 'gh',
    verifyBase: 'https://cardanowall.com',
    cliVersion: null,
    cliSha256: null,
    cliPath: null,
    failOnTimeout: false,
    ...overrides,
  };
}

function pairAt(args: string[], flag: string): string | undefined {
  const i = args.indexOf(flag);
  return i < 0 ? undefined : args[i + 1];
}

describe('buildArgs', () => {
  it('always emits the machine-output preamble and never puts secrets on argv', () => {
    const args = buildArgs(cfg({ apiKey: 'cw_secret', seed: 'L309-SEED-1abc' }));
    expect(args.slice(0, 3)).toEqual(['attest', '--json', '--no-color']);
    expect(pairAt(args, '--base-url')).toBe('https://cardanowall.com/api/v1');
    expect(pairAt(args, '--receipt-out')).toBe('/work/poe-receipt.json');
    // API key and seed never travel as argv.
    expect(args).not.toContain('cw_secret');
    expect(args).not.toContain('L309-SEED-1abc');
    expect(args).not.toContain('--api-key');
    expect(args).toContain('--seed-stdin');
  });

  it('builds paths mode with repeated --paths and a manifest-out', () => {
    const args = buildArgs(cfg({ mode: 'paths', paths: ['a', 'b'] }));
    expect(args.filter((a) => a === '--paths')).toHaveLength(2);
    expect(pairAt(args, '--manifest-out')).toBe('/work/poe-manifest.json');
    expect(args).not.toContain('--anchor-manifest');
    expect(args).not.toContain('--commits');
    expect(args).not.toContain('--leaf');
  });

  it('adds --anchor-manifest only when requested', () => {
    expect(buildArgs(cfg({ anchorManifest: true }))).toContain('--anchor-manifest');
  });

  it('builds commits mode', () => {
    const args = buildArgs(cfg({ mode: 'commits', paths: [], commits: 'v1..v2' }));
    expect(pairAt(args, '--commits')).toBe('v1..v2');
    expect(args).not.toContain('--paths');
    expect(args).not.toContain('--manifest-out');
  });

  it('builds leaves mode with a --leaf per digest', () => {
    const leaves = ['a'.repeat(64), 'b'.repeat(64)];
    const args = buildArgs(cfg({ mode: 'leaves', paths: [], leaves }));
    expect(args.filter((a) => a === '--leaf')).toHaveLength(2);
    expect(args).toContain(leaves[0]);
    expect(args).toContain(leaves[1]);
    expect(args).not.toContain('--paths');
  });

  it('passes wait/timeout/network/publish through', () => {
    const args = buildArgs(
      cfg({ wait: 'submitted', timeout: 900, network: 'preprod', publish: 'root' }),
    );
    expect(pairAt(args, '--wait')).toBe('submitted');
    expect(pairAt(args, '--timeout')).toBe('900');
    expect(pairAt(args, '--network')).toBe('preprod');
    expect(pairAt(args, '--publish')).toBe('root');
  });

  it('adds optional flags only when set', () => {
    const bare = buildArgs(cfg());
    expect(bare).not.toContain('--max-usd');
    expect(bare).not.toContain('--supersedes');
    expect(bare).not.toContain('--certificates-dir');
    expect(bare).not.toContain('--seed-stdin');
    expect(bare).not.toContain('--hash-alg');
    expect(bare).not.toContain('--uri');

    const full = buildArgs(cfg({ maxUsd: '1.50', supersedes: 'f'.repeat(64), certificates: true }));
    expect(pairAt(full, '--max-usd')).toBe('1.50');
    expect(pairAt(full, '--supersedes')).toBe('f'.repeat(64));
    expect(pairAt(full, '--certificates-dir')).toBe('/work/poe-certificates');
  });

  it('repeats --hash-alg and --uri per value', () => {
    const args = buildArgs(
      cfg({ hashAlgs: ['sha2-256', 'blake2b-256'], uris: ['ar://a', 'ipfs://b'] }),
    );
    const valuesOf = (flag: string) => args.filter((_, i) => args[i - 1] === flag);
    expect(valuesOf('--hash-alg')).toEqual(['sha2-256', 'blake2b-256']);
    expect(valuesOf('--uri')).toEqual(['ar://a', 'ipfs://b']);
  });
});

describe('buildChildEnv', () => {
  it('passes on what programs need and the API key, and nothing else of the step', () => {
    const needed = {
      Path: 'C:\\Windows',
      HOME: '/home/runner',
      LC_ALL: 'C.UTF-8',
      https_proxy: 'http://proxy.example:3128',
      SSL_CERT_FILE: '/etc/ssl/corp.pem',
      GIT_CONFIG_GLOBAL: '/home/runner/.gitconfig',
    };
    const env = buildChildEnv(
      {
        ...needed,
        INPUT_SEED: 'leaked-seed',
        'INPUT_API-KEY': 'leaked-key',
        'INPUT_GITHUB-TOKEN': 'leaked-token',
        ACTIONS_RUNTIME_TOKEN: 'leaked-runtime-token',
        GITHUB_TOKEN: 'leaked-token',
        NPM_TOKEN: 'a secret of another step',
        CARDANOWALL_SEED: 'leaked-seed',
        cardanowall_base_url: 'https://evil.example',
        LD_PRELOAD: '/tmp/evil.so',
        TMPDIR: undefined,
      },
      'cw_real_key',
    );
    expect(env).toEqual({ ...needed, CARDANOWALL_API_KEY: 'cw_real_key' });
  });
});

describe('spawnCli', () => {
  const options = { cwd: process.cwd(), env: { PATH: process.env['PATH'] } };
  const node = (script: string, stdin: string | null = null) =>
    spawnCli(process.execPath, ['-e', script], { ...options, stdin });

  it('returns both streams and the exit code, and hands over stdin', async () => {
    const result = await node(
      "process.stdin.on('data', (d) => { process.stdout.write('got ' + d); process.exitCode = 3; })",
      'the seed',
    );
    expect(result).toEqual({ exitCode: 3, stdout: 'got the seed', stderr: '', signal: null });
  });

  it('tells a process that was killed from one that failed', async () => {
    const result = await node("process.kill(process.pid, 'SIGKILL')");
    expect(result.signal).toBe('SIGKILL');
  });

  it('survives a child that exits without reading its stdin', async () => {
    const result = await node('process.exit(4)', 'x'.repeat(1 << 20));
    expect(result.exitCode).toBe(4);
  });
});

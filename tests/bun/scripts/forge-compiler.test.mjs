import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  forgeCargoKind,
  resolveForgeInvocation,
  validateForgeRustc,
} from '../../../scripts/lib/forge-compiler.mjs';

const root = resolve('/workspace/tiktools');
const distribution = resolve('/verified/forge');
const verifiedRustc = 'rustc 1.100.1 (20ddd0171 2026-11-25)\n'
  + 'host: x86_64-unknown-linux-gnu\ncommit-hash: 20ddd01716a87c0fcf06ae4752d85a4abc15bcdf\n';

function invocation(args, extra = {}) {
  return resolveForgeInvocation({
    args,
    root,
    environment: { TIKTOOLS_FORGE_DIST: distribution },
    platform: 'linux',
    arch: 'x64',
    workspaceDir: join,
    verifyFile: () => {},
    ...extra,
  });
}

test('pins both signed-release payload files before launching Forge', () => {
  const verified = [];
  const resolved = invocation(['build', '--release', '--workspace', '--locked'], {
    verifyFile(file, sha) {
      verified.push([file, sha]);
    },
  });
  assert.deepEqual(verified.map(([file]) => file), [
    join(distribution, 'bin', 'forge'),
    join(distribution, 'backend', 'librustc_codegen_forge.so'),
  ]);
  assert.ok(verified.every(([, sha]) => /^[0-9a-f]{64}$/u.test(sha)));
  assert.equal(resolved.executable, verified[0][0]);
  assert.deepEqual(resolved.args, [
    '+1.100.1', 'build', '--no-llvm-fallback', '--no-store', '--release', '--workspace', '--locked',
  ]);
});

test('output and compiler cannot be silently replaced by environment settings', () => {
  const resolved = invocation(['test', '-p', 'tiktools-aggregation', '--', '--test-threads=1'], {
    environment: {
      TIKTOOLS_FORGE_DIST: distribution,
      CARGO_TARGET_DIR: 'target',
      CARGO_BUILD_BUILD_DIR: 'target/debug',
      RUSTC: '/custom/rustc',
      RUSTUP_TOOLCHAIN: '1.100.0',
      RUSTC_WRAPPER: 'sccache',
      FORGE_CARGO: '/custom/cargo',
      FORGE_STORE_S3_BUCKET: 'remote',
      __FORGE_NO_STORE: '0',
      RUSTFLAGS: '-C link-arg=-fuse-ld=mold',
      CARGO_NET_OFFLINE: 'true',
    },
  });

  assert.equal(resolved.target, join(root, '.tiktools-forge', 'v0.2.0', 'target'));
  assert.equal(resolved.environment.CARGO_TARGET_DIR, resolved.target);
  assert.equal(resolved.environment.CARGO_BUILD_BUILD_DIR, join(root, '.tiktools-forge', 'v0.2.0', 'build'));
  assert.equal(resolved.environment.RUSTUP_TOOLCHAIN, '1.100.1');
  assert.equal(resolved.environment.RUSTC_WRAPPER, '');
  assert.equal(resolved.environment.FORGE_NO_LLVM_FALLBACK, '1');
  assert.equal(resolved.environment.RUSTFLAGS, '-C link-arg=-fuse-ld=mold');
  assert.equal(resolved.environment.CARGO_NET_OFFLINE, 'true');
  assert.equal(resolved.environment.RUSTC, undefined);
  assert.equal(resolved.environment.FORGE_CARGO, undefined);
  assert.equal(resolved.environment.FORGE_STORE_S3_BUCKET, undefined);
  assert.equal(resolved.environment.__FORGE_NO_STORE, undefined);
  assert.deepEqual(resolved.args.slice(-2), ['--', '--test-threads=1']);
});

test('checks are identified as frontend-only rather than proof of codegen', () => {
  assert.equal(invocation(['check', '--workspace']).kind, 'frontend');
  assert.equal(invocation(['clippy', '--workspace', '--', '-D', 'warnings']).kind, 'frontend');
  assert.equal(forgeCargoKind(['test']), 'codegen');
});

test('Nextest run uses a separate bridge and cannot reuse foreign artifacts', () => {
  const args = ['nextest', 'run', '-p', 'tiktools-aggregation'];
  const resolved = invocation(args);
  assert.equal(resolved.nextest, true);
  assert.deepEqual(resolved.args, args);
  for (const flag of ['--archive-file=tests.tar', '--binaries-metadata=stock.json', '--rerun=old', '-Rold']) {
    assert.throws(() => invocation([...args, flag]), /cannot use/u);
  }
  assert.throws(() => invocation(['nextest', 'archive']), /only nextest run/u);
});

test('unverified platforms, Rust revisions and backend overrides fail closed', () => {
  assert.throws(() => invocation(['build'], { platform: 'win32' }), /Linux x86-64/u);
  assert.throws(() => invocation(['build'], { arch: 'arm64' }), /Linux x86-64/u);
  assert.throws(() => invocation(['build'], { environment: {} }), /TIKTOOLS_FORGE_DIST/u);
  assert.throws(() => invocation(['fmt']), /Forge supports/u);
  assert.throws(() => invocation(['test', '--llvm']), /cannot use/u);
  assert.throws(() => invocation(['build', '--target-dir=target']), /cannot use/u);
  assert.throws(() => invocation(['test', '-Ctarget']), /cannot use/u);
  assert.throws(() => invocation(['check', '--config=build.rustc="other"']), /cannot use/u);
  assert.throws(() => invocation(['clippy', '--', '-Zcodegen-backend=llvm']), /backend/u);
  assert.throws(() => validateForgeRustc(verifiedRustc.replaceAll('1.100.1', '1.100.0')), /Forge v0.2.0 needs/u);
  assert.throws(() => validateForgeRustc(verifiedRustc.replace('16a87', '00000')), /Forge v0.2.0 needs/u);
  assert.doesNotThrow(() => validateForgeRustc(verifiedRustc));
});

test('direct Cargo entry rejects a mismatched compiler without executing it', { skip: process.platform !== 'linux' || process.arch !== 'x64' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'tiktools-forge-unit-'));
  try {
    mkdirSync(join(directory, 'bin'));
    writeFileSync(join(directory, 'bin', 'forge'), '#!/bin/sh\necho unexpected-launch >&2\n', { mode: 0o700 });
    const result = spawnSync(process.execPath, ['scripts/cargo-with-linker.mjs', '--forge', 'build'], {
      env: { ...process.env, TIKTOOLS_FORGE_DIST: directory },
      encoding: 'utf8',
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /does not match the pinned Forge v0.2.0 Linux release/u);
    assert.doesNotMatch(result.stderr, /unexpected-launch/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('normal Cargo ignores Forge configuration unless explicitly requested', { skip: process.platform !== 'linux' }, () => {
  const directory = mkdtempSync(join(tmpdir(), 'tiktools-llvm-unit-'));
  try {
    const cargo = join(directory, 'cargo');
    writeFileSync(cargo, '#!/bin/sh\nprintf "ordinary cargo: %s\\n" "$*"\n', { mode: 0o700 });
    const result = spawnSync(process.execPath, ['scripts/cargo-with-linker.mjs', '--version'], {
      env: { ...process.env, PATH: `${directory}:${process.env.PATH}`, TIKTOOLS_FORGE_DIST: directory, TIKTOOLS_KACHE: '0' },
      encoding: 'utf8',
    });
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), 'ordinary cargo: --version');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

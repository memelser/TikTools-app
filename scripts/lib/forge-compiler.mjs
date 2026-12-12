import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { constants } from 'node:os';

export const FORGE_VERSION = 'v0.2.0';
export const FORGE_TOOLCHAIN = '1.100.1';
export const FORGE_HOST = 'x86_64-unknown-linux-gnu';
const FORGE_RUSTC = 'rustc 1.100.1 (20ddd0171 2026-11-25)';
const FORGE_RUSTC_COMMIT = '20ddd01716a87c0fcf06ae4752d85a4abc15bcdf';
const FORGE_RELEASE = '3d67651fed3d';
const NEXTEST = '0.9.136';
const FORGE_EXECUTABLE_SHA = '50ee01987371db76168d65e2c16782c7d10f523dda2146f6a1c5494b52cc85b8';
const FORGE_BACKEND_SHA = '48a6dac65f18d77f1f8fc48ebb79bf9cc2a757e6ae16a179a77d98233bcfde3a';

// GNU timeout manages the whole process group, including Cargo and rustc.
// Leave five seconds for termination without exceeding ten minutes.
const BUDGET_MS = 600_000;
const KILL_AFTER_SECONDS = 5;
const PRECHECK_TIMEOUT_MS = 5_000;
const TARGET_CODE_COMMANDS = new Set(['build', 'test', 'run', 'nextest']);
const FORGE_FRONTEND_COMMANDS = new Set(['check', 'clippy']);
const PINNED_FLAGS = new Set([
  '--config', '--manifest-path', '--target', '--target-dir', '--build-dir', '--jobs', '--power',
  '--llvm', '--fast', '--host-macros',
  '--archive-file', '--archive-format', '--cargo-metadata', '--binaries-metadata',
  '--workspace-remap', '--target-dir-remap', '--build-dir-remap', '--rerun', '--unit-graph',
  '--extract-to', '--extract-overwrite', '--persist-extract-tempdir',
]);
// Nextest sees the chosen Cargo executable only through CARGO. It invokes
// "test --no-run" for real builds and "metadata" for workspace discovery.
// Pass the verified path as data, never interpolate it as shell source.
const NEXTEST_CARGO_SHIM = `#!/bin/sh
set -eu
color=
case "\${1-}" in
  --color=auto|--color=always|--color=never) color=$1; shift ;;
esac
case "\${1-}" in
  test) shift; set -- test --no-llvm-fallback --no-store "$@" ;;
  metadata|-V|-vV|--version) ;;
  *) echo 'Unexpected Nextest Cargo command' >&2; exit 2 ;;
esac
if [ -n "$color" ]; then
  set -- "$color" "$@"
fi
exec "$TIKTOOLS_FORGE_EXECUTABLE" "$TIKTOOLS_FORGE_TOOLCHAIN" "$@"
`;
const ENV_OVERRIDES = new Set([
  'CARGO', 'RUSTC', 'RUSTDOC', 'RUSTC_WRAPPER', 'RUSTC_WORKSPACE_WRAPPER',
  'CARGO_BUILD_TARGET', 'CARGO_BUILD_RUSTC', 'CARGO_BUILD_RUSTDOC',
  'CARGO_BUILD_RUSTC_WRAPPER', 'CARGO_BUILD_RUSTC_WORKSPACE_WRAPPER',
  'CARGO_TARGET_DIR', 'CARGO_BUILD_TARGET_DIR', 'CARGO_BUILD_BUILD_DIR', 'CARGO_BUILD_JOBS',
]);

function verifiedFile(path, expectedSha) {
  const sha = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (sha !== expectedSha) {
    throw new Error(`${path} does not match the pinned Forge ${FORGE_VERSION} Linux release`);
  }
}

export function forgeCargoKind(args) {
  const [command] = args;
  if (!TARGET_CODE_COMMANDS.has(command) && !FORGE_FRONTEND_COMMANDS.has(command)) {
    throw new Error(
      'Forge supports build, test, run, check, clippy and nextest run here. Use the regular rust task for other Cargo commands.',
    );
  }
  if (command === 'nextest' && args[1] !== 'run') {
    throw new Error('the Forge Nextest bridge supports only nextest run');
  }
  // Leave test/libtest and application arguments untouched. Clippy also treats
  // everything after "--" as compiler arguments, so don't allow its own backend.
  const boundary = args.indexOf('--');
  for (const flag of args.slice(1, boundary < 0 ? args.length : boundary)) {
    if (PINNED_FLAGS.has(flag.split('=')[0]) || /^-[jCZR]/u.test(flag)) {
      throw new Error(`cannot use ${flag} in the isolated Forge task`);
    }
  }
  if (command === 'clippy' && boundary >= 0 && args.slice(boundary + 1).some((arg) =>
    /codegen-backend/u.test(arg))) {
    throw new Error('cannot select a different codegen backend in the Forge task');
  }
  return TARGET_CODE_COMMANDS.has(command) ? 'codegen' : 'frontend';
}

function realWorkspaceDir(root, ...parts) {
  // A pre-existing symlink can otherwise redirect experimental output into
  // an ordinary Cargo directory. Do not overwrite, remove, or follow it.
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    mkdirSync(path, { recursive: true, mode: 0o700 });
    if (realpathSync(path) !== path) throw new Error(`Forge output directory is redirected: ${path}`);
  }
  return path;
}

export function resolveForgeInvocation({
  args,
  root,
  environment,
  platform = process.platform,
  arch = process.arch,
  verifyFile = verifiedFile,
  workspaceDir = realWorkspaceDir,
}) {
  const kind = forgeCargoKind(args);
  if (platform !== 'linux' || arch !== 'x64') {
    throw new Error(`Forge ${FORGE_VERSION} is enabled only on Linux x86-64 (glibc); use the regular rust task here`);
  }
  const distribution = environment.TIKTOOLS_FORGE_DIST;
  if (!distribution || !isAbsolute(distribution)) {
    throw new Error('set TIKTOOLS_FORGE_DIST to the absolute path of the verified Forge release directory');
  }
  const executable = join(distribution, 'bin', 'forge');
  const backend = join(distribution, 'backend', 'librustc_codegen_forge.so');
  verifyFile(executable, FORGE_EXECUTABLE_SHA);
  verifyFile(backend, FORGE_BACKEND_SHA);

  const isolated = workspaceDir(root, '.tiktools-forge', FORGE_VERSION);
  const target = workspaceDir(isolated, 'target');
  const childEnvironment = Object.fromEntries(Object.entries(environment).filter(([key]) =>
    !key.startsWith('FORGE_') && !key.startsWith('__FORGE_') && !ENV_OVERRIDES.has(key),
  ));
  Object.assign(childEnvironment, {
    RUSTUP_TOOLCHAIN: FORGE_TOOLCHAIN,
    RUSTC_WRAPPER: '',
    RUSTC_WORKSPACE_WRAPPER: '',
    CARGO_TARGET_DIR: target,
    CARGO_BUILD_BUILD_DIR: workspaceDir(isolated, 'build'),
    CARGO_BUILD_JOBS: '1',
    // FORGE_OFFLINE stops Forge's network access. Cargo may still fetch locked
    // dependencies unless its caller requests offline mode.
    CARGO_NET_OFFLINE: environment.CARGO_NET_OFFLINE ?? 'false',
    FORGE_OFFLINE: '1',
    FORGE_HOME: workspaceDir(isolated, 'home'),
    FORGE_BACKEND: backend,
    FORGE_NO_LLVM_FALLBACK: '1',
    FORGE_NATIVE_CACHE: '0',
    FORGE_JOBS: '1',
    FORGE_THREADS: '1',
    FORGE_CODEGEN_THREADS: '1',
  });

  return {
    kind,
    executable,
    isolated,
    nextest: args[0] === 'nextest',
    target,
    environment: childEnvironment,
    // Forge-only flags go before Cargo's test/run "--" separator.
    args: args[0] === 'nextest'
      ? args
      : [`+${FORGE_TOOLCHAIN}`, args[0], '--no-llvm-fallback', '--no-store', ...args.slice(1)],
  };
}

export function validateForgeRustc(output) {
  const lines = output.trim().split(/\r?\n/u);
  if (lines[0] !== FORGE_RUSTC
      || !lines.includes(`commit-hash: ${FORGE_RUSTC_COMMIT}`)
      || !lines.includes(`host: ${FORGE_HOST}`)) {
    throw new Error(`Forge ${FORGE_VERSION} needs ${FORGE_RUSTC} for ${FORGE_HOST}; use the regular rust task here`);
  }
}

export async function runForge(args, environment, root) {
  const started = performance.now();
  const resolved = resolveForgeInvocation({ args, environment, root: realpathSync(root) });
  const rust = spawnSync('rustup', ['run', FORGE_TOOLCHAIN, 'rustc', '-vV'], {
    env: resolved.environment,
    encoding: 'utf8',
    timeout: PRECHECK_TIMEOUT_MS,
  });
  if (rust.status !== 0) {
    throw new Error(`cannot use the preinstalled Rust ${FORGE_TOOLCHAIN} toolchain for Forge: ${rust.error?.message ?? rust.stderr.trim()}`);
  }
  validateForgeRustc(rust.stdout);

  let command = resolved.executable;
  let shimDir;
  if (resolved.nextest) {
    const nextest = spawnSync('cargo-nextest', ['nextest', '--version'], {
      env: resolved.environment,
      encoding: 'utf8',
      timeout: PRECHECK_TIMEOUT_MS,
    });
    if (nextest.status !== 0 || !nextest.stdout.startsWith(`cargo-nextest ${NEXTEST} `)) {
      throw new Error(`Forge nextest run needs preinstalled cargo-nextest ${NEXTEST}`);
    }
    command = 'cargo-nextest';
    shimDir = mkdtempSync(join(resolved.isolated, 'nextest-'));
    const shim = join(shimDir, 'cargo');
    writeFileSync(shim, NEXTEST_CARGO_SHIM, { flag: 'wx', mode: 0o700 });
    Object.assign(resolved.environment, {
      CARGO: shim,
      TIKTOOLS_FORGE_EXECUTABLE: resolved.executable,
      TIKTOOLS_FORGE_TOOLCHAIN: `+${FORGE_TOOLCHAIN}`,
    });
  }

  const summary = resolved.kind === 'frontend' ? 'frontend only; no target codegen' : 'strict target codegen';
  console.error(`[cargo-with-linker] Forge ${FORGE_VERSION} (${FORGE_RELEASE}), Rust ${FORGE_TOOLCHAIN}: ${summary}`);
  console.error(`[cargo-with-linker] isolated output: ${resolved.target}; Cargo deadline: 10m`);
  const remainingSeconds = Math.floor((BUDGET_MS - (performance.now() - started)) / 1000);
  const child = spawn('timeout', [
    `--kill-after=${KILL_AFTER_SECONDS}s`, `${remainingSeconds - KILL_AFTER_SECONDS}s`, command, ...resolved.args,
  ], {
    cwd: root,
    env: resolved.environment,
    stdio: 'inherit',
  });

  const signals = new Map(['SIGINT', 'SIGTERM'].map((signal) => [signal, () => child.kill(signal)]));
  for (const [signal, handler] of signals) process.on(signal, handler);
  try {
    const status = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve(code ?? 128 + constants.signals[signal]));
    });
    if (status === 124) console.error('[cargo-with-linker] Forge exceeded its 10m budget');
    return status;
  } finally {
    for (const [signal, handler] of signals) process.off(signal, handler);
    if (shimDir) rmSync(shimDir, { recursive: true, force: true });
  }
}

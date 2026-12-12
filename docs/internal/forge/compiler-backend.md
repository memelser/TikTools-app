# Experimental Forge Rust compiler

[0xtlt/forge](https://github.com/0xtlt/forge) is a Rust code-generation backend.
It is separate from this repository's CI maintenance initiative (formerly called Forge)
([#159](https://github.com/RemakeLive/TikTools-app/issues/159),
[#161](https://github.com/RemakeLive/TikTools-app/issues/161)).

## Run it locally

The opt-in route supports Linux x86-64 with glibc. It requires the official
[Forge v0.2.0 archive](https://github.com/0xtlt/forge/releases/tag/v0.2.0),
the exact Rust `1.100.1` toolchain, and GNU `timeout`. Follow upstream's
[release verification guide](https://github.com/0xtlt/forge/blob/v0.2.0/SECURITY.md)
before extracting the Linux x86-64 archive. The launcher independently checks
the compiler and backend payload hashes. No script installs Forge globally.

Set `TIKTOOLS_FORGE_DIST` to the **absolute path** of the extracted distribution
root (containing `bin/forge` and `backend/librustc_codegen_forge.so`):

```bash
export TIKTOOLS_FORGE_DIST=/absolute/path/to/verified/forge
bun scripts/task.ts rust-forge test --locked -p tiktools-aggregation
bun scripts/task.ts rust-forge build --locked -p tiktools-cli
bun scripts/task.ts rust-forge run --locked -p tiktools-cli --bin tiktools -- --version
bun scripts/task.ts rust-forge check --locked --workspace
```

Use `build` or `test --workspace` for workspace-wide native experiments, or
narrow to one package, feature configuration or test. The experimental
command stops at ten minutes rather than retrying with LLVM. The full workspace,
including all-feature desktop/WebView build and installer packaging, has not
been established on this backend. Native dependencies and frontend assets
required by a selected crate are still required; this command does not
provision them. `check` and `clippy` exercise the frontend but do not prove
target machine-code generation.

With `cargo-nextest 0.9.136` installed:

```bash
bun scripts/task.ts rust-forge nextest run --locked -p tiktools-aggregation
```

The adapter invokes Nextest directly and gives it a private Cargo shim that
sends its actual test compilation through strict Forge. Calling
`forge nextest run` directly would instead pass through to ordinary Cargo and
can yield a green LLVM result. Doctests can be selected separately with
`rust-forge test --doc`. Build-only flags and test filters keep their usual
meaning; a filtered run does not prove unselected tests ran.

Strict mode rejects LLVM fallback for **target** code. The standard library,
build scripts, and proc macros can still use LLVM by upstream design. The
worktree's `.tiktools-forge/v0.2.0/` keeps outputs apart from normal Cargo
and release paths. Shared Forge stores and native-object caching are disabled
for these measurements; Cargo can reuse that worktree's own output. Use a
fresh worktree for a cold measurement. Forge's own network use is off;
Cargo can fetch locked dependencies unless `--offline` is requested.

Use the usual `bun scripts/task.ts rust …`, or normal dev, CI and packaging tasks,
to run LLVM deliberately. No production default, MSRV, Windows, signing,
installer or backend/cache credential changes are required. No experimental
binary is selected by the usual `bun run tiktools` launcher.

## GitHub Actions

Use the existing **Documentation and demo** workflow's **Run workflow** form
with `mode=forge` and select `forge_case=aggregation` (16 tests) or
`forge_case=cli` (debug CLI build and version smoke only). Leave publishing off.
Forge mode starts one job with `timeout-minutes: 10`, including provisioning;
it never builds or deploys the site, substitutes for regular merge checks, or
starts additional automatic checks. Combining it with publishing is an error.
The regular site mode remains the default, including for release dispatches.
The hosted Forge case has not been run yet.

## Evidence and promotion gates

On Linux at `fdf93a112`, pinned Rust `1.100.1`, strict Forge `v0.2.0`, cold
independent targets and both build caches disabled, the two matched aggregation
runs took **10.339 / 10.198 s** with Forge vs **11.096 / 11.318 s** with LLVM.
The median wall time was **8.4% lower** in this small workload; all runs passed
16 tests. One separate cold strict CLI build took **183.597 s** and the binary
reported `tiktools 4.7.0`. There is no matched CLI speedup claim or included
production, Windows, MSRV or full-workspace validation. Record toolchain,
features, target, cold/warm state and duration before expanding coverage.

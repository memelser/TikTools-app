import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { FORGE_RUN_TITLE, latestSiteRun } from '../../../scripts/lib/release-site-run.mjs';

test('tracks the newest normal site run even if a newer Forge run passes', () => {
  const runs = [
    { databaseId: 103, displayTitle: FORGE_RUN_TITLE, conclusion: 'success' },
    { databaseId: 102, displayTitle: 'Documentation and demo', conclusion: 'failure' },
    { databaseId: 101, displayTitle: 'Documentation and demo', conclusion: 'success' },
  ];
  assert.equal(latestSiteRun(runs), '102');
});

test('fails closed when no normal site run exists', () => {
  assert.equal(latestSiteRun([{ databaseId: 103, displayTitle: FORGE_RUN_TITLE }]), undefined);
  assert.equal(latestSiteRun([]), undefined);
});

test('the published site and compiler experiment cannot run in the same mode', () => {
  const source = readFileSync(new URL('../../../.github/workflows/site.yml', import.meta.url), 'utf8');
  assert.match(source, /run-name:.*'Forge compiler \(manual\)'/u);
  assert.ok(source.includes(FORGE_RUN_TITLE));
  assert.match(source, /build:\n    name: Check and assemble static site\n    if: inputs.mode != 'forge'/u);
  assert.match(source, /inputs.mode != 'forge' && inputs.publish/u);
  assert.match(source, /forge-compiler:(?:.|\n)*?if: inputs.mode == 'forge'(?:.|\n)*?timeout-minutes: 10/u);
  assert.match(source, /Refuse publication in Forge mode\n        if: inputs.publish/u);
});

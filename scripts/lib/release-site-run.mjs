// Shared with the site workflow's manual-only run title. Diagnostics never
// build or publish the site, even when they finish after a real deployment.
export const FORGE_RUN_TITLE = 'Forge compiler (manual)';

export function latestSiteRun(runs) {
  const run = runs.find((entry) => entry.displayTitle !== FORGE_RUN_TITLE);
  return Number.isSafeInteger(run?.databaseId) && run.databaseId > 0
    ? String(run.databaseId)
    : undefined;
}

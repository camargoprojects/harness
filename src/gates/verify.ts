import { VerifySchema, parseArtifact, type Verify } from '../config/schemas.js';
import type { GateHandler } from '../maestro/engine.js';
import { changedProjectFiles, modifiedExistingTests, runCheck } from './checks.js';
import type { GateDeps } from './llm.js';

export function verifyFingerprints(verify: Verify, iteration: number): string[] {
  const failed = verify.checks
    .filter((c) => c.status !== 'pass')
    .flatMap((c) => (c.failures.length ? c.failures.map((f) => `${c.id}|${f.file ?? ''}`) : [`${c.id}|`]));
  const tests = verify.tests_modified.map((path) => `tests_modified|${path}`);
  return [...new Set([...failed, ...tests])].map((fp) => `v${iteration}:${fp}`);
}

// Checks that passed in the previous verify and fail now.
export function regressions(previous: Verify | undefined, current: Verify): string[] {
  if (!previous) return [];
  const passedBefore = new Set(previous.checks.filter((c) => c.status === 'pass').map((c) => c.id));
  return current.checks.filter((c) => c.status !== 'pass' && passedBefore.has(c.id)).map((c) => c.id);
}

export function verifyGate(deps: GateDeps): GateHandler {
  return async ({ run, store }) => {
    const iteration = run.gates.verify?.attempts ?? 1;
    const checks = [];
    for (const check of deps.flavor.checks) {
      checks.push(await runCheck(check, run.worktree));
    }
    const tests_modified = modifiedExistingTests(run.worktree, run.base, deps.flavor.test_globs, run.target);
    const project_modified = changedProjectFiles(run.worktree, run.base, run.target);
    const verify = parseArtifact(
      VerifySchema,
      {
        all_green: checks.every((c) => c.status === 'pass') && tests_modified.length === 0 && project_modified.length === 0,
        checks,
        tests_modified,
        ...(project_modified.length ? { project_modified } : {}),
      },
      'verify.json',
    );

    let previous: Verify | undefined;
    try {
      previous = parseArtifact(VerifySchema, store.readArtifact(run.run_id, `verify-${iteration - 1}.json`), 'verify');
    } catch {
      previous = undefined;
    }
    const regressed = regressions(previous, verify);
    if (regressed.length && run.loop.fix_iterations > 0) {
      run.loop.regression = `Check(s) ${regressed.join(', ')} passed before the last fix and fail now`;
    }

    run.loop.fingerprints = [
      ...run.loop.fingerprints.filter((fp) => !fp.startsWith(`v${iteration}:`)),
      ...verifyFingerprints(verify, iteration),
    ];
    store.writeArtifact(run.run_id, `verify-${iteration}.json`, verify);
    store.writeArtifact(run.run_id, 'verify.json', verify);
    store.appendEvent(run.run_id, 'artifact.written', { name: 'verify.json', all_green: verify.all_green }, 'verify');
    return { result: verify.all_green ? 'pass' : 'fail', artifacts: ['verify.json', `verify-${iteration}.json`] };
  };
}

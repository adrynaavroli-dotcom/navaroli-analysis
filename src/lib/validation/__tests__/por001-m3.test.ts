import { afterEach, describe, expect, it } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  DEFAULT_POR001_PATHS,
  runPor001Validation,
  type Por001RunnerPaths,
} from '../../../../validation/run-por001';
import {
  checkVersionTransitionOverlap,
  compareScheduleAgainstFrozen,
  compareWalkForwardOutcomes,
  formatVolRatioSummary,
} from '../suites/por001-reproduction';
import { runObservedWalkForward, type Por001Snapshot } from '../../portfolio/observed';
import { POR001_IMPLEMENTATION_VERSION } from '../suites/por001';

const entry = (weights: number[] | null = [0.5, 0.5]) => ({
  index: 2, date: '2024-01-03', status: weights ? 'OK' : 'SINGULAR',
  optimizerStatus: weights ? 'SUCCESS' : 'FAILURE', weights,
});

describe('POR-001 M3 schedule and outcome comparison', () => {
  it('supports an exact same-runtime schedule hash gate', () => {
    const live = [entry()], frozen = [entry()];
    expect(compareScheduleAgainstFrozen(live, frozen, {
      requireExactHash: true, liveHash: 'same-hash', frozenHash: 'same-hash',
    }).ok).toBe(true);
    const failed = compareScheduleAgainstFrozen(live, frozen, {
      requireExactHash: true, liveHash: 'live-hash', frozenHash: 'frozen-hash',
    });
    expect(failed.ok).toBe(false);
    expect(failed.errors.join('\n')).toContain('scheduleSha256');
  });

  it('uses 1e-12 weight tolerance cross-runtime while keeping structure exact', () => {
    const frozen = [entry()];
    expect(compareScheduleAgainstFrozen([entry([0.5 + 5e-13, 0.5 - 5e-13])], frozen).ok).toBe(true);
    expect(compareScheduleAgainstFrozen([entry([0.5 + 2e-12, 0.5 - 2e-12])], frozen).ok).toBe(false);
    const wrongDate = [{ ...entry(), date: '2024-01-04' }];
    expect(compareScheduleAgainstFrozen(wrongDate, frozen).ok).toBe(false);
    const wrongStatus = [{ ...entry(), optimizerStatus: 'FAILED' }];
    expect(compareScheduleAgainstFrozen(wrongStatus, frozen).ok).toBe(false);
  });

  it('keeps counts exact and numeric leaves within 1e-12 in outcome comparisons', () => {
    const expected = { origins: 1, state: 'COMPLETED', gmvMeanRealizedVol: 0.1 };
    expect(compareWalkForwardOutcomes({ ...expected, gmvMeanRealizedVol: 0.1 + 5e-13 }, expected).ok).toBe(true);
    expect(compareWalkForwardOutcomes({ ...expected, origins: 2 }, expected).ok).toBe(false);
    expect(compareWalkForwardOutcomes({ ...expected, state: 'TERMINATED' }, expected).ok).toBe(false);
  });

  it('checks old/new version overlap without rejecting additive schema fields', () => {
    const oldRecord = { implementationVersion: '@1.1.0', schemaVersion: 'v1', date: '2025-01-01', count: 17, value: 0.1 };
    const newRecord = { ...oldRecord, implementationVersion: '@1.2.0', schemaVersion: 'v2', value: 0.1 + 5e-13, added: true };
    expect(checkVersionTransitionOverlap(newRecord, oldRecord)).toEqual([]);
    expect(checkVersionTransitionOverlap({ ...newRecord, count: 16 }, oldRecord)).toHaveLength(1);
    expect(checkVersionTransitionOverlap({ ...newRecord, date: '2025-01-02' }, oldRecord)).toHaveLength(1);
  });

  it('formats a terminal null volatility ratio without calling toFixed on null', () => {
    expect(formatVolRatioSummary({ gmvMeanRealizedVol: null, ewMeanRealizedVol: 0.12, volRatio: null }))
      .toBe('GMV n/a vs EW 12.00% (not comparable after terminal event)');
    expect(() => formatVolRatioSummary({ gmvMeanRealizedVol: 0.08, ewMeanRealizedVol: 0.12, volRatio: null })).not.toThrow();
  });
});

const temporaryDirectories: string[] = [];
afterEach(() => {
  while (temporaryDirectories.length) rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
});

function temporaryPaths(): Por001RunnerPaths {
  const root = mkdtempSync(join(tmpdir(), 'por001-m3-'));
  temporaryDirectories.push(root);
  const paths: Por001RunnerPaths = {
    benchmark: join(root, 'benchmark.json'),
    snapshot: join(root, 'snapshot.json'),
    pythonFixture: join(root, 'python-fixture.json'),
    observedEvidence: join(root, 'observed.json'),
    resultsEvidence: join(root, 'results.json'),
    pythonReference: resolve(DEFAULT_POR001_PATHS.pythonReference),
  };
  for (const key of ['benchmark', 'snapshot', 'pythonFixture', 'observedEvidence', 'resultsEvidence'] as const) {
    mkdirSync(dirname(paths[key]), { recursive: true });
    copyFileSync(DEFAULT_POR001_PATHS[key], paths[key]);
  }
  return paths;
}

function hashes(paths: Por001RunnerPaths): Record<string, string> {
  return Object.fromEntries(Object.entries(paths).filter(([key]) => key !== 'pythonReference').map(([key, path]) => [
    key, createHash('sha256').update(readFileSync(path)).digest('hex'),
  ]));
}

function expectNoWrites(paths: Por001RunnerPaths, before: Record<string, string>): void {
  expect(hashes(paths)).toEqual(before);
  const root = dirname(paths.observedEvidence);
  expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([]);
}

describe('POR-001 M3 read-only runner integration', () => {
  it('runs the live schedule through Python and writes nothing on success', () => {
    const paths = temporaryPaths();
    const before = hashes(paths);
    const run = runPor001Validation([], paths);
    expect(run.python?.ok).toBe(true);
    expect(run.python?.stage).toBe('complete');
    expect(run.results.some((r) => r.testName === 'Python physical-units outputs reproduce TypeScript walk-forward outcomes' && r.passed)).toBe(true);
    expect(run.exitCode).toBe(0);
    expect(run.wroteEvidence).toBe(false);
    expectNoWrites(paths, before);
  }, 30_000);

  it('stops at a live schedule mismatch before performance comparison and writes nothing', () => {
    const paths = temporaryPaths();
    const before = hashes(paths);
    const run = runPor001Validation([], paths, {
      buildObserved: (snapshot: Por001Snapshot) => {
        const observed = runObservedWalkForward(snapshot, POR001_IMPLEMENTATION_VERSION);
        observed.outcome.origins[0].date = '1900-01-01';
        return observed;
      },
    });
    expect(run.exitCode).toBe(1);
    expect(run.python?.stage).toBe('schedule_gate');
    expect(run.results.some((r) => r.testName === 'Python physical-units outputs reproduce TypeScript walk-forward outcomes')).toBe(false);
    expect(run.wroteEvidence).toBe(false);
    expectNoWrites(paths, before);
  }, 30_000);

  it.each([['--regenerate-evidence'], ['--regenerate-evidence', '--reason', '   ']])(
    'refuses evidence regeneration without a non-empty reason before writes: %j',
    (...argv: string[]) => {
      const paths = temporaryPaths();
      const before = hashes(paths);
      const run = runPor001Validation(argv, paths);
      expect(run.exitCode).toBe(2);
      expect(run.results).toEqual([]);
      expect(run.wroteEvidence).toBe(false);
      expectNoWrites(paths, before);
    },
  );

  it('never blesses a same-version evidence mismatch through regeneration', () => {
    const paths = temporaryPaths();
    const saved = JSON.parse(readFileSync(paths.observedEvidence, 'utf8'));
    saved.implementationVersion = POR001_IMPLEMENTATION_VERSION;
    saved.outcome.summary.origins += 1;
    writeFileSync(paths.observedEvidence, JSON.stringify(saved, null, 1));
    const before = hashes(paths);
    let preflightCalled = false;
    const run = runPor001Validation(['--regenerate-evidence', '--reason', 'must not overwrite a mismatch'], paths, {
      runPreflight: () => { preflightCalled = true; return { ok: true, errors: [] }; },
    });
    expect(run.exitCode).toBe(1);
    expect(run.wroteEvidence).toBe(false);
    expect(preflightCalled).toBe(false);
    expect(run.results.some((r) => r.testName === 'Complete observed record reproduces persisted evidence' && !r.passed)).toBe(true);
    expectNoWrites(paths, before);
  }, 30_000);
});

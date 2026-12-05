/**
 * POR-001 validation runner.
 *
 * Default mode is read-only: it verifies the synthetic benchmark, sends the live
 * TypeScript schedule to the independent Python physical-units reference over
 * stdin, and compares outcomes without changing fixture or evidence files.
 * Evidence regeneration is a separate, explicitly reasoned operation and runs
 * only after every validation plus the full test/typecheck/build gate succeeds.
 */
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { runPor001, type Por001Fixture, POR001_IMPLEMENTATION_VERSION } from '../src/lib/validation/suites/por001';
import {
  extractCanonicalSchedule,
  runObservedWalkForward,
  type CanonicalScheduleEntry,
  type Por001ObservedRecord,
  type Por001Snapshot,
} from '../src/lib/portfolio/observed';
import {
  checkVersionTransitionOverlap,
  compareWalkForwardOutcomes,
  formatVolRatioSummary,
  por001ObservedDifferences,
} from '../src/lib/validation/suites/por001-reproduction';
import type { ValidationResult } from '../src/lib/validation/types';
import type { WalkForwardResult } from '../src/lib/portfolio/walkforward';

export interface Por001RunnerPaths {
  benchmark: string;
  snapshot: string;
  pythonFixture: string;
  observedEvidence: string;
  resultsEvidence: string;
  pythonReference: string;
}

export const DEFAULT_POR001_PATHS: Por001RunnerPaths = {
  benchmark: 'src/lib/validation/fixtures/por001-benchmark.json',
  snapshot: 'src/lib/validation/fixtures/por001-snapshot.json',
  pythonFixture: 'validation/por001/fixtures/por001-walkforward-reference.json',
  observedEvidence: 'src/lib/validation/evidence/por001-observed.json',
  resultsEvidence: 'src/lib/validation/evidence/por001-results.json',
  pythonReference: 'validation/por001/por001_walkforward.py',
};

export interface PythonReferenceReport {
  ok: boolean;
  errors: string[];
  stage?: string;
  snapshotSha256?: string;
  calendarSha256?: string;
  scheduleSha256?: string;
  maxAbsError?: number;
  maxErrorsByCategory?: Record<string, number>;
  tolerance?: number;
  recomputed?: { origins: unknown[]; summary: unknown };
}

export interface Por001RunnerOptions {
  regenerateEvidence: boolean;
  reason: string;
  requireExactScheduleHash: boolean;
  pythonExecutable: string;
}

export interface Por001RunnerDependencies {
  buildObserved?: (snapshot: Por001Snapshot) => Por001ObservedRecord;
  invokePython?: (
    schedule: CanonicalScheduleEntry[],
    paths: Por001RunnerPaths,
    requireExactScheduleHash: boolean,
    pythonExecutable: string,
  ) => PythonReferenceReport;
  now?: () => Date;
  runPreflight?: (pythonExecutable: string) => { ok: boolean; errors: string[] };
}

export interface Por001RunResult {
  exitCode: number;
  results: ValidationResult[];
  observed?: Por001ObservedRecord;
  python?: PythonReferenceReport;
  wroteEvidence: boolean;
}

export function parsePor001RunnerArgs(argv: string[]): Por001RunnerOptions {
  const options: Por001RunnerOptions = {
    regenerateEvidence: false,
    reason: '',
    requireExactScheduleHash: false,
    pythonExecutable: 'python3',
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--regenerate-evidence') options.regenerateEvidence = true;
    else if (arg === '--require-exact-schedule-hash') options.requireExactScheduleHash = true;
    else if (arg === '--reason') options.reason = argv[++i] ?? '';
    else if (arg === '--python') options.pythonExecutable = argv[++i] ?? '';
    else throw new Error(`Unknown argument: ${arg}. Fixture updates are not supported by this runner.`);
  }
  if (!options.pythonExecutable.trim()) throw new Error('--python requires a non-empty executable.');
  return options;
}

/** Execute Python with the live schedule on stdin; no temporary schedule file is created. */
export function invokePor001PythonReference(
  schedule: CanonicalScheduleEntry[],
  paths: Por001RunnerPaths = DEFAULT_POR001_PATHS,
  requireExactScheduleHash = false,
  pythonExecutable = 'python3',
): PythonReferenceReport {
  const args = [
    resolve(paths.pythonReference),
    '--snapshot', resolve(paths.snapshot),
    '--fixture', resolve(paths.pythonFixture),
    '--live-schedule-json', '-',
    '--json',
  ];
  if (requireExactScheduleHash) args.push('--require-exact-schedule-hash');
  const child = spawnSync(pythonExecutable, args, {
    input: JSON.stringify({ schedule }),
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (child.error) return { ok: false, errors: [child.error.message], stage: 'python_invocation' };
  let report: PythonReferenceReport;
  try {
    report = JSON.parse(child.stdout) as PythonReferenceReport;
  } catch {
    return {
      ok: false,
      errors: [`Python did not emit machine-readable JSON (exit ${child.status}): ${child.stderr || child.stdout}`],
      stage: 'python_invocation',
    };
  }
  if (child.status !== 0 && report.ok) {
    return { ...report, ok: false, errors: [...report.errors, `Python exited ${child.status} despite ok=true`] };
  }
  return report;
}

/** Remove TypeScript-only optimizer diagnostics absent from the independent Python output. */
export function canonicalOutcomeForPython(outcome: WalkForwardResult): { origins: unknown[]; summary: unknown } {
  return {
    origins: outcome.origins.map((origin) => {
      const { conditionNumber: _conditionNumber, ...canonical } = origin;
      return canonical;
    }),
    summary: outcome.summary,
  };
}

function validationResult(
  testName: string,
  passed: boolean,
  actual: string,
  expected: string,
  date: string,
  notes?: string,
  validationType: ValidationResult['validationType'] = 'out-of-sample',
): ValidationResult {
  return {
    modelId: 'POR-001', validationType, testName, expectedResult: expected, actualResult: actual,
    tolerance: 'exact', maxAbsError: passed ? 0 : NaN, maxRelError: passed ? 0 : NaN, n: 1, passed,
    evidence: {
      reference: 'Walk-forward protocol (window 120, rebalance 21, no look-ahead)',
      dataset: 'OBSERVED MARKET DATA — por001-snapshot.json',
    },
    validationDate: date, implementationVersion: POR001_IMPLEMENTATION_VERSION, notes,
  };
}

function runCommands(commands: { command: string; args: string[] }[]): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  for (const { command, args } of commands) {
    const label = `${command} ${args.join(' ')}`;
    console.log(`Evidence regeneration gate: ${label}`);
    const child = spawnSync(command, args, { stdio: 'inherit' });
    if (child.error || child.status !== 0) errors.push(`${label}: ${child.error?.message ?? `exit ${child.status}`}`);
  }
  return { ok: errors.length === 0, errors };
}

/** Full write gate; never invoked in default verification mode. */
export function runPor001EvidencePreflight(pythonExecutable = 'python3'): { ok: boolean; errors: string[] } {
  return runCommands([
    { command: pythonExecutable, args: ['-m', 'unittest', 'validation/por001/test_por001_walkforward.py'] },
    {
      command: 'bunx',
      args: [
        'vitest', 'run',
        'src/lib/portfolio/__tests__/metrics.test.ts',
        'src/lib/portfolio/__tests__/walkforward.test.ts',
        'src/lib/validation/__tests__/por001-m3.test.ts',
      ],
    },
    { command: 'oj', args: ['typecheck', '-b', '--noEmit'] },
    { command: 'bunx', args: ['vitest', 'run'] },
    { command: 'bun', args: ['run', 'build'] },
  ]);
}

function printUnifiedDiff(path: string, oldText: string, newText: string, pythonExecutable: string): void {
  const program = [
    'import difflib, json, sys',
    'p=json.loads(sys.stdin.read())',
    'sys.stdout.writelines(difflib.unified_diff(p["old"].splitlines(keepends=True), p["new"].splitlines(keepends=True), fromfile="a/"+p["path"], tofile="b/"+p["path"]))',
  ].join('\n');
  const child = spawnSync(pythonExecutable, ['-c', program], {
    input: JSON.stringify({ path, old: oldText, new: newText }), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (child.error || child.status !== 0) throw new Error(`Unable to create evidence diff: ${child.error?.message ?? child.stderr}`);
  console.log(child.stdout || `No textual diff for ${path}.`);
}

function atomicWrite(path: string, text: string): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx' });
  renameSync(temporary, path);
}

/**
 * Run all integration checks. A non-zero return never writes evidence. The
 * Python schedule gate is checked before either Python-vs-fixture performance
 * output or Python-vs-TypeScript outcome comparison is accepted.
 */
export function runPor001Validation(
  argv: string[] = [],
  paths: Por001RunnerPaths = DEFAULT_POR001_PATHS,
  deps: Por001RunnerDependencies = {},
): Por001RunResult {
  let options: Por001RunnerOptions;
  try {
    options = parsePor001RunnerArgs(argv);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return { exitCode: 2, results: [], wroteEvidence: false };
  }
  if (options.regenerateEvidence && !options.reason.trim()) {
    console.error('ERROR: --regenerate-evidence requires a non-empty --reason; no files were written.');
    return { exitCode: 2, results: [], wroteEvidence: false };
  }

  const started = performance.now();
  const date = (deps.now?.() ?? new Date()).toISOString().slice(0, 10);
  const fixture = JSON.parse(readFileSync(paths.benchmark, 'utf8')) as Por001Fixture;
  const snapshot = JSON.parse(readFileSync(paths.snapshot, 'utf8')) as Por001Snapshot;
  const results = runPor001(fixture, date);
  const observed = (deps.buildObserved ?? ((snap: Por001Snapshot) => runObservedWalkForward(snap, POR001_IMPLEMENTATION_VERSION)))(snapshot);
  const summary = observed.outcome.summary;

  results.push(
    validationResult('Walk-forward executed on observed data with enough origins', summary.origins >= observed.protocol.minOrigins,
      String(summary.origins), `≥ ${observed.protocol.minOrigins}`, date),
    validationResult('All observed origins converged', summary.failed === 0,
      `${summary.converged}/${summary.origins} converged`, '0 failed', date),
    validationResult('Realized GMV and equal-weight volatilities are finite and positive',
      (summary.gmvMeanRealizedVol ?? 0) > 0 && (summary.ewMeanRealizedVol ?? 0) > 0,
      formatVolRatioSummary(summary), 'both > 0', date,
      'Descriptive: no superiority claim; terminal ratios are explicitly not comparable.'),
  );

  const schedule = extractCanonicalSchedule(observed.outcome);
  const python = (deps.invokePython ?? invokePor001PythonReference)(schedule, paths, options.requireExactScheduleHash, options.pythonExecutable);
  results.push(validationResult('Independent Python snapshot, calendar and live-schedule gates', python.ok,
    python.ok ? `passed (${python.stage ?? 'complete'})` : `${python.stage ?? 'failed'}: ${python.errors.join('; ')}`,
    'snapshot/calendar hashes and canonical schedule match before performance comparison', date,
    undefined, 'independent-benchmark'));

  if (!python.ok) {
    printResults(results, started);
    console.error('Evidence NOT written (schedule/hash gate failed; performance comparison skipped).');
    return { exitCode: 1, results, observed, python, wroteEvidence: false };
  }

  if (!python.recomputed) {
    results.push(validationResult('Python reference returned physical-units outputs', false, 'missing recomputed output',
      'origins and summary required', date, undefined, 'independent-benchmark'));
  } else {
    const comparison = compareWalkForwardOutcomes(canonicalOutcomeForPython(observed.outcome), python.recomputed, 1e-12);
    const maxAbsError = Math.max(...Object.values(comparison.maxErrorsByCategory));
    results.push({
      ...validationResult('Python physical-units outputs reproduce TypeScript walk-forward outcomes', comparison.ok,
        comparison.ok ? `no differences; maxAbs=${maxAbsError.toExponential(3)}` : `${comparison.differences.length} differences`,
        'dates/states/counts exact; numeric leaves abs ≤ 1e-12', date,
        comparison.differences.length ? JSON.stringify(comparison.differences) : JSON.stringify(comparison.maxErrorsByCategory),
        'independent-benchmark'),
      tolerance: { abs: 1e-12, rel: 0 }, maxAbsError, n: observed.outcome.origins.length,
    });
  }

  let savedText: string | null = null;
  let saved: unknown = null;
  try {
    savedText = readFileSync(paths.observedEvidence, 'utf8');
    saved = JSON.parse(savedText);
  } catch { /* Missing or malformed evidence is reported below and never overwritten by default. */ }

  let evidenceDifferences: ReturnType<typeof por001ObservedDifferences> = [];
  if (saved) {
    const savedVersion = (saved as { implementationVersion?: string }).implementationVersion;
    const sameVersion = savedVersion === POR001_IMPLEMENTATION_VERSION;
    evidenceDifferences = sameVersion
      ? por001ObservedDifferences(observed, saved)
      : checkVersionTransitionOverlap(observed, saved, 1e-12);
    results.push(validationResult(
      sameVersion ? 'Complete observed record reproduces persisted evidence' : 'Observed evidence version transition preserves overlapping fields',
      evidenceDifferences.length === 0,
      evidenceDifferences.length === 0 ? 'no differences' : `${evidenceDifferences.length} differences`,
      sameVersion ? 'same-version record exact except runtime metadata' : `${savedVersion} → ${POR001_IMPLEMENTATION_VERSION}; structural fields exact, numeric overlap abs ≤ 1e-12`,
      date, evidenceDifferences.length ? JSON.stringify(evidenceDifferences) : undefined, 'unit',
    ));
  } else {
    results.push(validationResult('Persisted observed evidence is readable', false, 'missing or malformed',
      'valid persisted JSON required', date, undefined, 'unit'));
  }

  printResults(results, started);
  if (results.some((result) => !result.passed)) {
    console.error('Evidence NOT written (failing checks; same-version mismatches cannot be blessed by overwrite).');
    return { exitCode: 1, results, observed, python, wroteEvidence: false };
  }
  if (!options.regenerateEvidence) {
    console.log('Read-only verification complete; fixture and evidence unchanged.');
    return { exitCode: 0, results, observed, python, wroteEvidence: false };
  }

  const preflight = (deps.runPreflight ?? runPor001EvidencePreflight)(options.pythonExecutable);
  if (!preflight.ok) {
    console.error(`Evidence NOT written (test/typecheck/build gate failed): ${preflight.errors.join('; ')}`);
    return { exitCode: 1, results, observed, python, wroteEvidence: false };
  }

  const observedText = `${JSON.stringify(observed, null, 1)}\n`;
  const resultsText = `${JSON.stringify(results, null, 1)}\n`;
  const oldResultsText = readFileSync(paths.resultsEvidence, 'utf8');
  printUnifiedDiff(paths.observedEvidence, savedText ?? '', observedText, options.pythonExecutable);
  printUnifiedDiff(paths.resultsEvidence, oldResultsText, resultsText, options.pythonExecutable);
  // Writes are deliberately last and individually atomic in their target directories.
  atomicWrite(paths.resultsEvidence, resultsText);
  atomicWrite(paths.observedEvidence, observedText);
  console.log(`Evidence regenerated with reviewed reason: ${options.reason.trim()}`);
  return { exitCode: 0, results, observed, python, wroteEvidence: true };
}

function printResults(results: ValidationResult[], started: number): void {
  for (const result of results) {
    console.log(`${result.passed ? 'PASS' : 'FAIL'}  ${result.validationType.padEnd(22)} ${result.testName.slice(0, 100).padEnd(100)} maxAbs=${result.maxAbsError.toExponential(2)} maxRel=${result.maxRelError.toExponential(2)}${result.notes ? `  [${result.notes}]` : ''}`);
  }
  console.log(`${results.filter((result) => result.passed).length}/${results.length} passed · ${(performance.now() - started).toFixed(0)} ms`);
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  const run = runPor001Validation(process.argv.slice(2));
  process.exitCode = run.exitCode;
}

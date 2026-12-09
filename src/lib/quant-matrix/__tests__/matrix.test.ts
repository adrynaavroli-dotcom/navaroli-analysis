import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { allMatrixItems, quantitativeProjectMatrix } from '../../../../internal/quant-matrix/data';
import { ROADMAP, CURRENT_PRIORITY } from '../../../../internal/quant-matrix/roadmap';
import { effectiveStatus, applyState, byDocPath } from '../index';
import { CORRELATION_PUBLIC_FACTS, OPTIONS_PUBLIC_FACTS } from '@/components/methodology/publicModelFacts';
import { validationStatusFor, planFor } from '@/lib/validation';

describe('quantitative project matrix integrity', () => {
  const ids = new Set(allMatrixItems.map((i) => i.id));
  it('has unique ids', () => expect(ids.size).toBe(allMatrixItems.length));
  it('has 41 core items (FND-001 added 2026-11-03)', () => expect(quantitativeProjectMatrix.length).toBe(41));
  it('all dependencies resolve', () => {
    for (const i of allMatrixItems) for (const d of i.dependencies) expect(ids.has(d), `${i.id} → ${d}`).toBe(true);
  });
  it('priority list ids resolve', () => {
    for (const c of CURRENT_PRIORITY) for (const id of c.ids) expect(ids.has(id), id).toBe(true);
  });
  it('every item maps to a roadmap phase and has validation methods', () => {
    const phases = new Set(ROADMAP.map((p) => p.phase));
    for (const i of allMatrixItems) { expect(phases.has(i.phase)).toBe(true); expect(i.validation.length).toBeGreaterThan(0); }
  });
  it('nothing is COMPLETED without completed validation', () => {
    for (const i of allMatrixItems) expect(effectiveStatus(i, 'COMPLETED')).toBe(i.layers.validation === 'COMPLETED' ? 'COMPLETED' : 'VALIDATION');
  });
  it('overrides are applied but COMPLETED is guarded', () => {
    const out = applyState({ items: { 'VOL-006': { status: 'COMPLETED' } }, phases: {} }, allMatrixItems);
    expect(out.find((i) => i.id === 'VOL-006')!.status).toBe('VALIDATION');
  });
  it('validation layer COMPLETED ⇔ recorded evidence closes the validation plan', () => {
    for (const i of allMatrixItems) {
      const closed = !!planFor(i.id) && validationStatusFor(i.id) === 'COMPLETED';
      expect(i.layers.validation === 'COMPLETED', i.id).toBe(closed);
    }
  });
  it('Returns Engine is an explicit dependency of downstream quant models', () => {
    for (const id of ['VOL-001', 'VOL-002', 'VOL-003', 'COR-001', 'COR-002', 'POR-001', 'RSK-001', 'RSK-002', 'RSK-005'])
      expect(allMatrixItems.find((i) => i.id === id)!.dependencies, id).toContain('DAT-003');
  });
  it('doc paths resolve', () => {
    expect(byDocPath('/quant/data/returns', allMatrixItems)?.id).toBe('DAT-003');
    expect(byDocPath('/quant/volatility/ewma', allMatrixItems)?.id).toBe('VOL-002');
  });
});

/**
 * Security boundary (finding lov_finding_645616e7652d8499): the internal matrix must never
 * be reachable from application code, or it ships in the downloadable bundle again.
 */
describe('internal matrix stays out of the app', () => {
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
  const appFiles = walk('src').filter((p) => /\.(ts|tsx)$/.test(p) && !p.includes('__tests__') && !/\.test\.tsx?$/.test(p));

  it('no application file imports from internal/', () => {
    const offenders = appFiles.filter((p) => /from\s+['"][^'"]*internal\/|import\(\s*['"][^'"]*internal\//.test(readFileSync(p, 'utf8')));
    expect(offenders).toEqual([]);
  });
  it('the matrix content and roadmap modules no longer exist under src/', () => {
    expect(appFiles.filter((p) => /quant-matrix\/(data|roadmap)\.ts$/.test(p))).toEqual([]);
  });
  it('publication-approved facts equal the internal matrix', () => {
    const item = (id: string) => allMatrixItems.find((i) => i.id === id)!;
    const corIds = Object.keys(CORRELATION_PUBLIC_FACTS.validationLayer);
    for (const [id, layer] of Object.entries(CORRELATION_PUBLIC_FACTS.validationLayer)) expect(item(id).layers.validation, id).toBe(layer);
    expect([...CORRELATION_PUBLIC_FACTS.limitations]).toEqual(corIds.flatMap((id) => item(id).limitations ?? []));
    for (const [id, layer] of Object.entries(OPTIONS_PUBLIC_FACTS.validationLayer)) expect(item(id).layers.validation, id).toBe(layer);
    for (const [id, status] of Object.entries(OPTIONS_PUBLIC_FACTS.status)) expect(item(id).status, id).toBe(status);
  });
});

/**
 * Builds the internal matrix document that is uploaded to the private `internal-docs`
 * storage bucket (object quant-matrix/matrix.json, readable by the admin only).
 *
 * Usage: bun internal/quant-matrix/export.ts <output.json>
 * The output is a build artefact: upload it, do not commit it and never place it under src/ or public/.
 */
import { writeFileSync } from 'node:fs';
import { allMatrixItems } from './data';
import { CURRENT_PRIORITY, ROADMAP } from './roadmap';
import type { InternalMatrixDocument } from '../../src/lib/quant-matrix/types';

const out = process.argv[2];
if (!out) throw new Error('usage: bun internal/quant-matrix/export.ts <output.json>');
const doc: InternalMatrixDocument = { schemaVersion: 1, items: allMatrixItems, roadmap: ROADMAP, currentPriority: CURRENT_PRIORITY };
writeFileSync(out, JSON.stringify(doc));
console.log(`${out}: ${allMatrixItems.length} items, ${ROADMAP.length} phases`);

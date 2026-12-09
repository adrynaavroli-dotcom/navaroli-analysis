# Internal Quant Matrix (not public)

`data.ts` and `roadmap.ts` are the versioned source of the internal research matrix
(plans, priorities, next actions, Master references). They were moved here from
`src/lib/quant-matrix/` (history preserved by `git mv`) so that they are never part of the
downloadable app.

- Nothing under `src/` except tests may import from `internal/`
  (`src/lib/quant-matrix/__tests__/matrix.test.ts` enforces it).
- The app reads the matrix at run time from the private storage bucket `internal-docs`:
  `quant-matrix/matrix.json` (content) and `quant-matrix/state.json` (admin status overrides).
  Storage policies allow reading only when `public.sec_is_admin()` is true, and writing only
  `state.json`, by the admin.
- After editing `data.ts` or `roadmap.ts`: `bun internal/quant-matrix/export.ts /tmp/matrix.json`
  and upload the result to `internal-docs/quant-matrix/matrix.json`.
- Public Methodology sections use only `src/components/methodology/publicModelFacts.ts`
  (approved for publication); a test keeps those values equal to the matrix.

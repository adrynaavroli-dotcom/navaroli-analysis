# Methodology standard and IRS check (read-only proposal)

## 1. Common methodology structure

The model is `src/components/volatility/Methodology.tsx` (46 lines). It is a collapsible card with a formula block (`F`) and one section per estimator, and it ends with a "Limitations" section. It has no sections for objective, data source, validation or version. Every tool's section would use the same eight headings, and a heading with no support in the code or docs shows "Not documented yet" instead of being left out:

1. Objective and use case
2. Formulas and notation (symbols, units, annualisation)
3. Input data, source and conventions (provider, price field, frequency, alignment)
4. Assumptions
5. Implementation and estimation procedure (algorithm, initialisation, tolerances, which module)
6. Validation and diagnostics (tests, independent reference, evidence file, status)
7. Limitations and when not to rely on the output
8. Reproducibility and version (model ID, implementation version, snapshot or hash, last validated commit)

Content comes from existing sources (`docs/quant/*.md`, `src/lib/quant-matrix/data.ts` fields `mathematicalModel`, `limitations` and `validation`). It is never written fresh in the component.

## 2. Page-by-page gaps

| Page | Methodology on page | Supporting docs | Gaps |
|---|---|---|---|
| Volatility (`VolatilityAnalytics.tsx`) | Yes | returns-engine, garch, asymmetric-garch, volatility-forecasting, time-series-diagnostics | Missing headings: objective, validation, reproducibility/version. GARCH, GJR and forecasting have docs but no on-page section. The price-basis wording ("adjusted for splits, not necessarily dividends") needs checking against the live price field (see gotcha 5). |
| Correlation (`CorrelationAnalytics.tsx`) | None | correlation-engine.md (pipeline, definitions, validation, EWMA, limitations) | No on-page section. Docs have no explicit version or reproducibility section. |
| Portfolio Optimization (`PortfolioOptimization.tsx`) | None | minimum-variance.md (model, data, walk-forward, versioning, reproducibility, limitations) | No on-page section. Validation state is still open: terminal matched-ratio parity between TypeScript and Python, final-head gates, evidence still at @1.1.0. The page must not say "validated / completed". |
| Options Pricing (`OptionsPricing.tsx`, `src/components/options/*`) | None | No `docs/quant` file. Memory notes only (Black-Scholes, CRR, Monte Carlo, A&S CDF, IV surface). | No specification document, no recorded validation evidence and no version. The IV surface interpolation and arbitrage-check method are undocumented. |
| Valuation (`ValuationEngine.tsx`, `src/components/valuation/*`) | None | No `docs/quant` file | DCF, reverse DCF, ROIC and LBO (Newton-Raphson IRR) have no specification document. DCF inputs are built separately in three places (gotcha 4), so the page cannot claim a single input convention. |

## 3. Interest Rate Swap check

I found no IRS calculator or swap-pricing engine in `src/lib`, `supabase/functions`, `docs` or `validation`. The only related items are a FRED Treasury yield-curve dataset (`quant-matrix/data.ts:39`, served by `fetch-fred-data`) and a planned item ADV-017 "Fixed Income Curve Risk" marked VERIFY.

What the repository would need (only the elements, no formulas):
- Curve input: an extension to the FRED series allowlist (it currently allows 11 Macro series), with as-of dates.
- Day-count, calendar and business-day adjustment conventions as explicit typed parameters.
- Schedule generation for the fixed and floating legs.
- A discount-factor and curve-construction module (bootstrapping/interpolation), tested on its own.
- Leg valuation, par rate and sensitivity outputs, each with an independent reference test.
- A Quant Matrix entry, a `docs/quant/irs.md` specification and evidence, following the existing pattern.

To recover from the Master's Obsidian vault (do not guess): the pricing formulas, the chosen conventions (day count, compounding, single- or multi-curve, which floating index), the curve-construction method, the interpolation choice, worked numerical examples to use as test vectors, and the scope of risk measures.

## 4. Smallest next step

Turn the existing Volatility `Methodology.tsx` into a shared `MethodologySection` component with the eight headings as typed props (a missing heading shows "Not documented yet"). Then use it on the Correlation page only, filled strictly from `docs/quant/correlation-engine.md` and its Quant Matrix entry. Volatility keeps its current text, under the same headings. Other pages follow one at a time.

## Technical details

- Proposed props: `{ title, objective?, formulas?: {label, expr, note}[], data?, assumptions?, procedure?, validation?: {status, evidence}, limitations?, version? }`.
- The validation status should come from Quant Matrix status, not hard-coded "validated" text.

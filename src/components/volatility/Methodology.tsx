import { MethodologySection } from '@/components/methodology/MethodologySection';

// Preserve the existing scope and wording; unprovided headings remain explicit gaps.
export function Methodology() {
  return <MethodologySection
    title="7. Methodology"
    formulas={[
      { label: "Log returns", expr: "r_t = ln(P_t / P_(t-1))", note: "Time-additive and symmetric. Prices use the Returns Engine: Yahoo adjclose (splits + dividends) is preferred when coverage is at least 95% of valid closes; otherwise close (split-adjusted only) is used and flagged UNADJUSTED_DIVIDENDS." },
      { label: "Historical volatility", expr: "σ = √252 · std(r)", note: "Sample standard deviation (n−1) over the full sample. 252 is the trading-day annualization convention, which assumes i.i.d. returns (square-root-of-time scaling)." },
      { label: "Rolling volatility", expr: "σ_t = √252 · std(r_(t−n+1) … r_t)", note: "Trailing window that uses only information available at t. Equal weights inside the window; values are undefined until n observations exist. Shocks enter and leave the estimate abruptly (\"ghost\" effects)." },
      { label: "EWMA", expr: "σ²_t = λ σ²_(t−1) + (1−λ) r²_(t−1)", note: "Initialized with the sample variance of the first 20 returns. σ_t uses returns up to t−1, so it is an ex-ante estimate. Assumes zero mean daily return and no mean reversion to a long-run variance (unlike GARCH). λ = 0.94 is the RiskMetrics daily convention." },
      { label: "Jarque-Bera test", expr: "JB = n/6 · (S² + (K−3)²/4) ~ χ²(2)", note: "Asymptotic test of skewness 0 and kurtosis 3. Sensitive to sample size and to volatility clustering (returns are not i.i.d.), so rejection indicates departure from normality under the i.i.d. assumption, not a specific alternative distribution." },
    ]}
    limitations={"All estimates are descriptive and backward-looking; they are not forecasts. Results depend on sample period, data quality and the annualization convention."}
  />;
}

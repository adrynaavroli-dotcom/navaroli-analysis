import { useState, useCallback } from 'react';
import { Header } from '@/components/layout/Header';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { MarketDataPanel } from '@/components/options/MarketDataPanel';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Calculator, TrendingUp, TrendingDown, Activity, BarChart3, Loader2, Grid3x3, GitBranch, LineChart, HelpCircle, ChevronDown, ChevronUp } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { SensitivityChart } from '@/components/options/SensitivityChart';
import { BinomialTreeChart } from '@/components/options/BinomialTreeChart';
import { PayoffDiagram } from '@/components/options/PayoffDiagram';
import { VolatilitySurface } from '@/components/options/VolatilitySurface';
import { OptionsPricingMethodology } from '@/components/methodology/OptionsPricingMethodology';
import { AssetTypeSelector, inferExerciseStyle, type AssetType } from '@/components/options/AssetTypeSelector';
import {
  computeValuations,
  validateOptionInputs,
  bsGreeks,
  DEFAULT_BINOMIAL_STEPS,
  DEFAULT_MC_SIMULATIONS,
  DEFAULT_MC_SEED,
  type OptionInputs,
  type ValuationOutput,
  type OptionGreeks,
  type ExerciseStyle,
} from '@/lib/options';
import { supabase } from '@/integrations/supabase/client';
import { useAuth } from '@/hooks/useAuth';

function formatPrice(v: number | null): string {
  return v === null ? '—' : v.toFixed(4);
}

function formatGreek(v: number): string {
  return v.toFixed(6);
}

export default function OptionsPricing() {
  const { user } = useAuth();

  const [inputs, setInputs] = useState({
    spotPrice: '100',
    strikePrice: '105',
    riskFreeRate: '5',
    dividendYield: '0',
    volatility: '25',
    expiryDate: '',
    exerciseStyle: 'european' as ExerciseStyle,
    binomialSteps: String(DEFAULT_BINOMIAL_STEPS),
    monteCarloSims: String(DEFAULT_MC_SIMULATIONS),
    monteCarloSeed: String(DEFAULT_MC_SEED),
  });

  const [result, setResult] = useState<ValuationOutput | null>(null);
  const [greeks, setGreeks] = useState<OptionGreeks | null>(null);
  const [calculationError, setCalculationError] = useState('');
  const [computing, setComputing] = useState(false);
  const [autoFetching, setAutoFetching] = useState(false);
  const [ticker, setTicker] = useState('');
  const [assetType, setAssetType] = useState<AssetType>('stock');
  const [marketDataOpen, setMarketDataOpen] = useState(false);
  const [showTickerHelp, setShowTickerHelp] = useState(false);

  const calculateTimeToExpiry = (dateStr: string): number => {
    if (!dateStr) return 0;
    const expiry = new Date(dateStr);
    if (!Number.isFinite(expiry.getTime())) return Number.NaN;
    const now = new Date();
    const days = (expiry.getTime() - now.getTime()) / (1000 * 60 * 60 * 24);
    return Math.max(days / 365, 0);
  };

  const handleCompute = useCallback(() => {
    const parseInput = (value: string) => value.trim() === '' ? Number.NaN : Number(value);
    const s = parseInput(inputs.spotPrice);
    const k = parseInput(inputs.strikePrice);
    const r = parseInput(inputs.riskFreeRate) / 100;
    const q = parseInput(inputs.dividendYield) / 100;
    const sigma = parseInput(inputs.volatility) / 100;
    const t = inputs.expiryDate ? calculateTimeToExpiry(inputs.expiryDate) : 0.25;
    const binomialSteps = inputs.binomialSteps.trim() === '' ? DEFAULT_BINOMIAL_STEPS : parseInput(inputs.binomialSteps);
    const monteCarloSims = inputs.monteCarloSims.trim() === '' ? DEFAULT_MC_SIMULATIONS : parseInput(inputs.monteCarloSims);
    const monteCarloSeed = inputs.monteCarloSeed.trim() === '' ? DEFAULT_MC_SEED : parseInput(inputs.monteCarloSeed);

    const optionInputs: OptionInputs = {
      spotPrice: s, strikePrice: k, riskFreeRate: r, dividendYield: q,
      volatility: sigma, timeToExpiry: t,
      exerciseStyle: inputs.exerciseStyle,
      binomialSteps,
      monteCarloSims,
      monteCarloSeed,
    };
    const validationError = validateOptionInputs(optionInputs);
    if (validationError) {
      setCalculationError(validationError);
      return;
    }

    setCalculationError('');
    setComputing(true);
    // A short scheduling delay lets the busy state paint before the synchronous calculations.
    setTimeout(() => {
      try {
        const val = computeValuations(optionInputs);
        const gr = bsGreeks(s, k, r, q, sigma, t);
        setResult(val);
        setGreeks(gr);
      } catch (e) {
        setCalculationError(e instanceof Error ? e.message : 'Option pricing failed. Check the inputs and try again.');
      } finally {
        setComputing(false);
      }
    }, 50);
  }, [inputs]);

  const [fetchError, setFetchError] = useState('');

  const handleAutoFetch = useCallback(async () => {
    if (!ticker.trim()) return;
    setAutoFetching(true);
    setFetchError('');
    try {
      const { data, error } = await supabase.functions.invoke('fetch-stock-data', {
        body: { ticker: ticker.trim().toUpperCase() },
      });
      if (error || data?.error) {
        setFetchError(data?.error || 'Ticker not found. For European stocks use Yahoo format (e.g. MC.PA for LVMH)');
      } else if (data?.currentPrice) {
        setInputs(prev => ({ ...prev, spotPrice: String(data.currentPrice) }));
        setFetchError('');
      } else {
        setFetchError('No price data returned');
      }
    } catch (e) {
      console.error('Auto-fetch error:', e);
      setFetchError('Connection error');
    }
    setAutoFetching(false);
  }, [ticker]);

  const updateInput = (key: string, value: string) => {
    setInputs(prev => ({ ...prev, [key]: value }));
    setCalculationError('');
  };

  const effectiveModel = result?.models[result.effectiveMethod];

  return (
    <div className="min-h-screen bg-background">
      <Header />
      <main className="container py-6 md:py-10 space-y-6">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl md:text-3xl font-bold tracking-tight flex items-center gap-2">
              <Calculator className="h-7 w-7" />
              Options Pricing Engine
            </h1>
            <p className="text-muted-foreground mt-1">
              Black-Scholes, Binomial CRR & Monte Carlo valuation
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* LEFT: Inputs */}
          <div className="lg:col-span-4 space-y-4">
            {/* Auto-Fetch */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between">
                  <CardTitle className="text-sm font-medium">Auto-Fetch Price</CardTitle>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        onClick={() => setShowTickerHelp(!showTickerHelp)}
                        className="text-muted-foreground hover:text-foreground transition-colors"
                      >
                        <HelpCircle className="h-4 w-4" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent side="left" className="text-xs max-w-[200px]">
                      Click to see ticker format examples for international markets
                    </TooltipContent>
                  </Tooltip>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {showTickerHelp && (
                  <div className="rounded-md border border-border bg-muted/30 p-3 space-y-2 text-xs">
                    <p className="font-medium text-foreground">Ticker Format Guide</p>
                    <p className="text-muted-foreground leading-relaxed">
                      Uses Yahoo Finance format. US tickers work directly. For international stocks, add the exchange suffix:
                    </p>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono text-[11px]">
                      <span className="text-muted-foreground">🇺🇸 US:</span><span>AAPL, MSFT</span>
                      <span className="text-muted-foreground">🇪🇸 Madrid:</span><span>SAN.MC, ITX.MC</span>
                      <span className="text-muted-foreground">🇫🇷 Paris:</span><span>MC.PA, BNP.PA</span>
                      <span className="text-muted-foreground">🇩🇪 Frankfurt:</span><span>SAP.DE, BMW.DE</span>
                      <span className="text-muted-foreground">🇬🇧 London:</span><span>SHEL.L, AZN.L</span>
                      <span className="text-muted-foreground">🇯🇵 Tokyo:</span><span>7203.T</span>
                      <span className="text-muted-foreground">🇭🇰 Hong Kong:</span><span>0700.HK</span>
                    </div>
                    <p className="text-muted-foreground text-[10px] leading-relaxed pt-1 border-t border-border/50">
                      💡 Search your stock on <a href="https://finance.yahoo.com" target="_blank" rel="noopener noreferrer" className="underline hover:text-foreground">finance.yahoo.com</a> to find the exact ticker symbol.
                    </p>
                  </div>
                )}
                <AssetTypeSelector
                  value={assetType}
                  onChange={(type, defaultExercise) => {
                    setAssetType(type);
                    setInputs(prev => ({ ...prev, exerciseStyle: defaultExercise }));
                  }}
                  onTickerSelect={(t) => {
                    setTicker(t);
                    const style = inferExerciseStyle(t, assetType);
                    setInputs(prev => ({ ...prev, exerciseStyle: style }));
                  }}
                />
                <div className="flex gap-2">
                  <Input
                    placeholder="AAPL, MC.PA, SAN.MC..."
                    value={ticker}
                    onChange={e => {
                      setTicker(e.target.value);
                      const style = inferExerciseStyle(e.target.value, assetType);
                      setInputs(prev => ({ ...prev, exerciseStyle: style }));
                    }}
                    onKeyDown={e => e.key === 'Enter' && handleAutoFetch()}
                    className="font-mono"
                  />
                  <Button size="sm" onClick={handleAutoFetch} disabled={autoFetching}>
                    {autoFetching ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Fetch'}
                  </Button>
                </div>
                {fetchError && (
                  <p className="text-xs text-destructive">{fetchError}</p>
                )}
                {ticker.trim() && (
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full gap-2"
                    onClick={() => setMarketDataOpen(true)}
                  >
                    <LineChart className="h-4 w-4" />
                    Options Chain & Volatility
                  </Button>
                )}
              </CardContent>
            </Card>

            {/* Parameters */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-medium">Parameters</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Spot Price (S)</Label>
                    <Input type="number" value={inputs.spotPrice} onChange={e => updateInput('spotPrice', e.target.value)} className="font-mono h-9" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Strike (K)</Label>
                    <Input type="number" value={inputs.strikePrice} onChange={e => updateInput('strikePrice', e.target.value)} className="font-mono h-9" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Risk-Free Rate (%)</Label>
                    <Input type="number" value={inputs.riskFreeRate} onChange={e => updateInput('riskFreeRate', e.target.value)} className="font-mono h-9" step="0.1" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Div. Yield (%)</Label>
                    <Input type="number" value={inputs.dividendYield} onChange={e => updateInput('dividendYield', e.target.value)} className="font-mono h-9" step="0.1" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Volatility σ (%)</Label>
                    <Input type="number" value={inputs.volatility} onChange={e => updateInput('volatility', e.target.value)} className="font-mono h-9" step="0.5" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Expiry Date</Label>
                    <Input type="date" value={inputs.expiryDate} onChange={e => updateInput('expiryDate', e.target.value)} className="font-mono h-9" />
                  </div>
                </div>

                <Separator />

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Exercise Style</Label>
                  <Select value={inputs.exerciseStyle} onValueChange={v => updateInput('exerciseStyle', v)}>
                    <SelectTrigger className="h-9"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="european">European</SelectItem>
                      <SelectItem value="american">American</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Binomial Steps</Label>
                    <Input type="number" value={inputs.binomialSteps} onChange={e => updateInput('binomialSteps', e.target.value)} className="font-mono h-9" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">MC Simulations</Label>
                    <Input type="number" value={inputs.monteCarloSims} onChange={e => updateInput('monteCarloSims', e.target.value)} className="font-mono h-9" />
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">MC Seed (32-bit)</Label>
                    <Input type="number" min="0" max="4294967295" step="1" value={inputs.monteCarloSeed} onChange={e => updateInput('monteCarloSeed', e.target.value)} className="font-mono h-9" />
                  </div>
                </div>

                <Button onClick={handleCompute} className="w-full" disabled={computing}>
                  {computing ? <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Computing...</> : <><Calculator className="h-4 w-4 mr-2" /> Calculate</>}
                </Button>
                {calculationError && (
                  <p role="alert" className="text-sm text-destructive">{calculationError}</p>
                )}
              </CardContent>
            </Card>
          </div>

          {/* RIGHT: Results */}
          <div className="lg:col-span-8 space-y-4">
            {!result ? (
              <Card className="flex items-center justify-center min-h-[400px]">
                <div className="text-center text-muted-foreground">
                  <Activity className="h-12 w-12 mx-auto mb-3 opacity-30" />
                  <p className="text-sm">Enter parameters and click Calculate</p>
                </div>
              </Card>
            ) : (
              <Tabs defaultValue="summary" className="space-y-4">
                <TabsList className="grid grid-cols-4 md:grid-cols-7 w-full max-w-4xl h-auto">
                  <TabsTrigger value="summary">Summary</TabsTrigger>
                  <TabsTrigger value="greeks">Greeks</TabsTrigger>
                  <TabsTrigger value="payoff">Payoff</TabsTrigger>
                  <TabsTrigger value="sensitivity">Sensitivity</TabsTrigger>
                  <TabsTrigger value="tree">Tree</TabsTrigger>
                  <TabsTrigger value="surface">3D Vol Surface</TabsTrigger>
                  <TabsTrigger value="compare">Compare</TabsTrigger>
                </TabsList>

                {/* Summary Tab */}
                <TabsContent value="summary" className="space-y-4">
                  {/* Effective Model Result */}
                  <Card>
                    <CardHeader className="pb-3">
                      <div className="flex items-center justify-between">
                        <CardTitle className="text-sm font-medium">
                          Effective Model
                        </CardTitle>
                        <Badge variant="outline" className="font-mono text-xs">
                          {result.effectiveLabel}
                        </Badge>
                      </div>
                    </CardHeader>
                    <CardContent>
                      <div className="grid grid-cols-2 gap-6">
                        <div className="space-y-2">
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <TrendingUp className="h-3.5 w-3.5 text-success" />
                            CALL
                          </div>
                          <p className="text-3xl font-bold font-mono tracking-tight">
                            {formatPrice(effectiveModel?.call ?? null)}
                          </p>
                        </div>
                        <div className="space-y-2">
                          <div className="flex items-center gap-2 text-xs text-muted-foreground">
                            <TrendingDown className="h-3.5 w-3.5 text-destructive" />
                            PUT
                          </div>
                          <p className="text-3xl font-bold font-mono tracking-tight">
                            {formatPrice(effectiveModel?.put ?? null)}
                          </p>
                        </div>
                      </div>
                    </CardContent>
                  </Card>

                  {/* Quick Greeks */}
                  {greeks && (
                    <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                      {[
                        { label: 'Call Δ', value: greeks.callDelta, color: 'text-success' },
                        { label: 'Put Δ', value: greeks.putDelta, color: 'text-destructive' },
                        { label: 'Γ', value: greeks.gamma },
                        { label: 'Vega', value: greeks.vega },
                      ].map(g => (
                        <Card key={g.label}>
                          <CardContent className="p-3">
                            <p className="text-xs text-muted-foreground">{g.label}</p>
                            <p className={`text-lg font-mono font-semibold ${g.color || ''}`}>
                              {formatGreek(g.value)}
                            </p>
                          </CardContent>
                        </Card>
                      ))}
                    </div>
                  )}
                </TabsContent>

                {/* Greeks Tab */}
                <TabsContent value="greeks">
                  {greeks && (
                    <Card>
                      <CardHeader className="pb-3">
                        <CardTitle className="text-sm font-medium flex items-center gap-2">
                          <BarChart3 className="h-4 w-4" />
                          Black-Scholes Greeks
                        </CardTitle>
                      </CardHeader>
                      <CardContent>
                        <div className="overflow-x-auto">
                          <table className="w-full text-sm">
                            <thead>
                              <tr className="border-b">
                                <th className="text-left py-2 px-3 text-muted-foreground font-medium">Greek</th>
                                <th className="text-right py-2 px-3 text-muted-foreground font-medium">Call</th>
                                <th className="text-right py-2 px-3 text-muted-foreground font-medium">Put</th>
                              </tr>
                            </thead>
                            <tbody className="font-mono">
                              <tr className="border-b border-border/50">
                                <td className="py-2 px-3">Delta (Δ)</td>
                                <td className="py-2 px-3 text-right text-success">{formatGreek(greeks.callDelta)}</td>
                                <td className="py-2 px-3 text-right text-destructive">{formatGreek(greeks.putDelta)}</td>
                              </tr>
                              <tr className="border-b border-border/50">
                                <td className="py-2 px-3">Gamma (Γ)</td>
                                <td className="py-2 px-3 text-right" colSpan={2}>{formatGreek(greeks.gamma)}</td>
                              </tr>
                              <tr className="border-b border-border/50">
                                <td className="py-2 px-3">Vega (ν)</td>
                                <td className="py-2 px-3 text-right" colSpan={2}>{formatGreek(greeks.vega)}</td>
                              </tr>
                              <tr className="border-b border-border/50">
                                <td className="py-2 px-3">Theta (Θ)</td>
                                <td className="py-2 px-3 text-right text-destructive">{formatGreek(greeks.callTheta)}</td>
                                <td className="py-2 px-3 text-right text-destructive">{formatGreek(greeks.putTheta)}</td>
                              </tr>
                              <tr>
                                <td className="py-2 px-3">Rho (ρ)</td>
                                <td className="py-2 px-3 text-right">{formatGreek(greeks.callRho)}</td>
                                <td className="py-2 px-3 text-right">{formatGreek(greeks.putRho)}</td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                      </CardContent>
                    </Card>
                  )}
                </TabsContent>

                {/* Payoff Tab */}
                <TabsContent value="payoff">
                  <PayoffDiagram
                    spotPrice={parseFloat(inputs.spotPrice)}
                    strikePrice={parseFloat(inputs.strikePrice)}
                    callPremium={effectiveModel?.call ?? 0}
                    putPremium={effectiveModel?.put ?? 0}
                  />
                </TabsContent>

                {/* Sensitivity Tab */}
                <TabsContent value="sensitivity">
                  <SensitivityChart
                    spotPrice={parseFloat(inputs.spotPrice)}
                    strikePrice={parseFloat(inputs.strikePrice)}
                    riskFreeRate={parseFloat(inputs.riskFreeRate) / 100}
                    dividendYield={parseFloat(inputs.dividendYield) / 100}
                    volatility={parseFloat(inputs.volatility) / 100}
                    timeToExpiry={inputs.expiryDate ? calculateTimeToExpiry(inputs.expiryDate) : 0.25}
                  />
                </TabsContent>

                {/* Tree Tab */}
                <TabsContent value="tree">
                  <BinomialTreeChart
                    spotPrice={parseFloat(inputs.spotPrice)}
                    strikePrice={parseFloat(inputs.strikePrice)}
                    riskFreeRate={parseFloat(inputs.riskFreeRate) / 100}
                    dividendYield={parseFloat(inputs.dividendYield) / 100}
                    volatility={parseFloat(inputs.volatility) / 100}
                    timeToExpiry={inputs.expiryDate ? calculateTimeToExpiry(inputs.expiryDate) : 0.25}
                    isAmerican={inputs.exerciseStyle === 'american'}
                  />
                </TabsContent>

                {/* 3D Volatility Surface Tab */}
                <TabsContent value="surface">
                  <VolatilitySurface
                    defaultTicker={ticker}
                    riskFreeRate={parseFloat(inputs.riskFreeRate) / 100 || 0}
                    dividendYield={parseFloat(inputs.dividendYield) / 100 || 0}
                  />
                </TabsContent>

                <TabsContent value="compare">
                  <Card>
                    <CardHeader className="pb-3">
                      <CardTitle className="text-sm font-medium">Multi-Model Comparison</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <div className="overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead>
                            <tr className="border-b">
                              <th className="text-left py-2 px-3 text-muted-foreground font-medium">Model</th>
                              <th className="text-right py-2 px-3 text-muted-foreground font-medium">Call</th>
                              <th className="text-right py-2 px-3 text-muted-foreground font-medium">Put</th>
                              <th className="text-right py-2 px-3 text-muted-foreground font-medium">Call Δ vs Effective</th>
                              <th className="text-right py-2 px-3 text-muted-foreground font-medium">Put Δ vs Effective</th>
                            </tr>
                          </thead>
                          <tbody className="font-mono">
                            {Object.entries(result.models).map(([key, model]) => {
                              const isEffective = key === result.effectiveMethod;
                              const refCall = effectiveModel?.call ?? 0;
                              const refPut = effectiveModel?.put ?? 0;
                              const callDiff = model.call !== null && refCall ? ((model.call - refCall) / refCall * 100) : null;
                              const putDiff = model.put !== null && refPut ? ((model.put - refPut) / refPut * 100) : null;

                              return (
                                <tr key={key} className={`border-b border-border/50 ${isEffective ? 'bg-accent/30' : ''}`}>
                                  <td className="py-2 px-3">
                                    <div className="flex items-center gap-2">
                                      {model.label}
                                      {isEffective && <Badge variant="secondary" className="text-[10px] px-1.5">Primary</Badge>}
                                    </div>
                                  </td>
                                  <td className="py-2 px-3 text-right">{formatPrice(model.call)}</td>
                                  <td className="py-2 px-3 text-right">{formatPrice(model.put)}</td>
                                  <td className={`py-2 px-3 text-right ${isEffective ? '' : callDiff !== null ? (Math.abs(callDiff) < 1 ? 'text-success' : 'text-muted-foreground') : ''}`}>
                                    {isEffective ? '—' : callDiff !== null ? `${callDiff >= 0 ? '+' : ''}${callDiff.toFixed(2)}%` : '—'}
                                  </td>
                                  <td className={`py-2 px-3 text-right ${isEffective ? '' : putDiff !== null ? (Math.abs(putDiff) < 1 ? 'text-success' : 'text-muted-foreground') : ''}`}>
                                    {isEffective ? '—' : putDiff !== null ? `${putDiff >= 0 ? '+' : ''}${putDiff.toFixed(2)}%` : '—'}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </CardContent>
                  </Card>
                  {result.models['Monte Carlo']?.callStatistics && result.models['Monte Carlo']?.putStatistics && (
                    <Card className="mt-4">
                      <CardHeader className="pb-2">
                        <CardTitle className="text-sm font-medium">Monte Carlo diagnostics</CardTitle>
                        <p className="text-xs text-muted-foreground">
                          95% normal-approximation intervals, using independent antithetic pair averages
                        </p>
                      </CardHeader>
                      <CardContent className="space-y-3">
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead>
                              <tr className="border-b">
                                <th className="py-2 text-left">Statistic</th>
                                <th className="py-2 text-right">Call</th>
                                <th className="py-2 text-right">Put</th>
                              </tr>
                            </thead>
                            <tbody className="font-mono">
                              <tr className="border-b border-border/50">
                                <td className="py-2">Standard error</td>
                                <td className="py-2 text-right">{result.models['Monte Carlo'].callStatistics.standardError.toFixed(6)}</td>
                                <td className="py-2 text-right">{result.models['Monte Carlo'].putStatistics.standardError.toFixed(6)}</td>
                              </tr>
                              <tr>
                                <td className="py-2">95% confidence interval</td>
                                <td className="py-2 text-right">
                                  [{result.models['Monte Carlo'].callStatistics.confidenceInterval95.lower.toFixed(4)}, {result.models['Monte Carlo'].callStatistics.confidenceInterval95.upper.toFixed(4)}]
                                </td>
                                <td className="py-2 text-right">
                                  [{result.models['Monte Carlo'].putStatistics.confidenceInterval95.lower.toFixed(4)}, {result.models['Monte Carlo'].putStatistics.confidenceInterval95.upper.toFixed(4)}]
                                </td>
                              </tr>
                            </tbody>
                          </table>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {result.models['Monte Carlo'].simulationsUsed?.toLocaleString()} of {result.models['Monte Carlo'].simulationsRequested?.toLocaleString()} requested paths used · Seed {result.models['Monte Carlo'].seed}
                        </p>
                      </CardContent>
                    </Card>
                  )}
                </TabsContent>
              </Tabs>
            )}
          </div>
        </div>
        <OptionsPricingMethodology />
      </main>

      <MarketDataPanel
        open={marketDataOpen}
        onOpenChange={setMarketDataOpen}
        ticker={ticker}
        onApplyStrike={(strike, expiration, iv) => {
          setInputs(prev => ({
            ...prev,
            strikePrice: String(strike),
            expiryDate: expiration,
            volatility: String(iv.toFixed(1)),
          }));
        }}
        onApplyVolatility={(vol) => {
          setInputs(prev => ({ ...prev, volatility: String(vol.toFixed(1)) }));
        }}
      />
    </div>
  );
}

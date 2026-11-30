import { serve } from "https://deno.land/std@0.168.0/http/server.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-supabase-client-platform, x-supabase-client-platform-version, x-supabase-client-runtime, x-supabase-client-runtime-version',
};

const ALLOWED_SERIES = new Set([
  'CPIAUCSL', 'CPILFESL', 'DGS10', 'GDP', 'PAYEMS', 'RRPONTSYD', 'STLFSI2', 'T10Y2Y', 'UMCSENT', 'UNRATE', 'WTREGEN',
]);

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    const fredApiKey = Deno.env.get('FRED_API_KEY')?.trim();
    if (!fredApiKey) {
      return new Response(
        JSON.stringify({ error: 'FRED_API_KEY not configured' }),
        { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const url = new URL(req.url);
    const seriesId = url.searchParams.get('series_id');
    const observationStart = url.searchParams.get('observation_start') || '2015-01-01';
    const frequency = url.searchParams.get('frequency') || '';

    if (!seriesId) {
      return new Response(
        JSON.stringify({ error: 'series_id parameter required' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    // Only the series the Macro dashboard uses (src/lib/macro-data.ts) may be fetched with the server key.
    if (!ALLOWED_SERIES.has(seriesId.toUpperCase())) {
      return new Response(
        JSON.stringify({ error: 'series_id not allowed' }),
        { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const fredUrl = new URL('https://api.stlouisfed.org/fred/series/observations');
    fredUrl.searchParams.set('series_id', seriesId.toUpperCase());
    fredUrl.searchParams.set('api_key', fredApiKey);
    fredUrl.searchParams.set('file_type', 'json');
    fredUrl.searchParams.set('observation_start', observationStart);
    fredUrl.searchParams.set('sort_order', 'asc');
    if (frequency) {
      fredUrl.searchParams.set('frequency', frequency);
    }

    const fredResponse = await fetch(fredUrl.toString());

    if (!fredResponse.ok) {
      const errorText = await fredResponse.text();
      console.error('FRED API error:', fredResponse.status, errorText);
      return new Response(
        JSON.stringify({ error: `FRED API error: ${fredResponse.status}` }),
        { status: fredResponse.status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
      );
    }

    const fredData = await fredResponse.json();

    // Transform to simplified format
    const observations = (fredData.observations || [])
      .filter((obs: { value: string }) => obs.value !== '.')
      .map((obs: { date: string; value: string }) => ({
        date: obs.date,
        value: parseFloat(obs.value),
      }));

    return new Response(
      JSON.stringify({
        series_id: seriesId.toUpperCase(),
        count: observations.length,
        data: observations,
      }),
      {
        headers: {
          ...corsHeaders,
          'Content-Type': 'application/json',
          'Cache-Control': 'public, max-age=3600', // Cache 1 hour
        },
      }
    );
  } catch (error: unknown) {
    console.error('Error in fetch-fred-data:', error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return new Response(
      JSON.stringify({ error: message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
});

import type { MarketDataCapabilityReadiness, MarketDataReadiness as Readiness } from '@/lib/hooks';

const STATUS: Record<MarketDataCapabilityReadiness['status'], string> = {
  ok: 'OK',
  degraded: 'Degraded or not yet observed',
  error: 'Error',
  not_configured: 'Not configured',
};

function Capability({ label, data }: { label: string; data?: MarketDataCapabilityReadiness | null }) {
  return (
    <div>
      <h4>{label} provider</h4>
      {!data ? <p>Readiness not reported.</p> : (
        <dl>
          <div><dt>Selection</dt><dd>{data.selected ? 'Selected' : 'Selection not confirmed'}: {data.providerId}</dd></div>
          <div><dt>Configuration</dt><dd>{data.configured ? 'Configured' : 'Not configured'}</dd></div>
          <div><dt>Observation</dt><dd>{data.hasSuccessfulData ? 'Successful data observed' : 'No successful data observed'} in this process.</dd></div>
          <div><dt>Last reported status</dt><dd>{STATUS[data.status] ?? 'Unknown'}</dd></div>
          {data.hasSuccessfulData && (
            <div><dt>Last successful retrieval</dt><dd>{data.lastSuccessAt
              ? <time dateTime={data.lastSuccessAt}>{data.lastSuccessAt}</time> : 'Time unavailable'}</dd></div>
          )}
          {data.status === 'error' && <div><dt>Next step</dt><dd>Check provider configuration and availability.</dd></div>}
          {!data.configured && <div><dt>Next step</dt><dd>Configure this provider on the server.</dd></div>}
        </dl>
      )}
    </div>
  );
}

export function MarketDataReadiness({ readiness, isLoading, hasError }: {
  readiness?: Readiness;
  isLoading: boolean;
  hasError: boolean;
}) {
  return (
    <section className="card" aria-labelledby="market-data-readiness-title">
      <div className="card-header">
        <h3 className="card-title" id="market-data-readiness-title">Selected market data providers</h3>
      </div>
      <div className="card-body stack">
        <p>Observations are process-local, not verified access or a guarantee of live data.
          Retrieval time is not the source observation time.</p>
        {hasError && <p role="status">{readiness
          ? 'Provider health refresh failed; last reported readiness may be out of date.'
          : 'Market data readiness unavailable. Check the API connection.'}</p>}
        {!readiness && !hasError && <p role="status">{isLoading
          ? 'Loading market data readiness…'
          : 'Market data readiness not reported by this API.'}</p>}
        {readiness && (
          <div className="grid grid-2">
            <Capability label="Quote" data={readiness.quote} />
            <Capability label="Candle" data={readiness.candle} />
          </div>
        )}
      </div>
    </section>
  );
}

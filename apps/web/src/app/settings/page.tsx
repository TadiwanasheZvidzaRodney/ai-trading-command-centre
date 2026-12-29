'use client';

import { ResearchSummaries } from '@/components/hybrid/ResearchSummaries';
import { SystemHealth } from '@/components/mt5/SystemHealth';
import { PushSettings } from '@/components/mt5/PushSettings';
import { AlertTriangle, Server } from 'lucide-react';
import Link from 'next/link';
import { MarketDataReadiness } from '@/components/MarketDataReadiness';
import { ProviderTable } from '@/components/ProviderTable';
import { useAuthStatus, useProviders, useSystemInfo } from '@/lib/hooks';

export default function SettingsPage() {
  const info = useSystemInfo();
  const providers = useProviders();
  const auth = useAuthStatus();

  if (info.error) {
    return (
      <div className="page">
        <div className="banner error">
          <AlertTriangle size={16} />
          <span>
            {info.error.status === 401
              ? 'Sign in to view system configuration.'
              : `Configuration unavailable: ${info.error.message}`}
          </span>
          {info.error.status === 401 && (
            <Link href="/login" className="btn btn-sm">
              Sign in
            </Link>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      {auth.data?.mode === 'session' && auth.data.authenticated && auth.data.user && (
        <>
          {' '}
          <SystemHealth owner={auth.data.user.id} />{' '}
          <ResearchSummaries key={auth.data.user.id} />
          <details>
            <summary>Push notifications</summary>
            <PushSettings key={auth.data.user.id} owner={auth.data.user.id} />
          </details>
        </>
      )}
      <div className="grid grid-2">
        <section className="card">
          <div className="card-header">
            <h3 className="card-title">Runtime</h3>
            <Server size={15} className="dim" />
          </div>
          <div className="table-wrap">
            <table>
              <tbody>
                <tr>
                  <td>Environment</td>
                  <td>
                    <strong>{info.data?.environment ?? '—'}</strong>
                  </td>
                </tr>
                <tr>
                  <td>Version</td>
                  <td className="mono">{info.data?.version ?? '—'}</td>
                </tr>
                <tr>
                  <td>Trading mode</td>
                  <td>
                    <span className="badge ok">{info.data?.tradingMode ?? '—'}</span>
                  </td>
                </tr>
                <tr>
                  <td>Live trading</td>
                  <td>
                    <span className="badge">Disabled</span>
                  </td>
                </tr>
                <tr>
                  <td>Authentication</td>
                  <td>
                    <span className={`badge ${info.data?.authMode === 'disabled' ? 'warn' : 'ok'}`}>
                      {info.data?.authMode ?? '—'}
                    </span>
                  </td>
                </tr>
                <tr>
                  <td>Timezone</td>
                  <td className="mono">{info.data?.timezone ?? '—'}</td>
                </tr>
                <tr>
                  <td>Scheduler</td>
                  <td>{info.data?.schedulerEnabled ? 'Enabled' : 'Disabled'}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <section className="card">
          <div className="card-header">
            <h3 className="card-title">Configured providers</h3>
          </div>
          <div className="table-wrap">
            <table>
              <tbody>
                <tr>
                  <td>Quotes</td>
                  <td className="mono">{info.data?.providers.quote ?? '—'}</td>
                </tr>
                <tr>
                  <td>Candles</td>
                  <td className="mono">{info.data?.providers.candle ?? '—'}</td>
                </tr>
                <tr>
                  <td>News</td>
                  <td className="mono">{info.data?.providers.news ?? '—'}</td>
                </tr>
                <tr>
                  <td>Calendar</td>
                  <td className="mono">{info.data?.providers.calendar ?? '—'}</td>
                </tr>
                <tr>
                  <td>AI narrative</td>
                  <td className="mono">{info.data?.providers.ai ?? '—'}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="card-footer">
            Provider keys are read from server environment variables only. Missing keys show as{' '}
            <code>not_configured</code>; there is no mock fallback.
          </div>
        </section>
      </div>

      <MarketDataReadiness
        readiness={providers.data?.marketDataReadiness}
        isLoading={providers.isLoading}
        hasError={Boolean(providers.error)}
      />

      <section className="card">
        <div className="card-header">
          <h3 className="card-title">Provider health</h3>
          <span className="badge">
            {auth.data?.mode === 'disabled' ? 'Development auth' : 'Session auth'}
          </span>
        </div>
        <ProviderTable providers={providers.data?.providers ?? []} />
      </section>

      <section className="card">
        <div className="card-header">
          <h3 className="card-title">Safety</h3>
        </div>
        <div className="card-body stack small muted">
          <p>
            <strong>Live trading is disabled.</strong> The MT5 Observer is read-only.
          </p>
          <p>
            The server checks risk limits and position sizes. Copilot cannot place or change orders.
          </p>
        </div>
      </section>
    </div>
  );
}


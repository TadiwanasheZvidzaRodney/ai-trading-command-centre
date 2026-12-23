'use client';

import { Challenge } from '@/components/mt5/Challenge';
import { DemoJournal } from '@/components/mt5/DemoJournal';
import type { InstrumentSymbol } from '@atc/shared';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { AnalyticsMetrics } from '@/components/AnalyticsMetrics';
import { JournalTradesTable } from '@/components/JournalTradesTable';
import { PerformanceCharts } from '@/components/PerformanceCharts';
import { usePaperAnalytics, usePaperTrades } from '@/lib/hooks';

const INSTRUMENTS: (InstrumentSymbol | 'ALL')[] = ['ALL', 'XAU/USD', 'EUR/USD', 'GBP/USD'];

export default function JournalPage() {
  const [view, setView] = useState('Paper');
  useEffect(() => {
    const show = () => {
      if (location.hash.startsWith('#challenge')) setView('Challenge');
    };
    show();
    window.addEventListener('hashchange', show);
    return () => window.removeEventListener('hashchange', show);
  }, []);
  return (
    <>
      <div className="segmented" role="group" aria-label="Journal source">
        {['Paper', 'MT5 demo', 'Challenge'].map((label) => (
          <button
            key={label}
            className={'segmented-item' + (view === label ? ' active' : '')}
            aria-pressed={view === label}
            onClick={() => setView(label)}
          >
            {label}
          </button>
        ))}
      </div>
      {view === 'Challenge' ? (
        <Challenge />
      ) : view === 'MT5 demo' ? (
        <DemoJournal />
      ) : (
        <PaperJournal />
      )}
    </>
  );
}

function PaperJournal() {
  const [currentPage, setCurrentPage] = useState(0);
  const [selectedInstrument, setSelectedInstrument] = useState<InstrumentSymbol | 'ALL'>('ALL');

  const analytics = usePaperAnalytics();
  const trades = usePaperTrades(currentPage, {
    instrument: selectedInstrument === 'ALL' ? undefined : selectedInstrument,
  });

  const handleRefresh = useCallback(async () => {
    await Promise.all([analytics.mutate(), trades.mutate()]);
  }, [analytics, trades]);

  const isLoading = analytics.isLoading || trades.isLoading;

  return (
    <div className="page">
      {(analytics.error || trades.error) && (
        <div className="banner error">
          <AlertTriangle size={16} />
          <span>{analytics.error?.message || trades.error?.message || 'Error loading data'}</span>
        </div>
      )}

      <div className="desk-line">
        <h2 className="card-title">Paper performance</h2>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => void handleRefresh()}
          disabled={isLoading}
        >
          <RefreshCw size={14} />
          Refresh
        </button>
      </div>

      {/* Performance Metrics */}
      {!analytics.error && (
        <AnalyticsMetrics analytics={analytics.data ?? null} isLoading={analytics.isLoading} />
      )}

      {/* Performance Charts */}
      {!analytics.error && (
        <PerformanceCharts analytics={analytics.data ?? null} isLoading={analytics.isLoading} />
      )}

      {/* Trades Table with Filters */}
      <div>
        <div className="card" style={{ marginBottom: '14px' }}>
          <div className="card-header">
            <h3 className="card-title">Filters</h3>
          </div>
          <div className="card-body">
            <div>
              <label className="label">Instrument</label>
              <div className="segmented" role="group" aria-label="Instrument">
                {INSTRUMENTS.map((inst) => (
                  <button
                    key={inst}
                    type="button"
                    className={`segmented-item ${selectedInstrument === inst ? 'active' : ''}`}
                    onClick={() => {
                      setSelectedInstrument(inst as InstrumentSymbol | 'ALL');
                      setCurrentPage(0);
                    }}
                    disabled={isLoading}
                  >
                    {inst}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>

        <JournalTradesTable
          trades={trades.data?.trades ?? null}
          isLoading={trades.isLoading}
          total={trades.data?.total ?? 0}
          currentPage={currentPage}
          onPageChange={setCurrentPage}
          onNotesUpdated={handleRefresh}
          error={trades.error}
        />
      </div>
    </div>
  );
}

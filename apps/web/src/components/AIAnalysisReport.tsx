'use client';

import type { CopilotAnalysisResponse } from '@/lib/hooks';
import { AlertTriangle } from 'lucide-react';

function parseMarkdown(md: string): string {
  // Simple markdown to HTML converter - safe for display
  const html = md
    // Escape HTML
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    // Headers
    .replace(/^### (.*?)$/gm, '<h3>$1</h3>')
    .replace(/^## (.*?)$/gm, '<h2>$1</h2>')
    .replace(/^# (.*?)$/gm, '<h1>$1</h1>')
    // Bold and italic
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>')
    // Lists (basic)
    .replace(/^- (.*?)$/gm, '<li>$1</li>')
    // Wrap consecutive list items
    .replace(/(<li>.*?<\/li>)/s, '<ul>$1</ul>')
    // Code blocks
    .replace(/`([^`]*)`/g, '<code>$1</code>')
    // Line breaks
    .replace(/\n/g, '<br/>');

  return html;
}

export function AIAnalysisReport({
  report,
  fallback,
  fallbackReason,
  inferenceTimeMs,
}: {
  report: CopilotAnalysisResponse;
  fallback?: boolean;
  fallbackReason?: string;
  inferenceTimeMs: number;
}) {
  const generatedTime = new Date(report.generated_at);
  const strength = report.evidence.evidence_strength;
  const sources = report.evidence.source_status;

  return (
    <div className="report-container card">
      {(!sources || sources.news === 'unavailable' || sources.calendar === 'unavailable') && (
        <div className="banner warning" role="status">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>
            {!sources ? 'News and calendar source status unavailable for this report.'
              : `Limited report: ${sources.news === 'unavailable' ? 'News unavailable or incomplete. ' : ''}${sources.calendar === 'unavailable' ? 'Calendar unavailable or incomplete.' : ''}`}
            {' '}Missing context limits the evidence; this does not clear event risk.
          </span>
        </div>
      )}
      {fallback && (
        <div className="banner warning" role="status">
          <AlertTriangle size={16} />
          <span>AI model unavailable{fallbackReason ? ` (${fallbackReason})` : ''}. Showing analysis facts only.</span>
        </div>
      )}

      <div className="card-body">
        <section aria-labelledby="evidence-strength-heading">
          <h3 id="evidence-strength-heading">Evidence strength</h3>
          <p>{strength ? <><strong>{strength.level}</strong> · Direction: <strong>{strength.direction}</strong> · Rubric v{strength.version}</> : 'Evidence strength unavailable for this report.'}</p>
          <p>This rating is not a win probability or guarantee of profit.</p>
          {sources && <p>News: {sources.news} · Calendar: {sources.calendar}</p>}
          {strength && (
            <>
              {([['Supporting', strength.supporting], ['Conflicting', strength.conflicting], ['Limitations', strength.limitations]] as const).map(([label, items]) => (
                <div key={label}>
                  <h4>{label}</h4>
                  {items.length ? <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p>None recorded.</p>}
                </div>
              ))}
            </>
          )}
        </section>
        <div className="report-header">
          <div className="header-row">
            <span className="label">Generated:</span>
            <time>{generatedTime.toLocaleTimeString()}</time>
          </div>
          <div className="header-row">
            <span className="label">Model:</span>
            <span>
              {!fallback && report.model
                ? `${report.model}${report.model_version ? ` / ${report.model_version}` : ''} (${inferenceTimeMs}ms)`
                : 'Fallback analysis'}
            </span>
          </div>
          <div className="header-row">
            <span className="label">Temperature:</span>
            <span>{report.temperature.toFixed(2)}</span>
          </div>
        </div>

        <div className="report-content">
          <div
            dangerouslySetInnerHTML={{
              __html: parseMarkdown(report.report),
            }}
          />
        </div>

        <div className="report-footer">
          <div className="section limitations">
            <h4>📌 Key Limitations</h4>
            <ul>
              <li>This is analysis, not a recommendation</li>
              <li>AI interpretation may miss market context</li>
              <li>Patterns are historical, not predictive</li>
              <li>Always verify with live market conditions</li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}

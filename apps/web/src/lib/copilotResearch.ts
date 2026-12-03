import { api } from './api';
import { loadReportSnapshot } from './snapshotIdentity';
import type { CopilotAnalysisRequest, CopilotAnalysisResponse } from './hooks';

/** A research action makes one analyze request and never substitutes another candle series. */
export async function requestCopilotResearch(request: CopilotAnalysisRequest) {
  const report = await api.post<CopilotAnalysisResponse>('/api/v1/copilot/analyze', request);
  const result = await loadReportSnapshot(report.evidence, report.candle_snapshot);
  return { report, snapshot: result.snapshot, snapshotError: result.error };
}

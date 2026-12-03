import type { AnalysisReport } from '@atc/ai-copilot';
import type { CandleSnapshot, InstrumentSymbol, Timeframe } from '@atc/shared';
import type { Collection, Db } from 'mongodb';

export interface CopilotAnalysisSummary {
  id: string;
  input_hash: string;
  generated_at: string;
  model: string | null;
  summary: string;
  instrument: string;
  timeframe: string;
}

export interface CopilotAnalysisDocument {
  id: string;
  instrument: InstrumentSymbol;
  timeframe: Timeframe;
  lookback: number;
  modelPreference: string;
  report: AnalysisReport;
  createdAt: Date;
  createdAtIso: string;
  snapshot?: CandleSnapshot;
}

export interface CopilotAnalysisStore {
  save(document: CopilotAnalysisDocument): Promise<void>;
  list(query: {
    instrument: InstrumentSymbol;
    timeframe: Timeframe;
    limit: number;
  }): Promise<CopilotAnalysisSummary[]>;
}

export interface CopilotScenarioStore {
  listForEvaluation(query: {
    instrument: InstrumentSymbol;
    timeframe: Timeframe;
    limit: number;
  }): Promise<CopilotAnalysisDocument[]>;
}

function summarise(report: AnalysisReport): string {
  const [firstParagraph] = report.report.split(/\n{2,}/);
  const text = (firstParagraph ?? '')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'Analysis generated';
  return text.length > 180 ? `${text.slice(0, 177)}...` : text;
}

export class MongoCopilotAnalysisStore implements CopilotAnalysisStore, CopilotScenarioStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  private get collection(): Collection<CopilotAnalysisDocument> {
    return this.db.collection<CopilotAnalysisDocument>('copilot_analyses');
  }

  async save(document: CopilotAnalysisDocument): Promise<void> {
    await this.collection.insertOne(document);
  }

  async list(query: {
    instrument: InstrumentSymbol;
    timeframe: Timeframe;
    limit: number;
  }): Promise<CopilotAnalysisSummary[]> {
    const documents = await this.collection
      .find({ instrument: query.instrument, timeframe: query.timeframe })
      .sort({ 'report.generated_at': -1 })
      .limit(query.limit)
      .toArray();

    return documents.map((document) => ({
      id: document.id,
      input_hash: document.report.input_hash,
      generated_at: document.report.generated_at,
      model: document.report.model,
      summary: summarise(document.report),
      instrument: document.instrument,
      timeframe: document.timeframe,
    }));
  }

  async listForEvaluation(query: {
    instrument: InstrumentSymbol;
    timeframe: Timeframe;
    limit: number;
  }): Promise<CopilotAnalysisDocument[]> {
    return this.collection
      .find({ instrument: query.instrument, timeframe: query.timeframe })
      .sort({ 'report.generated_at': -1 })
      .limit(query.limit)
      .toArray();
  }
}

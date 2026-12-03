import {
  ProviderHealthTracker as SharedProviderHealthTracker,
  type ProviderHealth,
  type ProviderRegistration as SharedProviderRegistration,
} from '@atc/shared';
import { safeProviderErrorMessage } from './errors.js';

export interface ProviderRegistration extends SharedProviderRegistration {
  selected?: boolean;
}

export interface MarketProviderHealth extends ProviderHealth {
  selected: boolean;
  hasSuccessfulData: boolean;
}

// Provider responses and transport errors are untrusted and may contain credentials,
// including credentials that cannot be recognized by a redaction regex.
function safeError(error: unknown): Error {
  return new Error(safeProviderErrorMessage(error));
}

/** Market data health is observational, process-local and never performs a probe. */
export class ProviderHealthTracker extends SharedProviderHealthTracker {
  private readonly selected = new Map<string, boolean>();

  override register(registration: ProviderRegistration): void {
    super.register(registration);
    this.selected.set(registration.providerId, registration.selected === true);
  }

  override recordFailure(providerId: string, error: unknown, latencyMs?: number): void {
    super.recordFailure(providerId, safeError(error), latencyMs);
  }

  override recordDegraded(providerId: string, error: unknown, latencyMs?: number): void {
    super.recordDegraded(providerId, safeError(error), latencyMs);
  }

  recordStaleQuote(providerId: string, latencyMs: number): void {
    super.recordDegraded(providerId, new Error('Provider returned stale quote data'), latencyMs);
  }

  private decorate(state: ProviderHealth): MarketProviderHealth {
    return {
      ...state,
      selected: this.selected.get(state.providerId) === true,
      hasSuccessfulData: state.lastSuccessAt !== null,
    };
  }

  override get(providerId: string): MarketProviderHealth | null {
    const state = super.get(providerId);
    return state ? this.decorate(state) : null;
  }

  override list(): MarketProviderHealth[] {
    return super.list().map((state) => this.decorate(state));
  }
}

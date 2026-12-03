export type MarketDataErrorCode =
  | 'PROVIDER_NOT_CONFIGURED'
  | 'PROVIDER_TIMEOUT'
  | 'PROVIDER_HTTP_ERROR'
  | 'PROVIDER_INVALID_RESPONSE'
  | 'PROVIDER_UNAVAILABLE'
  | 'UNSUPPORTED_TIMEFRAME'
  | 'UNSUPPORTED_INSTRUMENT'
  | 'MARKET_DATA_UNAVAILABLE';

export interface MarketDataErrorDetails {
  providerId?: string;
  instrument?: string;
  status?: number;
  retryable?: boolean;
  [key: string]: unknown;
}

export class MarketDataError extends Error {
  readonly code: MarketDataErrorCode;
  readonly details: MarketDataErrorDetails;
  readonly retryable: boolean;

  constructor(
    code: MarketDataErrorCode,
    message: string,
    details: MarketDataErrorDetails = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'MarketDataError';
    this.code = code;
    this.details = details;
    this.retryable = details.retryable === true;
  }
}

export class ProviderNotConfiguredError extends MarketDataError {
  constructor(providerId: string, message = 'Provider is not configured') {
    super('PROVIDER_NOT_CONFIGURED', message, { providerId, retryable: false });
    this.name = 'ProviderNotConfiguredError';
  }
}

export class ProviderRequestError extends MarketDataError {
  constructor(
    providerId: string,
    code: 'PROVIDER_TIMEOUT' | 'PROVIDER_HTTP_ERROR' | 'PROVIDER_UNAVAILABLE',
    message: string,
    details: Omit<MarketDataErrorDetails, 'providerId'> = {},
    options?: ErrorOptions,
  ) {
    super(code, message, { providerId, ...details }, options);
    this.name = 'ProviderRequestError';
  }
}

export class ProviderResponseError extends MarketDataError {
  constructor(
    providerId: string,
    message: string,
    details: Omit<MarketDataErrorDetails, 'providerId'> = {},
    options?: ErrorOptions,
  ) {
    super(
      'PROVIDER_INVALID_RESPONSE',
      message,
      { providerId, retryable: false, ...details },
      options,
    );
    this.name = 'ProviderResponseError';
  }
}

export class MarketDataUnavailableError extends MarketDataError {
  constructor(message: string, details: MarketDataErrorDetails = {}) {
    super('MARKET_DATA_UNAVAILABLE', message, { ...details, retryable: false });
    this.name = 'MarketDataUnavailableError';
  }
}

/** Do not expose provider-supplied messages, bodies, URLs or arbitrary details. */
export function safeProviderErrorCode(error: unknown): MarketDataErrorCode {
  if (error instanceof MarketDataError) {
    switch (error.code) {
      case 'PROVIDER_NOT_CONFIGURED':
      case 'PROVIDER_TIMEOUT':
      case 'PROVIDER_HTTP_ERROR':
      case 'PROVIDER_INVALID_RESPONSE':
      case 'PROVIDER_UNAVAILABLE':
      case 'UNSUPPORTED_TIMEFRAME':
      case 'UNSUPPORTED_INSTRUMENT':
      case 'MARKET_DATA_UNAVAILABLE':
        return error.code;
    }
  }
  return 'PROVIDER_UNAVAILABLE';
}

export function safeProviderHttpStatus(error: unknown): number | undefined {
  if (!(error instanceof MarketDataError)) return undefined;
  const status = error.details.status;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
    ? status
    : undefined;
}

export function safeProviderErrorMessage(error: unknown): string {
  switch (safeProviderErrorCode(error)) {
    case 'PROVIDER_HTTP_ERROR': {
      const status = safeProviderHttpStatus(error);
      return status === undefined ? 'Provider returned an HTTP error' : `Provider returned HTTP ${status}`;
    }
    case 'PROVIDER_TIMEOUT':
      return 'Provider request timed out';
    case 'PROVIDER_INVALID_RESPONSE':
      return 'Provider returned invalid data';
    case 'UNSUPPORTED_INSTRUMENT':
      return 'Provider does not support the instrument';
    case 'UNSUPPORTED_TIMEFRAME':
      return 'Provider does not support the timeframe';
    case 'PROVIDER_NOT_CONFIGURED':
      return 'Provider is not configured';
    default:
      return 'Provider request failed';
  }
}

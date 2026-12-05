export interface ReproducibilityRecord {
  verified: boolean;
  reason?: string;
}

export function reproducibilityDisclosure(record?: ReproducibilityRecord): {
  status: 'verified' | 'unverified' | 'unknown';
  detail: string;
} {
  if (!record) {
    return {
      status: 'unknown',
      detail:
        'The API did not provide a reproducibility status for this run. Do not assume its result can be reproduced.',
    };
  }
  if (record.verified) {
    return {
      status: 'verified',
      detail: 'The API marks reproducibility as verified for this run.',
    };
  }
  return {
    status: 'unverified',
    detail:
      record.reason ??
      'A verifiable strategy implementation and dependency digest is unavailable; reproducibility is not verified.',
  };
}

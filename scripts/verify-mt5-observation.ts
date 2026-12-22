import { readFileSync } from 'node:fs';
import { mt5ObservationSchema, mt5SpreadPoints } from '../packages/shared/src/mt5';

const path = process.argv[2];
if (!path) {
  console.error('Usage: node --import tsx scripts/verify-mt5-observation.ts <snapshot.json>');
  process.exitCode = 2;
} else {
  try {
    const source = readFileSync(path, 'utf8');
    const parsed = mt5ObservationSchema.safeParse(JSON.parse(source));
    if (!parsed.success) {
      // Do not print values from an untrusted export.
      console.error(
        'Invalid observation',
        parsed.error.issues.map((i) => [i.path, i.code]),
      );
      process.exitCode = 1;
    } else {
      const data = parsed.data;
      process.stdout.write(
        JSON.stringify({
          schemaValid: true,
          symbol: data.symbol,
          observedAtUtc: data.observedAtUtc,
          terminalConnected: data.terminalConnected,
          spreadPoints: mt5SpreadPoints(data),
          brokerTimeRaw: data.tick?.brokerTimeRaw ?? null,
          utcOffsetMinutes: data.tick?.utcOffsetMinutes ?? null,
        }) + '\n',
      );
    }
  } catch {
    console.error('Cannot read or parse observation JSON');
    process.exitCode = 1;
  }
}

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { executionControlSchema, shadowGateIds, shadowStrategy } from '@atc/shared';
import { ExecutionPanel } from './ExecutionControl';

const data = executionControlSchema.parse({
  mode: 'shadow-review',
  strategy: shadowStrategy,
  executionAllowed: false,
  remoteActivation: false,
  researchQualified: false,
  localExecutorVerified: false,
  observerFresh: true,
  canApprove: true,
  approvalState: 'none',
  revision: 0,
  checkedAtUtc: '2026-12-28T12:00:00.000Z',
  lastDecision: null,
  history: [],
  openGates: shadowGateIds,
});
const html = (opts: Partial<Parameters<typeof ExecutionPanel>[0]> = {}) =>
  renderToStaticMarkup(
    <ExecutionPanel
      data={data}
      unavailable={false}
      busy={false}
      confirmed={false}
      deviceFresh={true}
      onConfirm={() => {}}
      onApprove={() => {}}
      onRevoke={() => {}}
      onRefresh={() => {}}
      {...opts}
    />,
  );
describe('execution controls', () => {
  it('renders a permanent execution lock, every gate and an explicit review opt-in', () => {
    const output = html();
    expect(output).toContain('Execution disabled');
    expect(output).toContain('I approve shadow review only');
    expect(output).toContain('Unverified');
    expect(output.match(/>Open<\/span>/g)).toHaveLength(6);
    expect(output).toMatch(/disabled=""[^>]*>Approve review/);
    expect(html({ confirmed: true })).not.toMatch(/disabled=""[^>]*>Approve review/);
  });
  it('blocks stale devices and hides cached approvals on errors', () => {
    expect(html({ confirmed: true, deviceFresh: false })).toMatch(
      /disabled=""[^>]*>Approve review/,
    );
    expect(html({ unavailable: true })).not.toContain('Approve review');
    expect(html({ unavailable: true })).toContain('Changes are blocked');
  });
  it('rejects any forged execution or missing safety gate from the API', () => {
    expect(executionControlSchema.safeParse({ ...data, executionAllowed: true }).success).toBe(
      false,
    );
    expect(executionControlSchema.safeParse({ ...data, remoteActivation: true }).success).toBe(
      false,
    );
    expect(executionControlSchema.safeParse({ ...data, researchQualified: true }).success).toBe(
      false,
    );
    expect(executionControlSchema.safeParse({ ...data, openGates: [] }).success).toBe(false);
  });
});

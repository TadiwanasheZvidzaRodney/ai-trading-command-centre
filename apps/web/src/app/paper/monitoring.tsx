export function PaperMonitoringStatus({ enabled }: { enabled: boolean | undefined }) {
  return (
    <div className="banner warning" role="status">
      <div>
        <strong>
          {enabled === undefined
            ? 'Scheduler status unavailable.'
            : enabled
              ? 'Scheduler configured.'
              : 'Scheduler disabled.'}
        </strong>{' '}
        {enabled === undefined
          ? 'Do not assume positions are being monitored.'
          : enabled
            ? 'Configuration does not confirm a recent evaluation. Monitoring stops when the API is stopped; fills during downtime are not guaranteed.'
            : 'Stops and targets are not evaluated automatically. You can evaluate them manually while the API is available.'}
      </div>
    </div>
  );
}

export function PaperKillSwitchStatus({ enabled }: { enabled: boolean | undefined }) {
  return <span className="badge">Kill switch: {enabled === undefined ? 'unavailable' : enabled ? 'ON' : 'off'}</span>;
}

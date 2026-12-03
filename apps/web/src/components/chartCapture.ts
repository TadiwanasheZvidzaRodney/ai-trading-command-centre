/** Capture remains in memory in this browser; no image is sent to the API. */
export function captureChartLocally(chart: { takeScreenshot: () => { toDataURL: (type: string) => string } }): string {
  return chart.takeScreenshot().toDataURL('image/png');
}

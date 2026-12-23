# Broker charts and technical analysis

Open Markets or Technical Analysis. Choose **MT5 demo**, select a paired demo terminal, then select M1, M5, M15 or H1 and a maximum of 100, 200 or 500 closed bars. Reference remains the default on page entry. Changing source unmounts the previous chart and its data hooks.

Follow [history setup](mt5-history.md) first. Compare the exact symbol, price basis and last open in UTC with the same demo terminal. The chart can be historical even when the terminal is connected. Tick counts are not exchange volume. Unsafe integer tick volumes are omitted from the numeric plot. Gaps are reported without interpolation. Indicators require 50 bars and use the available closed rows across gaps.

The session-only GET /api/v1/mt5/devices/{id}/research?timeframe=M5&limit=200 reads the newest rows in chronological order. It returns a no-store response with an opaque dataset identity scoped to MT5, owner, device, broker symbol, timeframe, basis, lookback and revisions. The browser holds only the mounted selection. Device polling refreshes the window on checkpoint changes. A failed device poll, disconnect or 30-second heartbeat delay removes the chart. Reconnect or explicitly select Reference to recover.

## Staging checks

- Switch between reference gold and two devices with different broker suffixes. Verify independent prices, candle counts and last timestamps. Change timeframe during loading and check that late responses never replace the selected window.
- Disconnect MT5, then stop the Observer. Confirm the chart clears on reported disconnection or heartbeat expiry. Check the disabled, signed-out and revoked states.
- Compare indicator timestamps to the broker chart after a corrected bar. Check the dataset identifier changes. Paper orders, backtest providers and Copilot retain their existing data paths.

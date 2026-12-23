"""Record 20 unique connected demo ticks and compare against an MT5 tick export."""
import argparse
import csv
import datetime
import json
import time
from decimal import Decimal
from pathlib import Path


def capture(snapshot, output, timeout):
    end = time.monotonic() + timeout
    seen = set()
    symbol = None
    with output.open("x", encoding="utf-8") as out:
        while len(seen) < 20 and time.monotonic() < end:
            time.sleep(1)
            try:
                data = json.loads(snapshot.read_text(encoding="utf-8-sig"))
            except (FileNotFoundError, json.JSONDecodeError):
                continue
            if data["accountMode"] != "demo":
                raise ValueError("Demo accounts only")
            if not data["terminalConnected"] or not data.get("tick"):
                continue
            observed = datetime.datetime.fromisoformat(data["observedAtUtc"].replace("Z", "+00:00"))
            if abs(time.time() - observed.timestamp()) > 15:
                continue
            symbol = symbol or data["symbol"]
            if data["symbol"] != symbol:
                raise ValueError("Symbol changed")
            tick = data["tick"]
            stamp = tick["brokerTimeRaw"]
            if stamp in seen:
                continue
            seen.add(stamp)
            print(json.dumps(dict(symbol=symbol, stamp=stamp, bid=tick["bid"],
                                  ask=tick["ask"], digits=data["digits"])), file=out, flush=True)
    if len(seen) < 20:
        raise SystemExit("Insufficient unique live ticks. Keep the partial capture for diagnosis.")


def compare(samples, export):
    ticks = {}
    for line in samples.read_text().splitlines():
        row = json.loads(line)
        ticks[row["stamp"]] = row
    if len(ticks) != 20 or len({t["symbol"] for t in ticks.values()}) != 1:
        raise ValueError("Expected 20 unique ticks for one symbol")
    matches = set()
    with export.open(encoding="utf-8-sig") as source:
        for row in csv.DictReader(source, delimiter="\t"):
            stamp = row["<DATE>"].replace(".", "-") + "T" + row["<TIME>"]
            if stamp not in ticks or not row["<BID>"] or not row["<ASK>"]:
                continue
            tick = ticks[stamp]
            tolerance = Decimal(5).scaleb(-tick["digits"] - 1)
            if all(abs(Decimal(row["<" + key.upper() + ">"]) - Decimal(tick[key])) <= tolerance
                   for key in ("bid", "ask")):
                matches.add(stamp)
    print(f"{len(matches)}/20 matching broker timestamps and quotes")
    return len(matches) == 20


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("samples", type=Path)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--snapshot", type=Path)
    mode.add_argument("--ticks", type=Path)
    parser.add_argument("--timeout", type=int, default=600)
    args = parser.parse_args()
    if args.snapshot:
        capture(args.snapshot, args.samples, args.timeout)
    elif not compare(args.samples, args.ticks):
        raise SystemExit(1)

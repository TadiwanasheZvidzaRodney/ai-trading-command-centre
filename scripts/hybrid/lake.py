"""Immutable verified ATC tick lake. No networking or trading."""
import csv
import hashlib
import json
import os
import re
import shutil
import tempfile
from pathlib import Path

HEX = re.compile(r"^[0-9a-f]{64}$")
NAMES = ("bars", "events", "ticks", "run")
SCHEMA = "ATC-LOCAL-LAKE/1"


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def canonical(obj):
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def load(path):
    require(Path(path).stat().st_size <= 64 * 1024 * 1024, "JSON too large")
    return json.loads(Path(path).read_text())


def write(path, obj):
    with Path(path).open("xb") as f:
        f.write(canonical(obj) + b"\n")
        f.flush()
        os.fsync(f.fileno())


def sql_path(path):
    return "'" + str(path).replace("'", "''") + "'"


def connect():
    import duckdb
    db = duckdb.connect(config={"threads": 1, "memory_limit": "512MB", "preserve_insertion_order": True})
    db.execute("SET TimeZone='UTC'")
    return db


def report_chunks(report):
    require(report.get("schema") == "ATC-ARCHIVE/1", "verified archive report required")
    schedule = report["schedule"]
    start, end, step = (schedule[k] for k in ("fromBroker", "untilBroker", "chunkDays"))
    offset = schedule["offsetMinutes"]
    symbol = schedule["symbol"]
    require(type(start) is int and type(end) is int and type(step) is int
            and start > 0 and start % 86400 == 0 and end % 86400 == 0
            and 0 < end-start <= 180*86400 and 5 <= step <= 20
            and type(offset) is int and abs(offset) <= 840
            and re.fullmatch(r"[A-Za-z0-9_.-]{1,32}", symbol), "invalid schedule")
    chunks = report["chunks"]
    expected = list(range(start, end, step*86400))
    require(len(chunks) == len(expected), "incomplete schedule")
    for c, a in zip(chunks, expected):
        b = min(a+step*86400, end)
        require(c["fromBroker"] == a and c["untilBroker"] == b
                and type(c["ticks"]) is int and 0 < c["ticks"] <= 10_000_000
                and (a-offset*60)*1000 <= c["firstTickMs"] <= c["lastTickMs"] < (b-offset*60)*1000
                and set(c["sourceHashes"]) == set(NAMES)
                and all(HEX.fullmatch(v) for v in c["sourceHashes"].values()), "invalid chunk")
    return schedule, chunks


def source_files(source, c):
    folder = source / ("chunk-" + str(c["fromBroker"]))
    files = {n: folder / f"ATC-Research-{n}.csv" for n in NAMES}
    for n, p in files.items():
        require(p.is_file() and not p.is_symlink() and digest(p) == c["sourceHashes"][n],
                f"source fingerprint mismatch: {folder.name}/{n}")
    return files


def partition_files(root):
    return sorted(root.glob("chunk-*/utc_day=*/*.parquet"))


def inspect_dataset(root, deep=True):
    m = load(root / "manifest.json")
    require(m["schema"] == SCHEMA and m["datasetId"] == root.name and HEX.fullmatch(root.name),
            "dataset identity")
    actual = {str(p.relative_to(root)): p for p in partition_files(root)}
    require(set(actual) == set(m["files"]), "missing or unexpected partitions")
    require(all(not p.is_symlink() for p in actual.values()), "symlink partition")
    if deep:
        for name, p in actual.items():
            require(digest(p) == m["files"][name]["sha256"], "partition fingerprint mismatch")
        with connect() as db:
            total = 0
            for chunk in m["chunks"]:
                pattern = root / ("chunk-"+str(chunk["fromBroker"])) / "utc_day=*" / "*.parquet"
                stats = db.execute("SELECT count(*), min(time_msc), max(time_msc), "
                                   "count(distinct ordinal), min(ordinal), max(ordinal) "
                                   f"FROM read_parquet({sql_path(pattern)})").fetchone()
                require(stats == (chunk["ticks"], chunk["firstTickMs"], chunk["lastTickMs"],
                                  chunk["ticks"], 1, chunk["ticks"]), "partition count/range/order identity")
                total += stats[0]
            require(total == m["ticks"], "dataset count mismatch")
    return m


def ingest(source, report_file, lake):
    source, report_file, lake = map(Path, (source, report_file, lake))
    report = load(report_file)
    schedule, chunks = report_chunks(report)
    report_hash = digest(report_file)
    dataset_id = hashlib.sha256(canonical({"schedule": schedule, "chunks": [
        {k: c[k] for k in ("fromBroker", "untilBroker", "ticks", "firstTickMs", "lastTickMs", "sourceHashes")}
        for c in chunks]})).hexdigest()
    lake.mkdir(parents=True, exist_ok=True)
    target = lake / dataset_id
    if target.exists():
        for c in chunks:
            source_files(source, c)
        return inspect_dataset(target)
    stage = Path(tempfile.mkdtemp(prefix=".staging-", dir=lake))
    try:
        entries = []
        with connect() as db:
            db.execute(f"SET temp_directory={sql_path(stage / 'spill')}")
            for c in chunks:
                files = source_files(source, c)
                with files["ticks"].open(encoding="utf-8-sig", newline="") as f:
                    require(next(csv.reader(f)) == ["time_msc", "bid", "ask"], "tick header")
                with files["run"].open(encoding="utf-8-sig", newline="") as f:
                    rows = list(csv.DictReader(f))
                require(len(rows)==1 and rows[0]["version"]=="ATC-RESEARCH/1.1"
                        and rows[0]["symbol"]==schedule["symbol"]
                        and int(rows[0]["offset_minutes"])==schedule["offsetMinutes"]
                        and int(rows[0]["offset_from"])==c["fromBroker"]
                        and int(rows[0]["offset_until"])==c["untilBroker"]
                        and int(rows[0]["ticks"])==c["ticks"]
                        and rows[0]["failed"]=="0" and rows[0]["reason"]=="1"
                        and rows[0]["export_ticks"]=="1", "run metadata mismatch")
                db.execute("DROP TABLE IF EXISTS ticks")
                db.execute("CREATE TABLE ticks AS SELECT row_number() OVER () AS ordinal, "
                           "CAST(time_msc AS BIGINT) AS time_msc, "
                           "CASE WHEN regexp_full_match(bid, '[0-9]{1,26}([.][0-9]{1,12})?') "
                           "THEN CAST(bid AS DECIMAL(38,12)) ELSE error('unsupported bid precision') END AS bid, "
                           "CASE WHEN regexp_full_match(ask, '[0-9]{1,26}([.][0-9]{1,12})?') "
                           "THEN CAST(ask AS DECIMAL(38,12)) ELSE error('unsupported ask precision') END AS ask, "
                           "CAST(make_timestamp_ms(CAST(time_msc AS BIGINT)) AS DATE) AS utc_day "
                           f"FROM read_csv({sql_path(files['ticks'])}, header=true, delim=',', "
                           "columns={'time_msc':'VARCHAR','bid':'VARCHAR','ask':'VARCHAR'}, "
                           "auto_detect=false, strict_mode=true, null_padding=false)")
                stats = db.execute("SELECT count(*), min(time_msc), max(time_msc), "
                                   "count(*) FILTER (WHERE time_msc IS NULL OR bid IS NULL OR ask IS NULL "
                                   "OR bid<=0 OR ask<bid OR time_msc<prev) FROM "
                                   "(SELECT *, lag(time_msc) OVER (ORDER BY ordinal) prev FROM ticks)").fetchone()
                require(stats == (c["ticks"], c["firstTickMs"], c["lastTickMs"], 0), "tick validation failed")
                dest = stage / ("chunk-"+str(c["fromBroker"]))
                db.execute(f"COPY (SELECT * FROM ticks ORDER BY ordinal) TO {sql_path(dest)} "
                           "(FORMAT PARQUET, COMPRESSION ZSTD, PARTITION_BY (utc_day))")
                # Check round-trip values and order, not just row counts.
                changed = db.execute(f"SELECT count(*) FROM ((SELECT * EXCLUDE(utc_day) FROM ticks "
                    f"EXCEPT ALL SELECT ordinal,time_msc,bid,ask FROM read_parquet({sql_path(dest/'utc_day=*'/'*.parquet')})) "
                    "UNION ALL "
                    f"(SELECT ordinal,time_msc,bid,ask FROM read_parquet({sql_path(dest/'utc_day=*'/'*.parquet')}) "
                    "EXCEPT ALL SELECT * EXCLUDE(utc_day) FROM ticks))").fetchone()[0]
                require(changed == 0, "Parquet round trip mismatch")
                source_files(source, c)
                entries.append({k: c[k] for k in ("fromBroker", "untilBroker", "ticks", "firstTickMs", "lastTickMs", "sourceHashes")})
        if (stage / "spill").exists():
            shutil.rmtree(stage / "spill")
        files = {str(p.relative_to(stage)): {"sha256": digest(p), "bytes": p.stat().st_size}
                 for p in partition_files(stage)}
        require(files, "no partitions")
        manifest = {"schema": SCHEMA, "datasetId": dataset_id, "reportSha256": report_hash,
                    "symbol": schedule["symbol"], "schedule": schedule, "chunks": entries,
                    "ticks": sum(c["ticks"] for c in entries), "files": files,
                    "firstTickMs": entries[0]["firstTickMs"], "lastTickMs": entries[-1]["lastTickMs"],
                    "clock": "provisional-exported-UTC", "qualification": "unverified"}
        write(stage / "manifest.json", manifest)
        # fsync files and directories before publishing the immutable dataset.
        for p in stage.rglob("*"):
            if p.is_file():
                with p.open("rb") as f:
                    os.fsync(f.fileno())
        for p in sorted((p for p in stage.rglob("*") if p.is_dir()), key=lambda x: -len(x.parts)) + [stage]:
            fd = os.open(p, os.O_RDONLY | os.O_DIRECTORY)
            try:
                os.fsync(fd)
            finally:
                os.close(fd)
        stage.rename(target)
        fd = os.open(lake, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
        return inspect_dataset(target)
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def query(root, start, end, limit):
    require(type(start) is int and type(end) is int and 0 < start < end
            and end-start <= 31*86400000 and 1 <= limit <= 1000, "bounded query")
    inspect_dataset(root, deep=True)
    with connect() as db:
        rows = db.execute("SELECT time_msc, bid::VARCHAR, ask::VARCHAR FROM "
                          f"read_parquet({sql_path(root/'chunk-*'/'utc_day=*'/'*.parquet')}, hive_partitioning=true) "
                          "WHERE time_msc>=? AND time_msc<? ORDER BY time_msc, filename, ordinal LIMIT ?",
                          [start, end, limit]).fetchall()
    return rows

"""Single-worker durable research queue, explicit summary outbox and backups."""
import argparse
import fcntl
import hashlib
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid
from contextlib import contextmanager
from pathlib import Path

from lake import canonical, digest, ingest, inspect_dataset, load, query, require, write, HEX

ROOT = Path(__file__).resolve().parents[2]
DEFAULT = Path(os.environ.get("XDG_DATA_HOME", Path.home()/".local/share"))/"atc-local"/"hybrid"
MAX_ATTEMPTS = 3


class State:
    def __init__(self, root):
        self.root = Path(root).resolve()
        self.root.mkdir(parents=True, exist_ok=True, mode=0o700)
        require(self.root.stat().st_mode & 0o077 == 0, "state directory must be private")
        self.lake = self.root/"lake"
        self.results = self.root/"results"
        self.outbox = self.root/"outbox"
        for p in (self.lake, self.results, self.outbox):
            p.mkdir(exist_ok=True, mode=0o700)
        self.db = sqlite3.connect(self.root/"queue.sqlite", timeout=10)
        self.db.row_factory = sqlite3.Row
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=FULL")
        self.db.executescript("""
        CREATE TABLE IF NOT EXISTS jobs(
            id TEXT PRIMARY KEY, kind TEXT NOT NULL, payload TEXT NOT NULL,
            state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
            created INTEGER NOT NULL, updated INTEGER NOT NULL, result TEXT, error TEXT);
        CREATE TABLE IF NOT EXISTS outbox(
            id TEXT PRIMARY KEY, payload TEXT NOT NULL, created INTEGER NOT NULL,
            acknowledged INTEGER);
        """)

    @contextmanager
    def lock(self):
        with (self.root/"worker.lock").open("a") as f:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            yield

    def enqueue(self, kind, payload):
        require(kind in ("ingest", "replay"), "unknown job")
        job = hashlib.sha256(canonical({"kind": kind, "payload": payload})).hexdigest()
        now = int(time.time())
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO jobs(id,kind,payload,state,created,updated) "
                            "VALUES(?,?,?,'queued',?,?)", (job, kind, canonical(payload).decode(), now, now))
        return job

    def recover(self):
        with self.db:
            self.db.execute("UPDATE jobs SET state=CASE WHEN attempts>=? THEN 'failed' ELSE 'queued' END,"
                            "error='interrupted worker',updated=? WHERE state='running'",
                            (MAX_ATTEMPTS, int(time.time())))

    def once(self):
        with self.lock():
            self.recover()
            return self.run_one()

    def run_one(self):
        row = self.db.execute("SELECT * FROM jobs WHERE state='queued' ORDER BY created,id LIMIT 1").fetchone()
        if row is None:
            return False
        job = row["id"]
        with self.db:
            self.db.execute("UPDATE jobs SET state='running',attempts=attempts+1,updated=? WHERE id=?",
                            (int(time.time()), job))
        try:
            p = json.loads(row["payload"])
            for key in ("report", "schedule", "config"):
                if key in p:
                    require(digest(p[key]) == p[key+"Sha256"], "input changed since enqueue")
            require(shutil.disk_usage(self.root).free >= 1024**3, "less than 1 GiB free")
            if row["kind"] == "ingest":
                m = ingest(p["source"], p["report"], self.lake)
                result = {"datasetId": m["datasetId"], "ticks": m["ticks"]}
            elif row["kind"] == "replay":
                # Existing canonical simulation consumes raw evidence, not a resampled lake.
                # Deep-check the exact archive before and after replay.
                from lake import report_chunks, source_files
                _, chunks = report_chunks(load(p["report"]))
                for c in chunks:
                    source_files(Path(p["source"]), c)
                target = self.results/(job+".json")
                tmp = self.results/("."+job+"."+uuid.uuid4().hex+".json")
                try:
                    if not target.exists():
                        subprocess.run(["node", str(ROOT/"scripts/atc001-archive.mjs"), p["source"],
                                        p["schedule"], p["config"], str(tmp)], cwd=ROOT,
                                       timeout=7200, check=True, stdout=subprocess.DEVNULL)
                        for c in chunks:
                            source_files(Path(p["source"]), c)
                        replay = load(tmp)
                        require(replay["schema"]=="ATC-ARCHIVE/1" and replay["schedule"]==load(p["schedule"])
                                and replay["config"]==load(p["config"])
                                and [c["sourceHashes"] for c in replay["chunks"]]==[c["sourceHashes"] for c in chunks],
                                "replay provenance mismatch")
                        with tmp.open("rb") as f:
                            os.fsync(f.fileno())
                        tmp.rename(target)
                    replay = load(target)
                    require(replay["schedule"] == load(p["schedule"]) and replay["config"] == load(p["config"])
                            and [c["sourceHashes"] for c in replay["chunks"]]==[c["sourceHashes"] for c in chunks],
                            "stored replay provenance mismatch")
                    result = {"reportSha256": digest(target), "qualification": "unverified"}
                finally:
                    tmp.unlink(missing_ok=True)
            else:
                raise ValueError("unknown job kind")
            with self.db:
                self.db.execute("UPDATE jobs SET state='complete',result=?,error=NULL,updated=? WHERE id=?",
                                (canonical(result).decode(), int(time.time()), job))
        except Exception as e:
            # Deliberately don't persist potentially private paths or subprocess arguments in health.
            with self.db:
                self.db.execute("UPDATE jobs SET state='failed',error=?,updated=? WHERE id=?",
                                (type(e).__name__, int(time.time()), job))
            print(f"Job {job[:12]} failed: {type(e).__name__}", file=sys.stderr)
        return True

    def retry(self, job):
        with self.db:
            require(self.db.execute("UPDATE jobs SET state='queued',updated=? "
                                    "WHERE id=? AND state='failed' AND attempts<?",
                                    (int(time.time()), job, MAX_ATTEMPTS)).rowcount == 1, "job not retryable")

    def summary(self, dataset):
        require(HEX.fullmatch(dataset), "invalid dataset ID")
        m = inspect_dataset(self.lake/dataset)
        body = {"schema": "ATC-RESEARCH-SUMMARY/1", "datasetId": dataset,
                "symbol": m["symbol"], "ticks": m["ticks"], "chunks": len(m["chunks"]),
                "firstTickMs": m["firstTickMs"], "lastTickMs": m["lastTickMs"],
                "reportSha256": m["reportSha256"], "qualification": "unverified"}
        with self.db:
            self.db.execute("INSERT OR IGNORE INTO outbox(id,payload,created) VALUES(?,?,?)",
                            (dataset, canonical(body).decode(), int(time.time())))
        # Export the exact durable queued payload. Never replace a previous envelope.
        body = json.loads(self.db.execute("SELECT payload FROM outbox WHERE id=?", (dataset,)).fetchone()[0])
        target = self.outbox/(dataset+".json")
        if target.exists():
            require(load(target) == body, "outbox file conflict")
        else:
            write(target, body)
        return str(target)

    def acknowledge(self, path):
        receipt = load(path)
        require(set(receipt)=={"schema", "summary"} and receipt["schema"]=="ATC-RESEARCH-RECEIPT/1",
                "invalid receipt")
        body = receipt["summary"]
        with self.db:
            row = self.db.execute("SELECT payload FROM outbox WHERE id=?", (body["datasetId"],)).fetchone()
            require(row is not None and json.loads(row[0]) == body, "receipt does not match queued payload")
            self.db.execute("UPDATE outbox SET acknowledged=COALESCE(acknowledged,?) WHERE id=?",
                            (int(time.time()), body["datasetId"]))

    def jobs(self):
        return [{"id": r["id"], "kind": r["kind"], "state": r["state"],
                 "attempts": r["attempts"], "updated": r["updated"],
                 "result": json.loads(r["result"]) if r["result"] else None, "error": r["error"]}
                for r in self.db.execute("SELECT * FROM jobs ORDER BY created DESC,id LIMIT 100")]

    def health(self):
        jobs = dict(self.db.execute("SELECT state,count(*) FROM jobs GROUP BY state"))
        pending = self.db.execute("SELECT count(*) FROM outbox WHERE acknowledged IS NULL").fetchone()[0]
        datasets = sorted(p for p in self.lake.iterdir() if p.is_dir() and HEX.fullmatch(p.name))
        disk = shutil.disk_usage(self.root)
        return {"jobs": jobs, "pendingSummaries": pending, "datasets": len(datasets),
                "stagingDirectories": len(list(self.lake.glob(".staging-*"))),
                "freeBytes": disk.free, "lowDisk": disk.free < max(1024**3, disk.total//20),
                "execution": "disabled", "cloudConnection": "manual-authenticated-transfer"}


def backup(state, destination):
    destination = Path(destination).resolve()
    require(destination != state.root and state.root not in destination.parents, "backup outside state required")
    destination.mkdir(parents=True, exist_ok=True, mode=0o700)
    require(destination.stat().st_mode & 0o077 == 0, "private backup directory required")
    with state.lock():
        for dataset in state.lake.iterdir():
            if HEX.fullmatch(dataset.name):
                inspect_dataset(dataset)
        stage = destination/(".partial-"+uuid.uuid4().hex)
        stage.mkdir(mode=0o700)
        try:
            for name in ("lake", "results", "outbox"):
                shutil.copytree(state.root/name, stage/name,
                                ignore=shutil.ignore_patterns(".staging-*", ".*.json"))
            with sqlite3.connect(stage/"queue.sqlite") as db:
                state.db.backup(db)
            entries = {str(p.relative_to(stage)): digest(p) for p in stage.rglob("*") if p.is_file()}
            write(stage/"backup.json", {"schema":"ATC-HYBRID-BACKUP/1","created":int(time.time()),"files":entries})
            verify_backup(stage)
            final = destination/("hybrid-"+str(int(time.time()))+"-"+uuid.uuid4().hex[:8])
            stage.rename(final)
            return str(final)
        finally:
            if stage.exists():
                shutil.rmtree(stage)


def verify_backup(path):
    path = Path(path)
    m = load(path/"backup.json")
    require(m["schema"]=="ATC-HYBRID-BACKUP/1", "backup schema")
    actual = {str(p.relative_to(path)): p for p in path.rglob("*")
              if p.is_file() and p != path/"backup.json"}
    require(set(actual)==set(m["files"]), "backup file set mismatch")
    for rel, p in actual.items():
        require(not p.is_symlink() and digest(p)==m["files"][rel], "backup hash mismatch")
    with sqlite3.connect(f"{(path/'queue.sqlite').resolve().as_uri()}?mode=ro&immutable=1", uri=True) as db:
        require(db.execute("PRAGMA integrity_check").fetchone()[0]=="ok", "queue integrity")
    for dataset in (path/"lake").iterdir():
        if HEX.fullmatch(dataset.name):
            inspect_dataset(dataset)
    return m


def restore(path, destination):
    path, destination = Path(path).resolve(), Path(destination).resolve()
    require(not destination.exists(), "restore destination must not exist")
    verify_backup(path)
    destination.mkdir(mode=0o700, parents=True)
    for name in ("lake", "results", "outbox"):
        shutil.copytree(path/name, destination/name)
    shutil.copy2(path/"queue.sqlite", destination/"queue.sqlite")
    return str(destination)


def retention(path, keep):
    require(keep >= 2, "retain at least two backups")
    backups = sorted((p for p in Path(path).glob("hybrid-*") if p.is_dir() and not p.is_symlink()),
                     reverse=True)
    verified = []
    for p in backups:
        verify_backup(p)
        verified.append(str(p))
    return {"keep":verified[:keep], "reviewForManualDeletion":verified[keep:], "deleted":0}


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--state", type=Path, default=DEFAULT)
    cmds = parser.add_subparsers(dest="cmd", required=True)
    for kind in ("ingest", "replay"):
        p = cmds.add_parser(kind)
        p.add_argument("source", type=Path)
        p.add_argument("report", type=Path)
        if kind=="replay":
            p.add_argument("schedule", type=Path)
            p.add_argument("config", type=Path)
    for cmd in ("once","serve","health","jobs"):
        cmds.add_parser(cmd)
    for cmd, arg in (("retry","job"),("summary","dataset"),("ack","receipt"),
                     ("backup","destination"),("verify-backup","backup")):
        cmds.add_parser(cmd).add_argument(arg)
    p = cmds.add_parser("restore")
    p.add_argument("backup")
    p.add_argument("destination")
    p = cmds.add_parser("retention")
    p.add_argument("destination")
    p.add_argument("--keep",type=int,default=7)
    p = cmds.add_parser("query")
    p.add_argument("dataset")
    p.add_argument("start",type=int)
    p.add_argument("end",type=int)
    p.add_argument("--limit",type=int,default=100)
    a = parser.parse_args()
    s = State(a.state)
    if a.cmd in ("ingest","replay"):
        payload = {"source": str(a.source.resolve())}
        for key in ("report","schedule","config"):
            if hasattr(a,key):
                p = getattr(a,key).resolve(strict=True)
                payload[key] = str(p)
                payload[key+"Sha256"] = digest(p)
        result = s.enqueue(a.cmd,payload)
    elif a.cmd=="serve":
        while True:
            try:
                if not s.once():
                    time.sleep(10)
            except BlockingIOError:
                time.sleep(10)
    elif a.cmd=="once": result=s.once()
    elif a.cmd=="health": result=s.health()
    elif a.cmd=="jobs": result=s.jobs()
    elif a.cmd=="retry": result=s.retry(a.job)
    elif a.cmd=="summary":
        with s.lock(): result=s.summary(a.dataset)
    elif a.cmd=="ack":
        with s.lock(): result=s.acknowledge(a.receipt)
    elif a.cmd=="backup": result=backup(s,a.destination)
    elif a.cmd=="verify-backup": result=verify_backup(a.backup)
    elif a.cmd=="restore": result=restore(a.backup,a.destination)
    elif a.cmd=="retention": result=retention(a.destination,a.keep)
    elif a.cmd=="query":
        require(HEX.fullmatch(a.dataset),"invalid dataset ID")
        result=query(s.lake/a.dataset,a.start,a.end,a.limit)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()

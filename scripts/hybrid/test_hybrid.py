import tempfile
import unittest
from pathlib import Path
from lake import digest, ingest, inspect_dataset, load, query, write
from worker import State, backup, verify_backup, restore, retention


class HybridTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.source = self.root/"src"
        self.source.mkdir()
        self.start = 1767225600
        c = self.source/f"chunk-{self.start}"
        c.mkdir()
        self.chunk = c
        self.t0 = self.start*1000
        self.t1 = self.t0+86400000
        (c/"ATC-Research-ticks.csv").write_text(
            f"time_msc,bid,ask\n{self.t0},3000.01,3000.15\n{self.t0},3000.02,3000.16\n{self.t1},3001.00,3001.15\n")
        (c/"ATC-Research-run.csv").write_text(
            "version,symbol,offset_minutes,offset_from,offset_until,tick_size,ticks,bars,events,failed,reason,export_ticks,terminal_build\n"
            f"ATC-RESEARCH/1.1,XAUUSD,0,{self.start},{self.start+5*86400},0.01,3,121,0,0,1,1,5500\n")
        for n in ("bars","events"):
            (c/f"ATC-Research-{n}.csv").write_text("fixture metadata\n")
        self.report = self.root/"report.json"
        write(self.report, {"schema":"ATC-ARCHIVE/1",
            "schedule":{"symbol":"XAUUSD","offsetMinutes":0,"fromBroker":self.start,
                        "untilBroker":self.start+5*86400,"chunkDays":5},
            "chunks":[{"fromBroker":self.start,"untilBroker":self.start+5*86400,
                       "ticks":3,"firstTickMs":self.t0,"lastTickMs":self.t1,
                       "sourceHashes":{n:digest(c/f"ATC-Research-{n}.csv") for n in ("bars","events","ticks","run")}}]})
        self.state = State(self.root/"state")

    def tearDown(self):
        self.state.db.close()
        self.tmp.cleanup()

    def dataset(self):
        return ingest(self.source,self.report,self.state.lake)

    def test_roundtrip_idempotent_and_equal_timestamp(self):
        m = self.dataset()
        self.assertEqual(m,self.dataset())
        self.assertEqual(len(m["files"]),2)
        rows=query(self.state.lake/m["datasetId"],self.t0,self.t1+1,3)
        self.assertEqual([r[0] for r in rows],[self.t0,self.t0,self.t1])
        self.assertEqual([r[1] for r in rows],["3000.010000000000","3000.020000000000","3001.000000000000"])

    def test_corruption_rejected(self):
        m=self.dataset()
        p=self.state.lake/m["datasetId"]/next(iter(m["files"]))
        with p.open("ab") as f: f.write(b"changed")
        with self.assertRaises(ValueError): inspect_dataset(self.state.lake/m["datasetId"])

    def test_changed_source_rejected(self):
        with (self.chunk/"ATC-Research-ticks.csv").open("a") as f: f.write("bad\n")
        with self.assertRaises(ValueError): self.dataset()
        self.assertEqual(list(self.state.lake.iterdir()),[])

    def test_precision_rejection_and_no_partial_publish(self):
        ticks=self.chunk/"ATC-Research-ticks.csv"
        ticks.write_text(ticks.read_text().replace("3000.01,","3000.0100000000001,"))
        report=load(self.report)
        report["chunks"][0]["sourceHashes"]["ticks"]=digest(ticks)
        self.report.unlink()
        write(self.report,report)
        with self.assertRaises(Exception):
            self.dataset()
        self.assertEqual(list(self.state.lake.iterdir()),[])

    def test_queue_recovery_outbox_and_backup(self):
        p={"source":str(self.source),"report":str(self.report),"reportSha256":digest(self.report)}
        j=self.state.enqueue("ingest",p)
        self.assertEqual(j,self.state.enqueue("ingest",p))
        with self.state.db:
            self.state.db.execute("UPDATE jobs SET state='running',attempts=1 WHERE id=?",(j,))
        self.assertTrue(self.state.once())
        self.assertEqual(self.state.health()["jobs"],{"complete":1})
        m=self.dataset()
        f=Path(self.state.summary(m["datasetId"]))
        self.assertEqual(str(f),self.state.summary(m["datasetId"]))
        r=self.root/"receipt.json"
        write(r,{"schema":"ATC-RESEARCH-RECEIPT/1","summary":load(f)})
        bad=self.root/"bad-receipt.json"
        write(bad,{"schema":"ATC-RESEARCH-RECEIPT/1","summary":{**load(f),"ticks":999}})
        with self.assertRaises(ValueError): self.state.acknowledge(bad)
        self.assertEqual(self.state.health()["pendingSummaries"],1)
        self.state.acknowledge(r)
        self.state.acknowledge(r)
        self.assertEqual(self.state.health()["pendingSummaries"],0)
        b=backup(self.state,self.root/"backups")
        verify_backup(b)
        target=restore(b,self.root/"restore")
        s=State(target)
        self.assertEqual(s.health()["datasets"],1)
        self.assertEqual(s.health()["pendingSummaries"],0)
        s.db.close()
        self.assertEqual(retention(self.root/"backups",2)["deleted"],0)
        with (Path(b)/"queue.sqlite").open("ab") as f: f.write(b"tampered")
        with self.assertRaises(ValueError): verify_backup(b)

    def test_retry_limit(self):
        j=self.state.enqueue("ingest",{"source":"missing","report":"missing","reportSha256":"0"*64})
        for i in range(3):
            self.assertTrue(self.state.once())
            if i<2: self.state.retry(j)
        with self.assertRaises(ValueError): self.state.retry(j)


if __name__=="__main__":
    unittest.main()

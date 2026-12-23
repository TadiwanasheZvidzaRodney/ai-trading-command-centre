import json
import tempfile
import unittest
from pathlib import Path
from verify_session import compare


class SessionTest(unittest.TestCase):
    def test_rejects_bad_quote_or_duplicate_stamp(self):
        with tempfile.TemporaryDirectory() as root:
            samples = Path(root) / "samples"
            export = Path(root) / "ticks"
            rows = [dict(symbol="XAUUSD", stamp=f"2026-01-01T12:01:{i:02}.123",
                         bid="3200.01", ask="3200.15", digits=2) for i in range(20)]
            samples.write_text("\n".join(map(json.dumps, rows)))
            prices = "<DATE>\t<TIME>\t<BID>\t<ASK>\n" + "".join(
                f"2026.01.01\t12:01:{i:02}.123\t3200.0101\t3200.1502\n" for i in range(20))
            export.write_text(prices)
            self.assertTrue(compare(samples, export))
            export.write_text(prices.replace("3200.0101", "3200.02", 1))
            self.assertFalse(compare(samples, export))
            rows[-1] = rows[0]
            samples.write_text("\n".join(map(json.dumps, rows)))
            with self.assertRaises(ValueError):
                compare(samples, export)


if __name__ == "__main__":
    unittest.main()

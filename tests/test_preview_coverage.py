import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from scripts import preview_coverage as coverage


class DailyCoverageTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.site = self.root / "sites" / "US-Test"
        self.site.mkdir(parents=True)
        (self.root / "manifest.json").write_text(json.dumps({"sites": {"US-Test": {}}}))
        self.records = [{"date": "2020-02-29", "P": 0, "LE": None},
                        {"date": "2020-12-31", "P": None, "LE": -4.5},
                        {"date": "2022-01-01", "P": None, "LE": 0}]
        columns = {"P": ("P_F", 1), "LE": ("LE_F_MDS", 2), "H": (None, 0)}
        variables = {k: {"sourceColumn": col, "nonNullCount": n, "recordCount": 3}
                     for k, (col, n) in columns.items()}
        self.manifest = {
            "siteId": "US-Test", "lastPreviewBuild": "2026-01-01",
            "product": {"id": "test", "name": "release", "firstYear": 2020, "lastYear": 2022},
            "resolutions": {"daily": {"variables": variables, "path": "daily.json"}},
        }
        (self.site / "manifest.json").write_text(json.dumps(self.manifest))
        self.save_records()

    def save_records(self):
        (self.site / "daily.json").write_text(json.dumps(self.records))

    def test_distinguish_missing_days_years_and_columns(self):
        coverage.process(self.root, False)
        coverage.process(self.root, True)
        path = self.root / "coverage.json"
        index = json.loads(path.read_text())
        self.assertEqual(index["variables"], ["P", "LE", "H"])
        site = index["sites"]["US-Test"]
        self.assertEqual(site["years"], {"2020": [1, 1, None], "2022": [0, 1, None]})
        self.assertEqual(site["columns"], ["P_F", "LE_F_MDS", None])
        site["years"]["2020"][0] += 1
        path.write_text(json.dumps(index))
        with self.assertRaisesRegex(ValueError, "differs"):
            coverage.process(self.root, True)

    def test_reject_bad_records(self):
        for key, value in [("date", "2020-12-31"), ("date", "2021-02-29"),
                           ("P", float("nan")), ("P", -9999), ("P", True), ("P", None)]:
            with self.subTest(key=key, value=value):
                self.records[0][key] = value
                self.save_records()
                with self.assertRaises(ValueError):
                    coverage.build_index(self.root)
                self.records[0][key] = "2020-02-29" if key == "date" else 0
        self.records.pop()
        self.save_records()
        with self.assertRaisesRegex(ValueError, "truncated"):
            coverage.build_index(self.root)

    def test_reject_missing_site(self):
        (self.root / "manifest.json").write_text('{"sites":{}}')
        with self.assertRaisesRegex(ValueError, "missing sites"):
            coverage.build_index(self.root)

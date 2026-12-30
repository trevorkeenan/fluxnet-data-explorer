import importlib.util
import json
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory


MODULE_PATH = Path(__file__).resolve().parents[1] / "scripts" / "validate-preview-artifacts.py"
SPEC = importlib.util.spec_from_file_location("validate_preview_artifacts", MODULE_PATH)
module = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
sys.modules[SPEC.name] = module
SPEC.loader.exec_module(module)


def write_json(path: Path, payload) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def variable_metadata() -> dict:
    return {
        variable: {"available": True, "label": variable, "unit": "unit"}
        for variable in module.STANDARD_TARGET_VARIABLES
    }


def write_valid_preview(root: Path) -> None:
    site_id = "US-Test"
    write_json(
        root / "manifest.json",
        {
            "schemaVersion": 1,
            "sites": {
                site_id: {
                    "siteId": site_id,
                    "siteManifestPath": f"sites/{site_id}/manifest.json",
                }
            },
        },
    )
    write_json(
        root / "build-index.json",
        {
            "schemaVersion": 1,
            "sites": {
                site_id: {
                    "siteId": site_id,
                    "productFingerprint": {"value": "test-product"},
                    "artifacts": {"monthly": f"sites/{site_id}/monthly.json"},
                }
            },
        },
    )
    write_json(root / "refresh-report.json", {
        "schemaVersion": 1, "sitesFailed": [], "previousPreviewRetainedCount": 0,
        "previousPreviewRetainedSites": [], "sitesRebuilt": [site_id],
    })
    write_json(root / "sites" / site_id / "monthly.json", [{"date": "2020-01"}])
    write_json(
        root / "sites" / site_id / "manifest.json",
        {
            "schemaVersion": 1,
            "siteId": site_id,
            "productFingerprint": {"value": "test-product"},
            "resolutions": {
                "monthly": {
                    "path": "monthly.json",
                    "variables": variable_metadata(),
                }
            },
        },
    )


def refresh_plan(rebuild=True):
    return {
        "sites": [{"siteId": "US-Test", "productFingerprint": {"value": "test-product"}, "rebuild": rebuild}],
        "resolutions": ["monthly"],
    }


class ValidatePreviewArtifactsTests(unittest.TestCase):
    def test_rejects_inconsistent_units_and_accepts_provider_metadata(self):
        variables = variable_metadata()
        variables["VPD"].update(unit="kPa", sourceColumn="VPD_F")
        variables["NEE_VUT_REF"]["unit"] = "g C m-2 d-1"
        variables["P"]["unit"] = "mm d-1"
        variables["TA"]["unit"] = ""
        errors = []
        module.validate_variable_metadata("US-Test", "annual", {"variables": variables}, errors)
        self.assertEqual(len(errors), 4)
        self.assertTrue(any("unverified kPa" in error for error in errors))
        self.assertEqual(sum("daily unit" in error for error in errors), 2)
        variables["VPD"]["unitSource"] = "BIFVARINFO"
        variables["TA"]["unit"] = "deg C"
        errors = []
        module.validate_variable_metadata("US-Test", "monthly", {"variables": variables}, errors)
        self.assertEqual(errors, [])

    def test_equal_site_counts_do_not_hide_missing_or_retained_products(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / "v1"
            write_valid_preview(root)
            plan = Path(tmp) / "plan.json"
            write_json(plan, {"sites": [{"siteId": "US-Next"}]})
            write_json(root / "refresh-report.json", {
                "previousPreviewRetainedSites": ["US-Test"], "sitesFailed": [{"siteId": "US-Test"}],
            })
            summary = module.validate_preview_tree(root, plan)
        self.assertGreater(summary["errorCount"], 0)
        self.assertEqual(summary["missingSites"], ["US-Next"])
        self.assertEqual(summary["unexpectedSites"], ["US-Test"])
        self.assertEqual(summary["previousPreviewRetainedSites"], ["US-Test"])
        self.assertEqual(summary["failedSites"], ["US-Test"])

    def test_valid_preview_tree_passes(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / "v1"
            write_valid_preview(root)
            plan_path = Path(tmp) / "plan.json"
            write_json(plan_path, refresh_plan())

            summary = module.validate_preview_tree(root, plan_path)

        self.assertEqual(summary["errorCount"], 0)
        self.assertEqual(summary["siteCount"], 1)
        self.assertEqual(summary["expectedSiteCount"], 1)

    def test_incomplete_refresh_blocks_publication_even_when_every_file_exists(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / "v1"
            write_valid_preview(root)
            plan = Path(tmp) / "plan.json"
            write_json(plan, refresh_plan())
            report = root / "refresh-report.json"
            clean = json.loads(report.read_text())
            for change in [
                {"sitesFailed": [{"siteId": "US-Test", "status": "requires_icos_license_auth"}]},
                {"sitesFailed": None},
                {"previousPreviewRetainedSites": ["US-Test"]},
                {"previousPreviewRetainedCount": 1},
                {"sitesRebuilt": []},
                {"sitesRebuilt": ["US-Other"]},
            ]:
                with self.subTest(change=change):
                    write_json(report, {**clean, **change})
                    summary = module.validate_preview_tree(root, plan)
                    self.assertGreater(summary["errorCount"], 0)
                    self.assertEqual(summary["missingSites"], [])
            write_json(report, {**clean, "sitesRebuilt": []})
            write_json(plan, refresh_plan(rebuild=False))
            self.assertEqual(module.validate_preview_tree(root, plan)["errorCount"], 0)

    def test_stale_product_and_unlisted_resolution_block_publication(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / "v1"
            write_valid_preview(root)
            plan = Path(tmp) / "plan.json"
            expected = refresh_plan()
            expected["sites"][0]["productFingerprint"]["value"] = "new-release"
            expected["resolutions"].append("annual")
            write_json(plan, expected)
            errors = module.validate_preview_tree(root, plan)["errors"]
            self.assertTrue(any("staged product" in error for error in errors))
            self.assertTrue(any("missing planned resolutions" in error for error in errors))

    def test_local_paths_in_public_metadata_fail(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / "v1"
            write_valid_preview(root)
            manifest_path = root / "sites" / "US-Test" / "manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["debugPath"] = "/Users/example/private"
            write_json(manifest_path, manifest)

            summary = module.validate_preview_tree(root, None)

        self.assertGreater(summary["errorCount"], 0)
        self.assertTrue(any("local filesystem path marker" in error for error in summary["errors"]))

    def test_missing_resolution_artifact_fails(self):
        with TemporaryDirectory() as tmp:
            root = Path(tmp) / "v1"
            write_valid_preview(root)
            (root / "sites" / "US-Test" / "monthly.json").unlink()

            summary = module.validate_preview_tree(root, None)

        self.assertGreater(summary["errorCount"], 0)
        self.assertTrue(any("missing artifact monthly.json" in error for error in summary["errors"]))


if __name__ == "__main__":
    unittest.main()

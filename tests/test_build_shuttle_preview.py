import importlib.util
import io
import json
import shutil
import sys
import unittest
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock


MODULE_PATH = Path(__file__).resolve().parents[1] / "scripts" / "build-shuttle-preview.py"
SPEC = importlib.util.spec_from_file_location("build_shuttle_preview", MODULE_PATH)
module = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
sys.modules[SPEC.name] = module
SPEC.loader.exec_module(module)


def write_zip(path: Path, files: dict[str, str]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(path, "w") as zf:
        for name, text in files.items():
            zf.writestr(name, text)
    return path


def zip_payload(files: dict[str, str]) -> bytes:
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as zf:
        for name, text in files.items():
            zf.writestr(name, text)
    return output.getvalue()


class FakeUrlopenResponse(io.BytesIO):
    def __init__(self, body: bytes, url: str, content_type: str = "application/octet-stream"):
        super().__init__(body)
        self._url = url
        self.headers = {"Content-Type": content_type}

    def __enter__(self):
        return self

    def __exit__(self, _exc_type, _exc, _traceback):
        self.close()

    def geturl(self):
        return self._url


class FakeOpener:
    def __init__(self, handler):
        self.handler = handler

    def open(self, request, timeout=None):
        return self.handler(request, timeout)


def monthly_csv(value: str = "1.23", timestamp: str = "202001", extra_columns: str = "") -> str:
    header = [
        "TIMESTAMP",
        "GPP_DT_VUT_REF",
        "GPP_DT_CUT_REF",
        "GPP_NT_VUT_REF",
        "GPP_NT_CUT_REF",
        "NEE_VUT_REF",
        "NEE_CUT_REF",
        "RECO_NT_VUT_REF",
        "RECO_NT_CUT_REF",
        "RECO_DT_VUT_REF",
        "RECO_DT_CUT_REF",
        "LE_F_MDS",
        "H_F_MDS",
        "TA_F",
        "VPD_F",
        "SW_IN_F",
        "P_F",
    ]
    row = [timestamp, value, "1.11", "9.99", "9.88", "-0.8", "-0.7", "2.1", "2.0", "2.2", "2.15", "45.2", "22.7", "12.4", "0.7", "130.1", "-9999"]
    if extra_columns:
        header.append(extra_columns)
        row.append("42")
    return ",".join(header) + "\n" + ",".join(row) + "\nmalformed," + ",".join(["1"] * (len(header) - 1)) + "\n"


def no_target_monthly_csv() -> str:
    return "TIMESTAMP,NOT_A_TARGET\n202001,1\n"


def weekly_csv(value: str = "1.31", timestamp_start: str = "20200101") -> str:
    return monthly_csv(value=value, timestamp=timestamp_start).replace("TIMESTAMP,", "TIMESTAMP_START,")


def daily_csv(value: str = "1.41", timestamp: str = "20200102") -> str:
    return monthly_csv(value=value, timestamp=timestamp)


def annual_csv(value: str = "1.51", timestamp: str = "2020") -> str:
    return monthly_csv(value=value, timestamp=timestamp)


def bifvarinfo_csv() -> str:
    return "VARIABLE,UNIT,LABEL\nGPP_DT_VUT_REF,custom_unit,Custom GPP label\n"


def snapshot_json(path: Path, rows: list[dict[str, str]]) -> Path:
    columns = sorted({key for row in rows for key in row})
    payload = {
        "columns": columns,
        "rows": [[row.get(column, "") for column in columns] for row in rows],
    }
    path.write_text(json.dumps(payload), encoding="utf-8")
    return path


def snapshot_row(site_id: str, url: str = "https://example.test/product.zip") -> dict[str, str]:
    return {
        "site_id": site_id,
        "site_name": site_id + " Site",
        "data_hub": "AmeriFlux",
        "network": "AmeriFlux",
        "source_network": "AMF",
        "first_year": "2020",
        "last_year": "2021",
        "download_link": url,
        "fluxnet_product_name": f"AMF_{site_id}_FLUXNET_2020-2021_v1.3_r1.zip",
        "product_id": "10.1234/test",
        "oneflux_code_version": "v1.3",
        "product_source_network": "AMF",
    }


class ShuttlePreviewBuilderTests(unittest.TestCase):
    ICOS_URL = "https://data.icos-cp.eu/licence_accept?ids=%5B%22SR8Y7XJE2CuwVkPh9WO7iXKF%22%5D"

    def test_fallback_units_follow_resolution_without_scaling_values(self):
        with TemporaryDirectory() as tmp:
            path = write_zip(Path(tmp) / "site.zip", {
                "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv().replace("-9999", "12"),
                "AMF_US-Test_FLUXNET_FLUXMET_YY_2020-2021_v1.3_r1.csv": annual_csv().replace("-9999", "144"),
            })
            for resolution, period, precip in [("monthly", "d", 12), ("annual", "y", 144)]:
                preview = module.parse_resolution_preview_from_zip(path, resolution)
                for key, value, unit in [
                    ("NEE_VUT_REF", -0.8, f"g C m-2 {period}-1"),
                    ("GPP_NT_VUT_REF", 9.99, f"g C m-2 {period}-1"),
                    ("RECO_NT_VUT_REF", 2.1, f"g C m-2 {period}-1"),
                    ("P", precip, f"mm {period}-1"), ("VPD", 0.7, "hPa"), ("TA", 12.4, "deg C"),
                ]:
                    with self.subTest(resolution=resolution, variable=key):
                        self.assertEqual(preview.records[0][key], value)
                        self.assertEqual(preview.variable_metadata[key]["unit"], unit)
                        self.assertEqual(preview.variable_metadata[key]["unitSource"], "FLUXMET")

    def test_grouped_latin1_metadata_by_group_id_and_resolution(self):
        with TemporaryDirectory() as tmp:
            files = {}
            for code, data, unit in [("MM", monthly_csv(), "gC m-2 d-1"), ("YY", annual_csv(), "gC m-2 y-1")]:
                files[f"AMF_US-Test_FLUXNET_FLUXMET_{code}_2020-2021_v1.3_r1.csv"] = data
                files[f"AMF_US-Test_FLUXNET_BIFVARINFO_{code}_2020-2021_v1.3_r1.csv"] = (
                    "SITE_ID,GROUP_ID,VARIABLE_GROUP,VARIABLE,DATAVALUE\n"
                    "US-Test,1,GRP_VAR_INFO,VAR_INFO_VARNAME,VPD_F\n"
                    f"US-Test,2,GRP_VAR_INFO,VAR_INFO_UNIT,{unit}\n"
                    "US-Test,1,GRP_VAR_INFO,VAR_INFO_UNIT,kPa\n"
                    "US-Test,2,GRP_VAR_INFO,VAR_INFO_VARNAME,NEE_VUT_REF\n"
                    "US-Test,3,GRP_VAR_INFO,VAR_INFO_UNIT,µmol\n"
                ).encode("latin-1")
            path = write_zip(Path(tmp) / "site.zip", files)
            for resolution, period in [("monthly", "d"), ("annual", "y")]:
                preview = module.parse_resolution_preview_from_zip(path, resolution)
                self.assertEqual(preview.variable_metadata["NEE_VUT_REF"]["unit"], f"gC m-2 {period}-1")
                self.assertEqual(preview.variable_metadata["VPD"]["unit"], "kPa")
                self.assertEqual(preview.variable_metadata["VPD"]["unitSource"], "BIFVARINFO")
                self.assertEqual(preview.records[0]["VPD"], 0.7)

    def test_incremental_copy_repairs_only_legacy_units_in_output(self):
        with TemporaryDirectory() as tmp:
            previous, output = Path(tmp) / "previous", Path(tmp) / "output"
            relative = Path("sites/US-Test/manifest.json")
            variables = {
                "P": {"sourceColumn": "P_F", "unit": "mm d-1"},
                "VPD": {"sourceColumn": "VPD_F", "unit": "kPa"},
            }
            payload = {"lastPreviewBuild": "old", "resolutions": {
                "annual": {"variables": variables},
                "monthly": {"variables": {"VPD": {**variables["VPD"], "unitSource": "BIFVARINFO"}}},
            }}
            (previous / relative).parent.mkdir(parents=True)
            (previous / relative).write_text(json.dumps(payload))
            module.copy_previous_preview_tree(previous, output, lambda message: None)
            module.update_legacy_units(output)
            current = json.loads((output / relative).read_text())
            self.assertEqual(json.loads((previous / relative).read_text()), payload)
            self.assertEqual(current["lastPreviewBuild"], "old")
            self.assertEqual(current["resolutions"]["monthly"], payload["resolutions"]["monthly"])
            repaired = current["resolutions"]["annual"]["variables"]
            self.assertEqual(repaired["P"]["unit"], "mm y-1")
            self.assertEqual(repaired["VPD"]["unit"], "hPa")

    def test_monthly_parser_selects_fluxmet_mm_and_ignores_era5_and_other_resolutions(self):
        with TemporaryDirectory() as tmp:
            zip_path = write_zip(
                Path(tmp) / "site.zip",
                {
                    "AMF_US-Test_FLUXNET_ERA5_MM_1981-2025_v1.3_r1.csv": "TIMESTAMP,GPP\n202001,99\n",
                    "AMF_US-Test_FLUXNET_FLUXMET_HH_2020-2021_v1.3_r1.csv": "TIMESTAMP_START,GPP\n202001010000,88\n",
                    "AMF_US-Test_FLUXNET_FLUXMET_DD_2020-2021_v1.3_r1.csv": "TIMESTAMP,GPP\n20200101,77\n",
                    "AMF_US-Test_FLUXNET_FLUXMET_WW_2020-2021_v1.3_r1.csv": "TIMESTAMP,GPP\n202001,66\n",
                    "AMF_US-Test_FLUXNET_FLUXMET_YY_2020-2021_v1.3_r1.csv": "TIMESTAMP,GPP\n2020,55\n",
                    "AMF_US-Test_FLUXNET_BIFVARINFO_MM_2020-2021_v1.3_r1.csv": bifvarinfo_csv(),
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv(),
                },
            )

            preview = module.parse_monthly_preview_from_zip(zip_path)

        self.assertEqual(preview.source_file, "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv")
        self.assertEqual(preview.records[0]["date"], "2020-01")
        self.assertEqual(preview.records[0]["GPP_DT_VUT_REF"], 1.23)
        self.assertEqual(preview.records[0]["GPP_NT_VUT_REF"], 9.99)
        self.assertIsNone(preview.records[0]["P"])
        self.assertEqual(preview.source_columns["GPP_DT_VUT_REF"], "GPP_DT_VUT_REF")
        self.assertEqual(preview.variable_metadata["GPP_DT_VUT_REF"]["unit"], "custom_unit")
        self.assertEqual(preview.skipped_malformed_dates, 1)

    def test_multiple_fluxmet_mm_files_choose_highest_version_and_revision(self):
        with TemporaryDirectory() as tmp:
            zip_path = write_zip(
                Path(tmp) / "site.zip",
                {
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.2_r4.csv": monthly_csv("1.0"),
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv("2.0"),
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r2.csv": monthly_csv("3.0"),
                },
            )

            preview = module.parse_monthly_preview_from_zip(zip_path)

        self.assertEqual(preview.source_file, "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r2.csv")
        self.assertEqual(preview.records[0]["GPP_DT_VUT_REF"], 3.0)
        self.assertTrue(any("multiple FLUXMET_MM files found" in warning for warning in preview.selection_warnings))
        self.assertTrue(any("excluded all-null preview variables: P" in warning for warning in preview.selection_warnings))

    def test_weekly_parser_selects_fluxmet_ww_uses_start_date_and_ignores_era5(self):
        with TemporaryDirectory() as tmp:
            zip_path = write_zip(
                Path(tmp) / "site.zip",
                {
                    "AMF_US-Test_FLUXNET_ERA5_WW_1981-2025_v1.3_r1.csv": "TIMESTAMP_START,GPP\n20200101,99\n",
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv("88"),
                    "AMF_US-Test_FLUXNET_FLUXMET_WW_2020-2021_v1.3_r1.csv": weekly_csv(),
                },
            )

            preview = module.parse_weekly_preview_from_zip(zip_path)

        self.assertEqual(preview.resolution, "weekly")
        self.assertEqual(preview.source_file, "AMF_US-Test_FLUXNET_FLUXMET_WW_2020-2021_v1.3_r1.csv")
        self.assertEqual(preview.records[0]["date"], "2020-01-01")
        self.assertEqual(preview.records[0]["GPP_DT_VUT_REF"], 1.31)
        self.assertEqual(preview.source_columns["RECO_DT_VUT_REF"], "RECO_DT_VUT_REF")
        self.assertEqual(preview.skipped_malformed_dates, 1)

    def test_weekly_timestamp_parsing_supports_dates_and_iso_year_week(self):
        self.assertEqual(module.parse_week("20200108"), "2020-01-08")
        self.assertEqual(module.parse_week("2020-01-08"), "2020-01-08")
        self.assertEqual(module.parse_week("2020W02"), "2020-01-06")
        self.assertEqual(module.parse_week("202002"), "2020-01-06")
        self.assertIsNone(module.parse_week("202054"))
        self.assertIsNone(module.parse_week("bad"))

    def test_daily_and_annual_parsers_select_direct_fluxmet_files_and_ignore_era5(self):
        with TemporaryDirectory() as tmp:
            zip_path = write_zip(
                Path(tmp) / "site.zip",
                {
                    "AMF_US-Test_FLUXNET_ERA5_DD_1981-2025_v1.3_r1.csv": daily_csv("99"),
                    "AMF_US-Test_FLUXNET_ERA5_YY_1981-2025_v1.3_r1.csv": annual_csv("98"),
                    "AMF_US-Test_FLUXNET_FLUXMET_DD_2020-2021_v1.3_r1.csv": daily_csv(),
                    "AMF_US-Test_FLUXNET_FLUXMET_YY_2020-2021_v1.3_r1.csv": annual_csv(),
                },
            )
            daily = module.parse_daily_preview_from_zip(zip_path)
            annual = module.parse_annual_preview_from_zip(zip_path)

        self.assertEqual(daily.source_file, "AMF_US-Test_FLUXNET_FLUXMET_DD_2020-2021_v1.3_r1.csv")
        self.assertEqual(daily.records[0]["date"], "2020-01-02")
        self.assertEqual(daily.records[0]["GPP_DT_VUT_REF"], 1.41)
        self.assertEqual(annual.source_file, "AMF_US-Test_FLUXNET_FLUXMET_YY_2020-2021_v1.3_r1.csv")
        self.assertEqual(annual.records[0]["date"], "2020-01-01")
        self.assertEqual(annual.records[0]["GPP_DT_VUT_REF"], 1.51)

    def test_daily_and_annual_timestamp_parsing(self):
        self.assertEqual(module.parse_day("20200229"), "2020-02-29")
        self.assertEqual(module.parse_day("2020-02-29"), "2020-02-29")
        self.assertIsNone(module.parse_day("20200230"))
        self.assertEqual(module.parse_annual("2020"), "2020-01-01")
        self.assertEqual(module.parse_annual("20200101"), "2020-01-01")
        self.assertIsNone(module.parse_annual("20200102"))

    def test_all_resolution_build_writes_wide_records_and_full_availability_menu(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            source_zip = write_zip(
                tmp_path / "source.zip",
                {
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv(),
                    "AMF_US-Test_FLUXNET_FLUXMET_WW_2020-2021_v1.3_r1.csv": weekly_csv(),
                    "AMF_US-Test_FLUXNET_FLUXMET_DD_2020-2021_v1.3_r1.csv": daily_csv(),
                    "AMF_US-Test_FLUXNET_FLUXMET_YY_2020-2021_v1.3_r1.csv": annual_csv(),
                },
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])

            def download(_product, destination):
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_zip, destination)

            output_dir = tmp_path / "preview" / "v1"
            summary = module.run_build(
                snapshot_path,
                output_dir,
                tmp_path / "cache",
                resolutions=["monthly", "weekly", "daily", "annual"],
                force=True,
                download_func=download,
                log=lambda _message: None,
            )
            manifest = json.loads((output_dir / "sites" / "US-Test" / "manifest.json").read_text())
            global_entry = json.loads((output_dir / "manifest.json").read_text())["sites"]["US-Test"]

        self.assertEqual(len(summary.built), 1)
        self.assertEqual(global_entry["resolutions"], ["monthly", "weekly", "daily", "annual"])
        self.assertEqual(set(manifest["resolutions"]), {"monthly", "weekly", "daily", "annual"})
        self.assertEqual(list(manifest["resolutions"]["daily"]["variables"]), module.STANDARD_TARGET_VARIABLES)
        self.assertTrue(manifest["resolutions"]["annual"]["variables"]["GPP_NT_CUT_REF"]["available"])
        self.assertFalse(manifest["resolutions"]["daily"]["variables"]["P"]["available"])
        self.assertEqual(manifest["resolutions"]["daily"]["variables"]["P"]["sourceColumn"], "P_F")

    def test_partitioning_columns_are_direct_and_generic_columns_are_not_collapsed(self):
        explicit = module.select_source_columns(
            ["TIMESTAMP", "GPP", "GPP_NT_VUT_REF", "GPP_DT_VUT_REF", "RECO", "RECO_NT_VUT_REF", "RECO_DT_VUT_REF"]
        )
        generic = module.select_source_columns(["TIMESTAMP", "GPP", "RECO"])

        self.assertNotIn("GPP", explicit)
        self.assertNotIn("RECO", explicit)
        self.assertEqual(explicit["GPP_NT_VUT_REF"], "GPP_NT_VUT_REF")
        self.assertEqual(explicit["RECO_DT_VUT_REF"], "RECO_DT_VUT_REF")
        self.assertEqual(generic, {})

    def test_missing_fluxmet_mm_file_is_site_scoped_failure(self):
        with TemporaryDirectory() as tmp:
            zip_path = write_zip(
                Path(tmp) / "site.zip",
                {"AMF_US-Test_FLUXNET_ERA5_MM_1981-2025_v1.3_r1.csv": "TIMESTAMP,GPP\n202001,99\n"},
            )

            with self.assertRaisesRegex(module.PreviewBuildError, r"no \*_FLUXNET_FLUXMET_MM_\*.csv"):
                module.parse_monthly_preview_from_zip(zip_path)

    def test_timestamp_parsing_and_variable_alias_priority(self):
        self.assertEqual(module.parse_month("202001"), "2020-01")
        self.assertEqual(module.parse_month("20200101"), "2020-01")
        self.assertEqual(module.parse_month("2020-01"), "2020-01")
        self.assertEqual(module.parse_month("2020-01-31"), "2020-01")
        self.assertIsNone(module.parse_month("bad"))
        self.assertEqual(
            module.select_source_columns(["TIMESTAMP", "GPP_NT_VUT_REF", "GPP_DT_VUT_REF"])["GPP_DT_VUT_REF"],
            "GPP_DT_VUT_REF",
        )

    def test_monthly_wide_output_and_manifest_generation(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            source_zip = write_zip(
                tmp_path / "source.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            output_dir = tmp_path / "preview" / "v1"
            cache_dir = tmp_path / "cache"

            def download(product, destination):
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_zip, destination)

            summary = module.run_build(
                snapshot_path,
                output_dir,
                cache_dir,
                sites=["US-Test"],
                force=True,
                built_at="2026-06-24T00:00:00Z",
                download_func=download,
                log=lambda _message: None,
            )
            monthly = json.loads((output_dir / "sites" / "US-Test" / "monthly.json").read_text())
            site_manifest = json.loads((output_dir / "sites" / "US-Test" / "manifest.json").read_text())
            global_manifest = json.loads((output_dir / "manifest.json").read_text())

        self.assertEqual(len(summary.built), 1)
        self.assertEqual(monthly[0]["date"], "2020-01")
        self.assertEqual(monthly[0]["NEE_VUT_REF"], -0.8)
        self.assertEqual(site_manifest["sourceFiles"]["monthly"], "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv")
        self.assertEqual(site_manifest["sourceColumns"]["monthly"]["GPP_NT_VUT_REF"], "GPP_NT_VUT_REF")
        self.assertEqual(site_manifest["sourceColumns"]["monthly"]["GPP_DT_VUT_REF"], "GPP_DT_VUT_REF")
        self.assertIn("excluded all-null preview variables: P", site_manifest["sourceRows"]["monthly"]["warnings"])
        self.assertFalse(site_manifest["resolutions"]["monthly"]["variables"]["P"]["available"])
        self.assertEqual(site_manifest["resolutions"]["monthly"]["variables"]["P"]["nonNullCount"], 0)
        self.assertIn("productFingerprint", site_manifest)
        self.assertEqual(global_manifest["sites"]["US-Test"]["siteManifestPath"], "sites/US-Test/manifest.json")

    def test_failed_site_does_not_abort_other_sites(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            good_zip = write_zip(
                tmp_path / "good.zip",
                {"AMF_US-Good_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            bad_zip = write_zip(
                tmp_path / "bad.zip",
                {"AMF_US-Bad_FLUXNET_ERA5_MM_1981-2025_v1.3_r1.csv": "TIMESTAMP,GPP\n202001,99\n"},
            )
            rows = [snapshot_row("US-Good", "https://example.test/good.zip"), snapshot_row("US-Bad", "https://example.test/bad.zip")]
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", rows)

            def download(product, destination):
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(good_zip if product.site_id == "US-Good" else bad_zip, destination)

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                force=True,
                download_func=download,
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.built], ["US-Good"])
        self.assertEqual([result.site_id for result in summary.no_fluxmet_mm], ["US-Bad"])

    def test_combined_build_writes_resolution_aware_manifests_and_weekly_data(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            source_zip = write_zip(
                tmp_path / "source.zip",
                {
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv(),
                    "AMF_US-Test_FLUXNET_FLUXMET_WW_2020-2021_v1.3_r1.csv": weekly_csv(),
                },
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            output_dir = tmp_path / "preview" / "v1"

            def download(_product, destination):
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_zip, destination)

            summary = module.run_build(
                snapshot_path,
                output_dir,
                tmp_path / "cache",
                resolutions=["monthly", "weekly"],
                force=True,
                download_func=download,
                log=lambda _message: None,
            )
            weekly = json.loads((output_dir / "sites" / "US-Test" / "weekly.json").read_text())
            site_manifest = json.loads((output_dir / "sites" / "US-Test" / "manifest.json").read_text())
            global_entry = json.loads((output_dir / "manifest.json").read_text())["sites"]["US-Test"]

        self.assertEqual(len(summary.built), 1)
        self.assertEqual(weekly[0]["date"], "2020-01-01")
        self.assertEqual(list(site_manifest["resolutions"]), ["monthly", "weekly"])
        self.assertEqual(site_manifest["resolutions"]["weekly"]["path"], "weekly.json")
        self.assertEqual(site_manifest["sourceColumns"]["weekly"]["GPP_NT_VUT_REF"], "GPP_NT_VUT_REF")
        self.assertEqual(site_manifest["resolutions"]["weekly"]["variables"]["RECO_DT_VUT_REF"]["description"], "Ecosystem respiration, daytime partitioning, variable ustar threshold reference")
        self.assertEqual(global_entry["resolutions"], ["monthly", "weekly"])
        self.assertEqual(global_entry["variables"][:5], ["GPP_NT_VUT_REF", "GPP_NT_CUT_REF", "GPP_DT_VUT_REF", "GPP_DT_CUT_REF", "NEE_VUT_REF"])

    def test_combined_build_keeps_monthly_when_weekly_is_missing(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2020-2021.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            output_dir = tmp_path / "preview" / "v1"

            summary = module.run_build(
                snapshot_path,
                output_dir,
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                resolutions=["monthly", "weekly"],
                force=True,
                log=lambda _message: None,
            )
            monthly_exists = (output_dir / "sites" / "US-Test" / "monthly.json").exists()
            weekly_exists = (output_dir / "sites" / "US-Test" / "weekly.json").exists()

        self.assertEqual([result.site_id for result in summary.built], ["US-Test"])
        self.assertEqual(list(summary.built[0].missing_resolutions), ["weekly"])
        self.assertEqual([result.site_id for result in summary.no_fluxmet_weekly], ["US-Test"])
        self.assertTrue(monthly_exists)
        self.assertFalse(weekly_exists)

    def test_weekly_only_missing_file_has_clear_category(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2020-2021.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                resolutions=["weekly"],
                force=True,
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.no_fluxmet_weekly], ["US-Test"])

    def test_fingerprint_skip_and_force_rebuild_logic(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            source_zip = write_zip(
                tmp_path / "source.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            output_dir = tmp_path / "preview" / "v1"
            cache_dir = tmp_path / "cache"

            def download(product, destination):
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_zip, destination)

            first = module.run_build(snapshot_path, output_dir, cache_dir, force=False, download_func=download, log=lambda _message: None)
            second = module.run_build(snapshot_path, output_dir, cache_dir, force=False, download_func=download, log=lambda _message: None)
            forced = module.run_build(snapshot_path, output_dir, cache_dir, force=True, download_func=download, log=lambda _message: None)

        self.assertEqual(len(first.built), 1)
        self.assertEqual(len(second.skipped), 1)
        self.assertEqual(second.skipped[0].reason, "product fingerprint unchanged")
        self.assertEqual(len(forced.built), 1)

    def test_product_fingerprint_is_stable_and_tracks_product_fields(self):
        row = snapshot_row("US-Test", "https://example.test/product.zip")
        product = module.product_row_from_snapshot(row)
        assert product is not None
        same = module.product_row_from_snapshot(dict(row))
        assert same is not None
        changed_url = module.product_row_from_snapshot({**row, "download_link": "https://example.test/product-v2.zip"})
        changed_version = module.product_row_from_snapshot({**row, "product_version": "v2"})
        changed_year = module.product_row_from_snapshot({**row, "last_year": "2022"})
        assert changed_url and changed_version and changed_year

        baseline = module.compute_fingerprint(product).value

        self.assertEqual(module.compute_fingerprint(same).value, baseline)
        self.assertNotEqual(module.compute_fingerprint(changed_url).value, baseline)
        self.assertNotEqual(module.compute_fingerprint(changed_version).value, baseline)
        self.assertNotEqual(module.compute_fingerprint(changed_year).value, baseline)

    def test_build_writes_build_index_with_site_metadata(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            source_zip = write_zip(
                tmp_path / "source.zip",
                {
                    "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv(),
                    "AMF_US-Test_FLUXNET_FLUXMET_WW_2020-2021_v1.3_r1.csv": weekly_csv(),
                },
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            output_dir = tmp_path / "preview" / "v1"

            def download(_product, destination):
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source_zip, destination)

            module.run_build(
                snapshot_path,
                output_dir,
                tmp_path / "cache",
                resolutions=["monthly", "weekly"],
                force=True,
                built_at="2026-06-24T00:00:00Z",
                download_func=download,
                log=lambda _message: None,
            )
            build_index = json.loads((output_dir / "build-index.json").read_text())
            entry = build_index["sites"]["US-Test"]

        self.assertEqual(entry["siteId"], "US-Test")
        self.assertEqual(entry["productUrl"], "https://example.test/product.zip")
        self.assertEqual(entry["productId"], "10.1234/test")
        self.assertEqual(entry["firstYear"], "2020")
        self.assertEqual(entry["lastYear"], "2021")
        self.assertEqual(entry["previewBuiltAt"], "2026-06-24T00:00:00Z")
        self.assertEqual(entry["resolutions"], ["monthly", "weekly"])
        self.assertEqual(entry["artifacts"]["weekly"], "sites/US-Test/weekly.json")
        self.assertEqual(entry["sourceFiles"]["monthly"], "AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv")
        self.assertEqual(entry["sourceColumns"]["weekly"]["GPP_DT_VUT_REF"], "GPP_DT_VUT_REF")
        self.assertNotIn(str(tmp_path), json.dumps(build_index))

    def test_refresh_plan_classifies_sites_and_missing_artifacts(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            for site_id in ["US-Same", "US-Changed", "US-Missing", "US-Removed"]:
                write_zip(
                    archive_dir / f"AMF_{site_id}_FLUXNET_2020-2021.zip",
                    {f"AMF_{site_id}_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
                )
            existing_snapshot = snapshot_json(
                tmp_path / "existing.json",
                [
                    snapshot_row("US-Same"),
                    snapshot_row("US-Changed", "https://example.test/old.zip"),
                    snapshot_row("US-Missing"),
                    snapshot_row("US-Removed"),
                ],
            )
            existing_dir = tmp_path / "preview" / "v1"
            module.run_build(
                existing_snapshot,
                existing_dir,
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=lambda _message: None,
            )
            (existing_dir / "sites" / "US-Missing" / "monthly.json").unlink()
            current_snapshot = snapshot_json(
                tmp_path / "current.json",
                [
                    snapshot_row("US-Same"),
                    snapshot_row("US-Changed", "https://example.test/new.zip"),
                    snapshot_row("US-Missing"),
                    snapshot_row("US-New"),
                    {"site_id": "US-NoUrl", "site_name": "No URL"},
                ],
            )

            plan = module.plan_preview_refresh(
                current_snapshot,
                existing_preview_dir=existing_dir,
                resolutions=["monthly"],
                generated_at="2026-06-24T00:00:00Z",
            )
            by_site = {site["siteId"]: site["classification"] for site in plan["sites"]}

        self.assertEqual(by_site["US-Same"], "unchanged")
        self.assertEqual(by_site["US-Changed"], "changed")
        self.assertEqual(by_site["US-Missing"], "needs_rebuild_due_to_missing_artifacts")
        self.assertEqual(by_site["US-New"], "new")
        self.assertEqual(by_site["US-NoUrl"], "unavailable/no_product_url")
        self.assertEqual(by_site["US-Removed"], "missing_from_snapshot")
        self.assertEqual(plan["counts"]["unchanged"], 1)
        self.assertEqual(plan["counts"]["changed"], 1)

    def test_incremental_refresh_retains_previous_artifacts_on_failure_and_writes_report(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2020-2021.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            existing_snapshot = snapshot_json(tmp_path / "existing.json", [snapshot_row("US-Test", "https://example.test/old.zip")])
            existing_dir = tmp_path / "preview" / "v1"
            module.run_build(
                existing_snapshot,
                existing_dir,
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=lambda _message: None,
            )
            current_snapshot = snapshot_json(tmp_path / "current.json", [snapshot_row("US-Test", "https://example.test/new.zip")])
            plan = module.plan_preview_refresh(current_snapshot, existing_preview_dir=existing_dir, resolutions=["monthly"])
            plan_path = tmp_path / "plan.json"
            module.write_json(plan_path, plan)
            empty_archive_dir = tmp_path / "empty-archives"
            empty_archive_dir.mkdir()
            output_dir = tmp_path / "refresh" / "v1"

            summary = module.run_build(
                current_snapshot,
                output_dir,
                tmp_path / "cache2",
                archive_dir=empty_archive_dir,
                offline=True,
                force=True,
                sites_from_plan=plan_path,
                log=lambda _message: None,
            )
            report = json.loads((output_dir / "refresh-report.json").read_text())
            retained_monthly_exists = (output_dir / "sites" / "US-Test" / "monthly.json").exists()

        self.assertEqual([result.site_id for result in summary.missing_local_archive], ["US-Test"])
        self.assertEqual([result.site_id for result in summary.previous_retained], ["US-Test"])
        self.assertTrue(retained_monthly_exists)
        self.assertEqual(report["previousPreviewRetainedCount"], 1)
        self.assertEqual(report["sitesFailed"][0]["siteId"], "US-Test")

    def test_incremental_refresh_merges_build_index_for_unchanged_sites(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            for site_id, value in [("US-A", "1.0"), ("US-B", "2.0")]:
                write_zip(
                    archive_dir / f"AMF_{site_id}_FLUXNET_2020-2021.zip",
                    {f"AMF_{site_id}_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv(value)},
                )
            existing_snapshot = snapshot_json(
                tmp_path / "existing.json",
                [snapshot_row("US-A", "https://example.test/a-old.zip"), snapshot_row("US-B", "https://example.test/b.zip")],
            )
            existing_dir = tmp_path / "preview" / "v1"
            module.run_build(
                existing_snapshot,
                existing_dir,
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=lambda _message: None,
            )
            current_snapshot = snapshot_json(
                tmp_path / "current.json",
                [snapshot_row("US-A", "https://example.test/a-new.zip"), snapshot_row("US-B", "https://example.test/b.zip")],
            )
            plan = module.plan_preview_refresh(current_snapshot, existing_preview_dir=existing_dir, resolutions=["monthly"])
            plan_path = tmp_path / "plan.json"
            module.write_json(plan_path, plan)
            output_dir = tmp_path / "refresh" / "v1"

            module.run_build(
                current_snapshot,
                output_dir,
                tmp_path / "cache2",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                sites_from_plan=plan_path,
                log=lambda _message: None,
            )
            build_index = json.loads((output_dir / "build-index.json").read_text())

        self.assertEqual(set(build_index["sites"]), {"US-A", "US-B"})
        self.assertEqual(build_index["sites"]["US-A"]["productUrl"], "https://example.test/a-new.zip")
        self.assertEqual(build_index["sites"]["US-B"]["productUrl"], "https://example.test/b.zip")

    def test_all_unchanged_plan_prefills_without_building_sites(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2020-2021.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            existing_dir = tmp_path / "preview" / "v1"
            module.run_build(
                snapshot_path,
                existing_dir,
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=lambda _message: None,
            )
            plan = module.plan_preview_refresh(snapshot_path, existing_preview_dir=existing_dir, resolutions=["monthly"])
            plan_path = tmp_path / "plan.json"
            module.write_json(plan_path, plan)
            output_dir = tmp_path / "refresh" / "v1"

            summary = module.run_build(
                snapshot_path,
                output_dir,
                tmp_path / "cache2",
                sites_from_plan=plan_path,
                force=True,
                download_func=lambda _product, _destination: self.fail("unchanged plan should not build or download"),
                log=lambda _message: None,
            )
            report = json.loads((output_dir / "refresh-report.json").read_text())
            build_index = json.loads((output_dir / "build-index.json").read_text())

        self.assertEqual(summary.counts()["built"], 0)
        self.assertEqual(summary.counts()["skipped"], 0)
        self.assertEqual(set(build_index["sites"]), {"US-Test"})
        self.assertEqual(report["countsByClassification"], {"unchanged": 1})
        self.assertEqual(report["sitesUnchanged"], ["US-Test"])

    def test_dry_run_reports_build_without_download_or_writes(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            output_dir = tmp_path / "preview" / "v1"

            summary = module.run_build(
                snapshot_path,
                output_dir,
                tmp_path / "cache",
                sites=["US-Test"],
                dry_run=True,
                download_func=lambda _product, _destination: self.fail("dry run should not download"),
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.dry_run_build], ["US-Test"])
        self.assertFalse(output_dir.exists())

    def test_archive_dir_finds_valid_local_archive_by_site_id(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            local_zip = write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2020-2021_downloaded.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                download_func=lambda _product, _destination: self.fail("offline archive build should not download"),
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.built], ["US-Test"])
        self.assertEqual(summary.built[0].cache_path, local_zip)
        self.assertEqual(summary.built[0].reason, "built 1 monthly records from local archive")

    def test_archive_dir_ignores_invalid_zip_and_uses_valid_candidate(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            archive_dir.mkdir()
            (archive_dir / "AMF_US-Test_FLUXNET_2020-2021_bad.zip").write_text("not a zip", encoding="utf-8")
            valid_zip = write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2020-2021_valid.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv("2.0")},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            logs = []

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=logs.append,
            )

        self.assertEqual([result.site_id for result in summary.built], ["US-Test"])
        self.assertEqual(summary.built[0].cache_path, valid_zip)
        self.assertTrue(any("invalid_zip" in message for message in logs))

    def test_archive_dir_reports_zip_without_fluxmet_mm(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2020-2021_no_mm.zip",
                {"AMF_US-Test_FLUXNET_ERA5_MM_1981-2025_v1.3_r1.csv": "TIMESTAMP,GPP\n202001,99\n"},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.no_fluxmet_mm], ["US-Test"])
        self.assertIn("no usable local archive", summary.no_fluxmet_mm[0].reason)

    def test_archive_dir_multiple_candidates_prefers_matching_year_range_deterministically(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            write_zip(
                archive_dir / "AMF_US-Test_FLUXNET_2019-2020_downloaded.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2019-2020_v1.3_r1.csv": monthly_csv("1.0", "201901")},
            )
            selected_zip = write_zip(
                archive_dir / "ZZZ_US-Test_FLUXNET_2020-2021_downloaded.zip",
                {"ZZZ_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv("2.0")},
            )
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])
            logs = []

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=logs.append,
            )

        self.assertEqual(summary.built[0].cache_path, selected_zip)
        self.assertTrue(any("multiple matching local archives" in message for message in logs))

    def test_offline_prevents_download_when_local_archive_is_missing(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            archive_dir.mkdir()
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("US-Test")])

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                download_func=lambda _product, _destination: self.fail("offline mode should not download"),
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.missing_local_archive], ["US-Test"])
        self.assertFalse(summary.has_errors())

    def test_missing_local_archive_does_not_abort_other_sites(self):
        with TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            archive_dir = tmp_path / "archives"
            write_zip(
                archive_dir / "AMF_US-Good_FLUXNET_2020-2021_downloaded.zip",
                {"AMF_US-Good_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()},
            )
            rows = [snapshot_row("US-Good"), snapshot_row("US-Missing")]
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", rows)

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                archive_dir=archive_dir,
                offline=True,
                force=True,
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.built], ["US-Good"])
        self.assertEqual([result.site_id for result in summary.missing_local_archive], ["US-Missing"])

    def test_no_target_variables_is_failure(self):
        with TemporaryDirectory() as tmp:
            zip_path = write_zip(
                Path(tmp) / "site.zip",
                {"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": no_target_monthly_csv()},
            )

            with self.assertRaisesRegex(module.PreviewBuildError, "no target preview variables"):
                module.parse_monthly_preview_from_zip(zip_path)

    def test_icos_licence_accept_url_extracts_object_id(self):
        self.assertTrue(module.is_icos_license_acceptance_url(self.ICOS_URL))
        self.assertEqual(module.extract_icos_object_ids(self.ICOS_URL), ["SR8Y7XJE2CuwVkPh9WO7iXKF"])

    def test_icos_licence_accept_without_token_attempts_unauthenticated_download_and_builds_zip(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {}, clear=True):
            tmp_path = Path(tmp)
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("AT-Mmg", self.ICOS_URL)])
            requested = []
            payload = zip_payload({"AMF_AT-Mmg_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()})

            def fake_open(request, timeout):
                requested.append((request.full_url, request.get_header("Cookie"), timeout))
                return FakeUrlopenResponse(payload, request.full_url)

            with mock.patch.object(module.urllib.request, "build_opener", return_value=FakeOpener(fake_open)):
                summary = module.run_build(
                    snapshot_path,
                    tmp_path / "preview" / "v1",
                    tmp_path / "cache",
                    force=True,
                    log=lambda _message: None,
                )
                monthly = json.loads((tmp_path / "preview" / "v1" / "sites" / "AT-Mmg" / "monthly.json").read_text())

        self.assertEqual(requested, [(self.ICOS_URL, None, module.DOWNLOAD_TIMEOUT_SECONDS)])
        self.assertEqual([result.site_id for result in summary.built], ["AT-Mmg"])
        self.assertIn(module.ICOS_UNAUTHENTICATED_SUCCESS_REASON, summary.built[0].reason)
        self.assertEqual(monthly[0]["date"], "2020-01")
        self.assertEqual(monthly[0]["GPP_DT_VUT_REF"], 1.23)
        self.assertFalse(summary.has_errors())

    def test_dry_run_icos_licence_accept_without_token_is_reported_buildable(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {}, clear=True):
            tmp_path = Path(tmp)
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("AT-Mmg", self.ICOS_URL)])

            summary = module.run_build(
                snapshot_path,
                tmp_path / "preview" / "v1",
                tmp_path / "cache",
                dry_run=True,
                log=lambda _message: None,
            )

        self.assertEqual([result.site_id for result in summary.dry_run_build], ["AT-Mmg"])
        self.assertEqual(summary.requires_icos_license_auth, [])
        self.assertFalse(summary.has_errors())

    def test_redirect_to_icos_licence_page_is_classified_as_requires_auth(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {}, clear=True):
            destination = Path(tmp) / "download.zip"
            product = module.ProductRow(
                "AT-Test",
                "https://data.icos-cp.eu/some-download-endpoint",
                {"site_id": "AT-Test", "download_link": "https://data.icos-cp.eu/some-download-endpoint"},
            )

            def fake_urlopen(_request, timeout=None):
                return FakeUrlopenResponse(b"<html>ICOS Data Licence</html>", "https://data.icos-cp.eu/licence")

            with mock.patch.object(module.urllib.request, "urlopen", fake_urlopen):
                with self.assertRaises(module.IcosLicenseRequired):
                    module.default_download(product, destination)

        self.assertFalse(destination.exists())

    def test_icos_licence_accept_with_token_falls_back_to_object_url_after_html(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {module.ICOS_CPAUTH_TOKEN_ENV: "secret-token"}, clear=True):
            requested = []
            payload = zip_payload({"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()})

            def fake_open(request, timeout):
                requested.append((request.full_url, request.get_header("Cookie"), timeout))
                if request.full_url == self.ICOS_URL:
                    return FakeUrlopenResponse(b"<html>ICOS Data Licence</html>", "https://data.icos-cp.eu/licence", "text/html")
                return FakeUrlopenResponse(payload, request.full_url)

            with mock.patch.object(module.urllib.request, "build_opener", return_value=FakeOpener(fake_open)):
                destination = Path(tmp) / "download.zip"
                product = module.ProductRow("AT-Mmg", self.ICOS_URL, {"site_id": "AT-Mmg", "download_link": self.ICOS_URL})
                module.default_download(product, destination)
                downloaded_is_zip = zipfile.is_zipfile(destination)

        self.assertEqual(requested[0], (self.ICOS_URL, None, module.DOWNLOAD_TIMEOUT_SECONDS))
        self.assertEqual(requested[1], ("https://data.icos-cp.eu/objects/SR8Y7XJE2CuwVkPh9WO7iXKF", "cpauthToken=secret-token", module.DOWNLOAD_TIMEOUT_SECONDS))
        self.assertTrue(downloaded_is_zip)

    def test_icos_licence_accept_html_is_deleted_and_classified_as_requires_auth(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {}, clear=True):
            tmp_path = Path(tmp)
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [snapshot_row("AT-Mmg", self.ICOS_URL)])
            requested = []

            def fake_open(request, timeout):
                requested.append(request.full_url)
                return FakeUrlopenResponse(b"<html>ICOS Data Licence</html>", "https://data.icos-cp.eu/licence", "text/html")

            with mock.patch.object(module.urllib.request, "build_opener", return_value=FakeOpener(fake_open)):
                summary = module.run_build(
                    snapshot_path,
                    tmp_path / "preview" / "v1",
                    tmp_path / "cache",
                    force=True,
                    log=lambda _message: None,
                )
                cached_tmp_files = list((tmp_path / "cache").glob("**/*.tmp"))
                cached_zip_files = list((tmp_path / "cache").glob("**/*.zip"))

        self.assertEqual(requested, [self.ICOS_URL])
        self.assertEqual([result.site_id for result in summary.requires_icos_license_auth], ["AT-Mmg"])
        self.assertIn("HTML response", summary.requires_icos_license_auth[0].reason)
        self.assertFalse(cached_tmp_files)
        self.assertFalse(cached_zip_files)
        self.assertFalse(summary.has_errors())

    def test_html_icos_cache_is_deleted_and_not_reused_as_zip(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {}, clear=True):
            tmp_path = Path(tmp)
            row = snapshot_row("AT-Mmg", self.ICOS_URL)
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", [row])
            product = module.product_row_from_snapshot(row)
            assert product is not None
            cache_path = module.cache_archive_path(tmp_path / "cache", product, module.compute_fingerprint(product))
            cache_path.parent.mkdir(parents=True, exist_ok=True)
            cache_path.write_text("<html>ICOS licence page</html>", encoding="utf-8")
            logs = []

            def fake_open(request, timeout):
                return FakeUrlopenResponse(b"<html>ICOS licence page</html>", "https://data.icos-cp.eu/licence", "text/html")

            with mock.patch.object(module.urllib.request, "build_opener", return_value=FakeOpener(fake_open)):
                summary = module.run_build(
                    snapshot_path,
                    tmp_path / "preview" / "v1",
                    tmp_path / "cache",
                    force=True,
                    log=logs.append,
                )
                cache_path_exists = cache_path.exists()

        self.assertFalse(cache_path_exists)
        self.assertEqual([result.site_id for result in summary.requires_icos_license_auth], ["AT-Mmg"])
        self.assertTrue(any("not a valid zip" in message for message in logs))

    def test_normal_amf_and_tern_product_download_validates_zip_and_builds(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {}, clear=True):
            tmp_path = Path(tmp)
            rows = [
                snapshot_row("US-Test", "https://example.test/amf-product.zip"),
                {
                    **snapshot_row("AU-Test", "https://example.test/tern-product.zip"),
                    "data_hub": "TERN",
                    "network": "TERN",
                    "source_network": "TERN",
                    "product_source_network": "TERN",
                    "fluxnet_product_name": "TERN_AU-Test_FLUXNET_2020-2021_v1.3_r1.zip",
                },
            ]
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", rows)
            payloads = {
                "US-Test": zip_payload({"AMF_US-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv()}),
                "AU-Test": zip_payload({"TERN_AU-Test_FLUXNET_FLUXMET_MM_2020-2021_v1.3_r1.csv": monthly_csv("2.34")}),
            }

            def fake_urlopen(request, timeout):
                site_id = "AU-Test" if "tern" in request.full_url else "US-Test"
                return FakeUrlopenResponse(payloads[site_id], request.full_url)

            with mock.patch.object(module.urllib.request, "urlopen", fake_urlopen):
                summary = module.run_build(
                    snapshot_path,
                    tmp_path / "preview" / "v1",
                    tmp_path / "cache",
                    force=True,
                    log=lambda _message: None,
                )
                cached_paths_are_zips = [bool(result.cache_path and zipfile.is_zipfile(result.cache_path)) for result in summary.built]

        self.assertEqual([result.site_id for result in summary.built], ["AU-Test", "US-Test"])
        self.assertEqual(cached_paths_are_zips, [True, True])

    def test_summary_grouping_separates_icos_auth_from_non_zip_response(self):
        with TemporaryDirectory() as tmp, mock.patch.dict(module.os.environ, {}, clear=True):
            tmp_path = Path(tmp)
            rows = [
                snapshot_row("AT-Mmg", self.ICOS_URL),
                snapshot_row("US-Bad", "https://example.test/not-a-zip.zip"),
            ]
            snapshot_path = snapshot_json(tmp_path / "snapshot.json", rows)

            def fake_urlopen(request, timeout):
                return FakeUrlopenResponse(b"<html>not a zip</html>", request.full_url, "text/html")

            def fake_open(request, timeout):
                return FakeUrlopenResponse(b"<html>ICOS Data Licence</html>", "https://data.icos-cp.eu/licence", "text/html")

            with mock.patch.object(module.urllib.request, "urlopen", fake_urlopen), mock.patch.object(
                module.urllib.request, "build_opener", return_value=FakeOpener(fake_open)
            ):
                summary = module.run_build(
                    snapshot_path,
                    tmp_path / "preview" / "v1",
                    tmp_path / "cache",
                    force=True,
                    log=lambda _message: None,
                )

        self.assertEqual([result.site_id for result in summary.requires_icos_license_auth], ["AT-Mmg"])
        self.assertEqual([result.site_id for result in summary.non_zip_response], ["US-Bad"])
        self.assertTrue(summary.has_errors())


if __name__ == "__main__":
    unittest.main()

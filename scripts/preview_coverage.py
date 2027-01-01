"""Build or verify the compact daily availability index from staged Shuttle previews."""

import argparse
import json
import math
from datetime import date
from pathlib import Path


def site_coverage(directory: Path, variables: list[str]) -> dict:
    manifest = json.loads((directory / "manifest.json").read_text())
    daily = manifest["resolutions"]["daily"]
    if manifest["siteId"] != directory.name or daily["path"] != "daily.json":
        raise ValueError("incorrect site or daily file")
    metadata = daily["variables"]
    if list(metadata) != variables:
        raise ValueError("inconsistent daily variables")
    product = manifest["product"]
    release = {k: product[k] for k in ("id", "name", "firstYear", "lastYear")}
    if not all(release.values()):
        raise ValueError("incomplete product identity")
    # Missing source column means unknown. An existing column with all nulls
    # in a year with records has zero numeric days.
    columns = [metadata[key].get("sourceColumn") or None for key in variables]
    records = json.loads((directory / "daily.json").read_text())
    if not records or any(v["recordCount"] != len(records) for v in metadata.values()):
        raise ValueError("missing or truncated daily records")
    seen = set()
    years = {}
    for record in records:
        day = date.fromisoformat(record["date"])
        if day.isoformat() != record["date"] or day in seen:
            raise ValueError(f"invalid or duplicate daily date {day}")
        seen.add(day)
        year = str(day.year)
        if year not in years:
            years[year] = [0 if column else None for column in columns]
        counts = years[year]
        for i, key in enumerate(variables):
            value = record[key] if columns[i] else record.get(key)
            if value is None:
                continue
            if (not columns[i] or type(value) not in (int, float)
                    or not math.isfinite(value) or value == -9999):
                raise ValueError(f"invalid {key} on {day}")
            counts[i] += 1

    for i, key in enumerate(variables):
        total = sum(counts[i] or 0 for counts in years.values())
        if total != metadata[key]["nonNullCount"]:
            raise ValueError(f"{key} counts differ from daily manifest")
    return {"product": release, "builtAt": manifest["lastPreviewBuild"],
            "columns": columns, "years": years}


def build_index(root: Path) -> dict:
    sites = {}
    variables = []
    directories = sorted(d for d in (root / "sites").iterdir() if d.is_dir())
    if not directories or {d.name for d in directories} != set(json.loads((root / "manifest.json").read_text())["sites"]):
        raise ValueError("missing sites or inconsistent global manifest")
    for directory in directories:
        try:
            if not variables:
                manifest = json.loads((directory / "manifest.json").read_text())
                variables = list(manifest["resolutions"]["daily"]["variables"])
                if not variables:
                    raise ValueError("no daily variables")
            sites[directory.name] = site_coverage(directory, variables)
        except (ValueError, KeyError, TypeError, OSError) as exc:
            raise ValueError(f"{directory.name}: {exc}") from exc
    return {"schemaVersion": 1, "variables": variables, "sites": sites}


def process(root: Path, check: bool) -> None:
    index = build_index(root)
    path = root / "coverage.json"
    payload = json.dumps(index, separators=(",", ":"), allow_nan=False) + "\n"
    if check:
        if path.read_text() != payload:
            raise ValueError("coverage.json differs from the staged daily previews")
    else:
        path.write_text(payload)
    print(f"{'Verified' if check else 'Built'} coverage for {len(index['sites'])} sites, "
          f"{len(index['variables'])} variables ({len(payload)} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preview-dir", required=True, type=Path)
    parser.add_argument("--check", action="store_true", help="Recompute and compare without writing")
    options = parser.parse_args()
    process(options.preview_dir, options.check)

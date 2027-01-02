# FLUXNET Data Explorer

[**Open the Explorer**](https://www.keenangroup.info/fluxnet-data-explorer/)

Find and access eddy-covariance tower observations of carbon, water, and energy exchange across FLUXNET and regional data sources. The Explorer brings together site metadata, coverage information, download or request links, and lightweight data previews in a searchable table and map.

Use the hosted application without installing software. The Explorer is a discovery and access tool, not a single uniformly processed dataset: the original providers distribute the full data products and define their terms of use.

## Get started

1. **Find sites.** Search by site ID or name, or filter by processing level, source, network, country, vegetation type, record length, and years.
2. **Inspect coverage.** Use the map and table to see where sites are located and which products and years are available.
3. **Preview a site.** For supported Shuttle records, choose **Preview plot**, then select a variable and time resolution.
4. **Access the data.** Use the row's download, command-copy, landing-page, or request action. For multiple sites, select rows or choose **Select all (filtered results)**, then open **Bulk Download Tools**.
5. **Prepare attribution.** Open **Data Policy Tools** for the selected sites to generate citation tables, references, and acknowledgements. Check these against the providers' requirements and fill in any missing metadata.

**Select all (all sites)** includes sites outside your current filters. Table and site-CSV exports contain metadata, not the underlying flux observations.

## Share searches and save selections

- **Copy search link** captures the current search text, filters, year range, minimum length, sort order, known-site overlay and daily availability settings. This includes the selected variable names, threshold, all/any choice, whether filtering is enabled and whether the heatmap is open. The default full year range follows the catalog as it grows.
- **Copy link with … selected** also includes the checked products, even for sites outside the current results. Anyone with the link can read the search and those choices. The Explorer encodes them after `#fx=1` in the URL. It excludes the saved name, AmeriFlux account fields and download URLs. Use the copy buttons again after editing a search.
- **Saved searches & selections** stores a named search with its checked products in this browser on this site. Reuse a name to replace it after confirmation. Browser data removal can erase saves. **Export current view** creates a JSON backup you can share or open on another device using **Open file**. Prefer files for long links that messaging apps may truncate.

Opening a search, save or file replaces the current filters and selection. Save any work you want to keep first. Searches run against the current catalog and preview index, so matches and file versions can change. Selected products are matched by site, provider, product type, policy and access method. Missing or ambiguous matches are reported and skipped. A missing filter option or unavailable required coverage index stops restoration so you can retry. Use the official product identifiers and versions for reproducible analysis.

## Choose a time period

**Product coverage** applies the source, processing level and time requirements to each product separately. A longer BASE record cannot extend a FLUXNET record. For example, to find FLUXNET products spanning 2015 through 2024, select **FLUXNET processed**, set the year sliders, and choose **Every year in selected period**.

- **Any overlap** requires at least one year in the period and applies the minimum to the full product record.
- **Minimum years within selected period** counts only available years inside the period. They can be nonconsecutive.
- **Every year in selected period** requires all years in the period. The minimum slider is disabled.

The table shows the full coverage of matching products and counts each year once per site. Published years do not guarantee complete variables or observations. Preview counts include numeric values that may be gap-filled. Check the release warning if the preview differs from the download.

Selections keep the matching products for downloads and citations even after a filter reset. Reselect a site to use its new matches. **Select all (all sites)** includes all displayed product types across the full catalog.

## Find products by daily variable availability

Open **Variable availability** below the year controls. Choose one or more variables and a minimum percentage. For example, select **GPP_NT_VUT_REF**, **LE** and **P**, set **≥ 90%** and **All in the same year**, then choose **Minimum years within selected period**, 2010–2020 and 8 years. Each qualifying year must meet the threshold separately for each variable. **Any** allows different variables to qualify in different years. The variables need not have values on the same dates. **Any numeric day** requires at least one value.

Availability counts days with a numeric value, including zero and gap-filled estimates, divided by 365 or 366. The denominator includes missing dates and partial years. Percentages use unrounded counts for filtering. This measure cannot establish observation quality or the percentage of directly measured fluxes. Use the official product and its quality flags for that purpose.

- Only matching Shuttle releases with daily preview information can pass a variable filter. Other sources, different releases, missing source columns and years without daily records are **unknown**. A known column with no numeric values in a year containing daily records is **0%**.
- Turn off **Filter results** to inspect gaps without restricting the map or table. Point to a cell, tap it, or use the arrow keys to see counts and source columns. With no variables selected the heatmap shows GPP_NT_VUT_REF and the catalog remains unfiltered by variable.
- **Export coverage CSV** includes all pages of dated products in the current results, one row per displayed variable and published year in the selected period, including years below threshold. It includes the product, source column, preview date, counts, percentage, threshold result and reasons for unknowns. The selection checkboxes in the download table do not limit this export.

## Compare sites

1. Open **Compare sites** below the map. In **Find sites**, type part of a code or name and choose a suggestion with the mouse or arrow keys and Enter. You can also paste codes such as `US-Ne1, US-Ne2` and press **Add sites**. Codes are case-insensitive and can be separated by commas, spaces or line breaks.
2. Compare two to six Shuttle sites that match your filters. Adding a code checks its Shuttle product in the table and keeps any selected BASE products. You can also start with checked rows and use **Add a selected site** for larger selections. Removing a chart line keeps the download and citation selections intact.
3. Choose a variable and resolution. For a short event, choose **Daily**, then drag across the plot in either direction or enter **From** and **To** dates and press **Zoom**. Both endpoints are included. Weekly plots use week start dates. Monthly and annual plots include whole calendar months and years. Click **Earlier** or **Later** to shift the window, or hold either button to keep scrolling. You can also press and hold the plot until the cursor changes, then drag left or right. A quick drag zooms further. **Reset zoom** restores the period set by the year sliders. Zooming leaves your search filters unchanged.
4. Move over the plot or use the **Inspect** slider and arrow keys to read values on the same date. Gaps remain open. An em dash means there is no numeric value on that date.
5. **Mean seasonal cycle** clears the zoom and compares January through December. Each point averages available monthly values for that calendar month within each site's qualifying years. The readout shows how many years contributed. Sites can have different contributing periods.
6. **Download CSV** saves the plotted preview values for the current sites, variable, resolution and visible period. Each row represents one numeric point, ordered by date and site. The file keeps the preview precision, including zeros, and omits gaps and excluded sites. It includes units, source column, period bounds, product ID, preview build time and preview type. Seasonal rows use month names and include the number of contributing years at each site. Preview values may be gap-filled.
7. **Download SVG** exports the visible period. **Copy link with … selected**, named saves and view files preserve the chosen lines, resolution and zoom. Search-only links omit selections and plots. Earlier saves without zoom dates open at the full filtered period.

With daily variable filtering active, the variable menu follows the chosen variables. A plotted year must meet both the filter and the displayed variable's threshold, including in **Any** mode. This screening applies to every plot resolution. Turn off **Filter results** for an unrestricted variable menu and all published years in range. A qualifying year can still contain missing or gap-filled values.

Comparisons skip missing or stale releases and show the largest group of matching units, listing exclusions. Check the source columns and provider metadata before interpreting differences. Use official products for analysis.

## Data sources and coverage

The Explorer combines committed metadata snapshots with live AmeriFlux and FLUXNET2015 availability queries. Source and network labels can overlap; they are not counts of independent datasets.

| Source or product group | What the Explorer includes |
| --- | --- |
| [FLUXNET Shuttle](https://data.fluxnet.org/) | Catalog records distributed through the AmeriFlux, ICOS, and TERN hubs. Shuttle records take precedence where sources overlap. |
| [AmeriFlux](https://ameriflux.lbl.gov/) | Additional CC-BY-4.0 FLUXNET products and BASE-BADM observations under CC-BY-4.0 or explicitly labeled Legacy policies. |
| FLUXNET2015 | Additional records obtained through the AmeriFlux-hosted availability API when not superseded by higher-priority sources. |
| ICOS direct | Supplemental FLUXNET and ETC archive records discovered through ICOS metadata. |
| JapanFlux2024 | Records from the ADS archive, with validated direct links or landing-page fallbacks. |
| EFD | Curated records from public site and policy pages; access is request-based and may require login, PI approval, or direct contact. |

**Processing matters.** The **Processing Level** filter distinguishes ONEFlux-derived FLUXNET coverage from other processed products. AmeriFlux BASE observations and JapanFlux2024 are not interchangeable with ONEFlux-derived products. A site may show both FLUXNET and BASE products when their coverage differs; compare the product-specific years before choosing data.

The **Show all known sites** map layer includes sites for which the Explorer has not identified shared data. A map marker is not a guarantee of downloadable observations, and absence from the Explorer does not establish that a site has no data.

## Downloading data

Individual row actions depend on the source. Some open a provider-hosted archive; others copy an AmeriFlux command to run locally, open a landing page, or start a provider's request workflow. ICOS downloads may require interactive license acceptance.

For a multi-site selection, download the self-contained `download_fluxnet_selected.sh` from **Bulk Download Tools**, review it, and run:

```bash
bash download_fluxnet_selected.sh
```

The script handles direct links and AmeriFlux API-backed products. It requires Bash, curl, standard Unix command-line utilities, and either `jq` or `python3` for AmeriFlux response parsing. FLUXNET2015 requests also need `base64` or `python3`. AmeriFlux username/email overrides are available in the tools; access remains subject to the provider's requirements.

By default, data are saved under `fluxnet_selected_downloads/siteData/` beside the script, with logs under `fluxnet_selected_downloads/logs/`. Review the logs for failures. Landing-page-only and request-only records are not downloaded automatically. The **Advanced files** section provides source-specific manifests, links, site lists, and helper scripts for custom workflows.

Year filters help select sites; they do not trim the contents of downloaded provider products.

## Previews, updates, and limitations

The individual preview drawer shows one site and variable at a time, with monthly, weekly, daily, and annual resolutions where artifacts are available. Variables include carbon fluxes, energy fluxes, and meteorological observations; unavailable variables are disabled. Previews load precomputed subsets, not full archives. Download the official product for analysis, quality assessment, and citation.

Catalog snapshots are scheduled for daily refresh. The application also queries live availability, with cached or committed-data fallbacks when sources are unavailable. Coverage and access links can therefore change, and a successful catalog refresh does not guarantee that every upstream service or download is available.

The application distinguishes:

- **Explorer refreshed:** when snapshot refresh activity last succeeded.
- **New data last added:** when recorded availability changed, including product coverage or access links—not necessarily when new observations were collected.

Preview artifacts and the broader known-sites inventory are maintained separately. Check the preview's own build date; it may lag the catalog. Versioned software releases do not freeze the continuously updated hosted application or upstream data.

## Data use, citation, and license

Follow the original providers' data-use policies and cite the datasets, site teams, networks, and product DOIs applicable to your analysis. **Data Policy Tools** help prepare those materials but do not replace checking them. AmeriFlux Legacy-policy BASE products remain explicitly labeled in the Explorer and generated download helpers.

To cite the Explorer software:

> Keenan TF. 2026. FLUXNET Data Explorer (v1.0.0). Zenodo. [doi:10.5281/zenodo.20331228](https://doi.org/10.5281/zenodo.20331228).

See [CITATION.cff](CITATION.cff) and the [software releases](https://github.com/trevorkeenan/fluxnet-data-explorer/releases). Cite the version actually used when reproducibility requires an exact software release; the citation above identifies v1.0.0, not every subsequent update to the live application.

The Explorer's software code and original documentation are licensed under [Apache-2.0](LICENSE). This does not relicense third-party data, metadata, APIs, download URLs, logos, or trademarks. Use of the Explorer does not imply endorsement by UC Berkeley, the Keenan Lab, FLUXNET, AmeriFlux, ICOS, JapanFlux, AsiaFlux, EFD, or other data providers.

## Run locally and contribute

Clone or download this repository. From its root, serve the static files with Python 3:

```bash
python3 -m http.server 8000 --bind 127.0.0.1
```

Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/). No application build step is required. External availability services, map tiles, and CDN-hosted libraries still require network access.

Local previews use small **synthetic fixtures** for `US-Ha1` and `CA-DBB`, not the production preview collection. They are development examples, not scientific data.

See the [maintainer guide](MAINTAINING.md) for repository structure, test setup, snapshot refreshes, preview builds, deployment, and release procedures. Report problems or suggest improvements through [GitHub issues](https://github.com/trevorkeenan/fluxnet-data-explorer/issues).

## Contact and acknowledgements

For questions, suggestions, or missing sites, contact Trevor F. Keenan at [trevorkeenan@berkeley.edu](mailto:trevorkeenan@berkeley.edu).

The Explorer depends on observations contributed by site teams and the work of participating networks and data providers. Funding for the FLUXNET Data Explorer was provided by the NSF AccelNet program.

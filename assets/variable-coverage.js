// Daily preview availability. All percentages use full calendar years.
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FluxnetCoverage = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  function days(year) {
    return new Date(Date.UTC(year, 1, 29)).getUTCMonth() === 1 ? 366 : 365;
  }

  function validate(index, variables) {
    if (!index || index.schemaVersion !== 1 || !index.sites || !Object.keys(index.sites).length ||
        JSON.stringify(index.variables) !== JSON.stringify(variables)) throw Error("Invalid coverage index");
    for (const entry of Object.values(index.sites)) {
      if (!entry.product.id || !entry.product.name || !entry.builtAt ||
          !Number.isInteger(+entry.product.firstYear) || !Number.isInteger(+entry.product.lastYear) ||
          !Array.isArray(entry.columns) || entry.columns.length !== variables.length ||
          !Object.keys(entry.years).length) throw Error("Invalid release");
      for (const [year, counts] of Object.entries(entry.years)) {
        if (!/^\d{4}$/.test(year) || !Array.isArray(counts) || counts.length !== variables.length ||
            counts.some((n, i) => entry.columns[i] ? !Number.isInteger(n) || n < 0 || n > days(+year) : n !== null)) {
          throw Error("Invalid daily counts");
        }
      }
    }
    return index;
  }

  function release(index, row, product) {
    if (!index || product.source_origin !== "shuttle") return null;
    const entry = index.sites[row.site_id];
    if (!entry) return null;
    const p = entry.product;
    return p.name === row.fluxnet_product_name && p.id === row.product_id &&
      +p.firstYear === +(product.firstYear || product.first_year) &&
      +p.lastYear === +(product.lastYear || product.last_year) ? entry : null;
  }

  function passes(count, year, threshold) {
    return count > 0 && count * 100 >= threshold * days(year);
  }

  function qualifyingYears(entry, intervals, filter) {
    if (!entry) return [];
    return Object.keys(entry.years).map(Number).filter(year => {
      if (!intervals.some(r => year >= r.start && year <= r.end)) return false;
      const meets = i => passes(entry.years[year][i], year, filter.threshold);
      return filter.any ? filter.indices.some(meets) : filter.indices.every(meets);
    });
  }

  function cell(record, i, year) {
    const entry = record.entry;
    if (!record.years.includes(year)) return { status: "outside product", count: null };
    if (!entry) return { status: record.reason, count: null };
    if (!entry.columns[i]) return { status: "no source column", count: null };
    if (!entry.years[year]) return { status: "no daily records", count: null };
    const count = entry.years[year][i];
    return { status: "indexed", count, percent: count * 100 / days(year) };
  }

  function csv(records, indices, variables, threshold, escape) {
    const lines = ["site_id,source,product,product_id,preview_built_at,variable,source_column,year,numeric_days,calendar_days,availability_percent,status,reason,meets_threshold,threshold_percent"];
    for (const record of records) {
      const { row, product, entry } = record;
      for (const i of indices) {
        for (const year of record.years) {
          const c = cell(record, i, year);
          const known = c.count !== null;
          const shuttle = product.source_origin === "shuttle";
          lines.push([row.site_id, product.source_origin,
            shuttle ? row.fluxnet_product_name : product.apiDataProduct || product.source_label,
            shuttle ? row.product_id : product.citationDoi, entry && entry.builtAt,
            variables[i], entry && entry.columns[i], year, c.count, days(year),
            known ? c.percent.toFixed(4) : "", known ? "known" : "unknown", known ? "" : c.status,
            known ? passes(c.count, year, threshold) : "", threshold].map(escape).join(","));
        }
      }
    }
    return lines.join("\r\n") + "\r\n";
  }

  const markup = `
    <summary>Variable availability <span>Daily heatmap &amp; CSV</span> <strong></strong></summary>
    <div class="vc-body">
      <p>Daily Shuttle previews · Numeric days divided by 365 or 366, including gap-filled values. Use source quality flags to assess observational coverage.</p>
      <div class="vc-status" role="status"></div>
      <button class="vc-retry" type="button" hidden>Retry</button>
      <div class="vc-ready" hidden>
        <fieldset><legend>Variables</legend><div class="vc-choices"></div></fieldset>
        <div class="vc-bar">
          <label>Minimum per year <select class="vc-min">
            <option value="0">Any numeric day</option>
            ${[50, 75, 90, 95, 100].map(n => '<option value="' + n + '">≥ ' + n + '%</option>').join("")}
          </select></label>
          <label>Require <select class="vc-match"><option value="all">All in the same year</option><option value="any">Any in each year</option></select></label>
          <label><input class="vc-filter" type="checkbox" checked> Filter results</label>
          <button type="button" class="vc-clear">Clear variables</button>
        </div>
        <p class="vc-help">Pick variables to filter the map and table. The year controls above count qualifying years. Uncheck Filter results to inspect gaps and unknowns.</p>
        <div class="vc-bar">
          <b class="vc-count" role="status"></b>
          <button class="vc-prev" type="button">Previous</button>
          <button class="vc-next" type="button">Next</button>
          <button class="vc-csv" type="button">Export coverage CSV</button>
        </div>
        <div class="vc-legend"><span class="vc-high">≥90%</span><span class="vc-mid">50–&lt;90%</span><span class="vc-low">&lt;50%</span>
          <span class="vc-unknown">? Unknown</span><span>— Outside product</span></div>
        <div class="vc-grid" role="region" aria-label="Daily availability by site and year" tabindex="0"></div>
        <div class="vc-detail" role="status"></div>
        <p>CSV includes all pages and published years in the selected period. Unknown covers other sources, missing columns or years and unmatched releases. Unknowns cannot satisfy a requirement.</p>
      </div>
    </div>`;

  function mount(panel, options) {
    const { variables, escapeHtml, intervals } = options;
    panel.innerHTML = markup;
    const get = selector => panel.querySelector(selector);
    const choices = get(".vc-choices");
    const minimum = get(".vc-min");
    const match = get(".vc-match");
    const enabled = get(".vc-filter");
    const grid = get(".vc-grid");
    const detail = get(".vc-detail");
    let index, pending, page = 0, records = [], indices = [], previousRows;
    let filter = null;
    const pageSize = 10;

    function reset() {
      choices.querySelectorAll("input").forEach(input => { input.checked = false; });
      minimum.value = "0";
      match.value = "all";
      enabled.checked = true;
      indices = [];
      filter = null;
      page = 0;
      get("strong").textContent = "";
    }

    function update(notify = true) {
      indices = Array.from(choices.querySelectorAll("input:checked"), el => +el.value);
      filter = indices.length && enabled.checked ? { index, indices, threshold: +minimum.value, any: match.value === "any" } : null;
      get("strong").textContent = filter ?
        "Filtering · " + (filter.any ? "any of " : "all ") + indices.length + " selected · " +
        (filter.threshold ? "≥" + filter.threshold + "%" : "any numeric day") : "";
      page = 0;
      if (notify) options.changed();
    }

    function snapshot() {
      return {
        variable: indices.map(i => variables[i]), threshold: minimum.value,
        match: match.value, filter: enabled.checked ? "1" : "0", heatmap: panel.open ? "1" : "0"
      };
    }

    function restore(view) {
      choices.querySelectorAll("input").forEach(input => {
        input.checked = view.variable.includes(variables[+input.value]);
      });
      minimum.value = view.threshold;
      match.value = view.match;
      enabled.checked = view.filter === "1";
      panel.open = view.heatmap === "1";
      update(false);
    }

    function load() {
      if (index) return Promise.resolve(true);
      if (!pending) pending = fetchIndex().finally(() => { pending = null; });
      return pending;
    }

    async function fetchIndex() {
      get(".vc-retry").hidden = true;
      get(".vc-status").textContent = "Loading daily availability…";
      try {
        const response = await fetch(options.url, {
          cache: "no-cache", signal: window.AbortSignal?.timeout?.(30000)
        });
        if (!response.ok) throw Error("Unavailable");
        index = validate(await response.json(), variables);
      } catch {
        get(".vc-status").textContent = "Daily coverage is unavailable. The catalog and its other filters still work.";
        get(".vc-retry").hidden = false;
        return false;
      }
      get(".vc-status").textContent = index.synthetic ? "Synthetic example counts for local testing only." : "";
      choices.innerHTML = variables.map((key, i) =>
        '<label title="' + escapeHtml(options.description(key)) + '"><input type="checkbox" value="' + i + '"> ' + key + '</label>'
      ).join("");
      get(".vc-ready").hidden = false;
      options.refresh();
      return true;
    }

    function render(rows, range) {
      if (!panel.open || !index) return;
      if (previousRows !== rows) page = 0;
      previousRows = rows;
      records = [];
      for (const row of rows) {
        const products = row.surfacedProducts && row.surfacedProducts.length ? row.surfacedProducts : [row];
        for (const product of products) {
          const years = [];
          for (const { start, end } of intervals(product)) {
            for (let y = Math.max(start, range.start); y <= Math.min(end, range.end); y++) years.push(y);
          }
          if (!years.length) continue;
          const entry = release(index, row, product);
          const reason = product.source_origin !== "shuttle" ? "outside Shuttle" :
            index.sites[row.site_id] ? "different release" : "no daily preview";
          records.push({ row, product, years, entry, reason });
        }
      }
      records.sort((a, b) => Number(!!b.entry) - Number(!!a.entry));
      draw();
    }

    function displayedVariables() {
      return indices.length ? indices : [0];
    }

    function draw() {
      const offset = page * pageSize;
      const visible = records.slice(offset, offset + pageSize);
      const display = displayedVariables();
      const years = visible.flatMap(r => r.years);
      minimum.disabled = !indices.length;
      match.disabled = indices.length < 2;
      get(".vc-prev").disabled = !page;
      get(".vc-next").disabled = offset + pageSize >= records.length;
      get(".vc-csv").disabled = !records.length;
      get(".vc-count").textContent = (records.length ?
        (offset + 1) + "–" + (offset + visible.length) + " of " + records.length + " products" :
        "No matching dated products") + (indices.length ? "" : " · " + variables[0] + " shown by default");
      detail.textContent = records.length ? "Point to or select a cell for daily counts. Use arrow keys to move." : "";
      if (!visible.length) { grid.innerHTML = ""; return; }
      const first = Math.min(...years), last = Math.max(...years);
      let html = '<table aria-label="Daily availability (%)"><thead><tr><th scope="col">Site / variable</th>';
      for (let year = first; year <= last; year++) html += '<th scope="col">' + year + '</th>';
      html += "</tr></thead><tbody>";
      let initial = true;
      for (const r of visible) {
        for (const i of display) {
          const name = r.row.site_id + " · " + variables[i];
          const source = r.product.source_origin === "shuttle" ? "" : " · " + (r.product.apiDataProduct || r.product.source_label || r.product.source_origin);
          html += '<tr><th scope="row">' + escapeHtml(name + source) + '</th>';
          for (let year = first; year <= last; year++) {
            const c = cell(r, i, year);
            const known = c.count !== null;
            const outside = c.status === "outside product";
            const tone = known ? (c.percent >= 90 ? "high" : c.percent >= 50 ? "mid" : "low") : outside ? "outside" : "unknown";
            const label = known ? c.percent.toFixed(1).replace(/\.0$/, "") + "%" : outside ? "—" : "?";
            const info = name + source + " · " + year + " · " + (known ?
              c.count + "/" + days(year) + " numeric days (" + label + ") · " + r.entry.columns[i] :
              (outside ? "Outside product" : "Unknown · " + c.status));
            html += '<td><button type="button" class="vc-' + tone + '" tabindex="' + (initial ? 0 : -1) +
              '" aria-label="' + escapeHtml(info) + '">' + label + '</button></td>';
            initial = false;
          }
          html += "</tr>";
        }
      }
      grid.innerHTML = html + "</tbody></table>";
      grid.scrollTop = 0;
      grid.scrollLeft = 0;
    }

    function inspect(event) {
      const button = event.target.closest("button");
      if (!button) return;
      detail.textContent = button.getAttribute("aria-label");
      if (event.type === "mouseover") return;
      const old = grid.querySelector("button[tabindex='0']");
      if (old) old.tabIndex = -1;
      button.tabIndex = 0;
    }
    for (const type of ["mouseover", "focusin", "click"]) grid.addEventListener(type, inspect);
    grid.addEventListener("keydown", event => {
      const cell = event.target.closest("td");
      if (!cell || !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) return;
      event.preventDefault();
      const row = cell.parentElement;
      const next = event.key === "ArrowUp" ? row.previousElementSibling?.cells[cell.cellIndex] :
        event.key === "ArrowDown" ? row.nextElementSibling?.cells[cell.cellIndex] :
        event.key === "ArrowRight" ? cell.nextElementSibling : cell.previousElementSibling;
      next?.querySelector("button")?.focus();
    });
    panel.addEventListener("toggle", () => {
      if (panel.open) index ? options.refresh() : load();
    });
    get(".vc-retry").onclick = load;
    panel.addEventListener("change", () => update());
    get(".vc-clear").onclick = () => { reset(); options.changed(); };
    get(".vc-prev").onclick = () => { page--; draw(); };
    get(".vc-next").onclick = () => { page++; draw(); };
    get(".vc-csv").onclick = () => options.download(csv(
      records, displayedVariables(), variables, +minimum.value, options.csvEscape
    ), index.synthetic);
    return { render, reset, load, snapshot, restore, get filter() { return filter; } };
  }

  return { validate, release, qualifyingYears, passes, cell, csv, mount };
});

/* Shared-axis comparisons of selected Shuttle previews. */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory(require("./variable-coverage.js"));
  else root.FluxnetComparison = factory(root.FluxnetCoverage);
})(typeof self !== "undefined" ? self : this, function (coverage) {
  "use strict";

  const colors = ["#00766a", "#bb5010", "#395abd", "#993b85", "#776008", "#287897"];
  const modes = { monthly: "Monthly", seasonal: "Mean seasonal cycle", annual: "Annual", weekly: "Weekly", daily: "Daily" };
  const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
  const number = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 5 });

  function shuttle(row) {
    return (row.surfacedProducts?.length ? row.surfacedProducts : [row]).find(p => p.source_origin === "shuttle");
  }

  function candidates(selected, filtered) {
    const matches = new Map(filtered.map(row => [row._selection_key, row]));
    const sites = new Map();
    for (const choice of selected) {
      const row = matches.get(choice._selection_key);
      if (row && shuttle(choice) && shuttle(row)) sites.set(row.site_id, row);
    }
    return Array.from(sites.values()).sort((a, b) => a.site_id.localeCompare(b.site_id));
  }

  function eligibleYears(row, intervals, filter, variable, start, end) {
    const years = new Set();
    if (filter) {
      const entry = coverage.release(filter.index, row, shuttle(row));
      const i = filter.index.variables.indexOf(variable);
      // In "any" mode another variable can qualify the product, but cannot
      // qualify this variable's line for that year.
      const allowed = coverage.qualifyingYears(entry, intervals, filter);
      for (const year of allowed) {
        if (year >= start && year <= end && coverage.passes(entry.years[year][i], year, filter.threshold)) years.add(year);
      }
    } else {
      for (const r of intervals) {
        for (let y = Math.max(r.start, start); y <= Math.min(r.end, end); y++) years.add(y);
      }
    }
    return years;
  }

  function pointsFor(records, years, mode) {
    const points = new Map();
    const seen = new Set();
    for (const { date, value } of records) {
      const year = +date.slice(0, 4);
      if (!years.has(year)) continue;
      const iso = date.length === 7 ? date + "-01" : date;
      const time = Date.parse(iso + "T00:00:00Z");
      if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 10) !== iso || seen.has(time)) {
        throw Error("invalid or duplicate preview dates");
      }
      seen.add(time);
      if (!Number.isFinite(value)) continue;
      if (mode === "seasonal") {
        const month = +iso.slice(5, 7) - 1;
        const bin = points.get(month) || { value: 0, count: 0 };
        bin.value += value;
        bin.count++;
        points.set(month, bin);
      } else {
        points.set(time, { value });
      }
    }
    if (mode === "seasonal") for (const bin of points.values()) bin.value /= bin.count;
    return new Map([...points].sort(([a], [b]) => a - b));
  }

  function consecutive(a, b, mode) {
    if (mode === "seasonal") return b === a + 1;
    const delta = (b - a) / 86400000;
    // FLUXMET uses 52 weeks with an extended final week.
    if (mode === "weekly") return delta === 7 || (delta <= 9 && delta > 7 &&
      new Date(a).getUTCFullYear() !== new Date(b).getUTCFullYear());
    if (mode === "daily") return delta === 1;
    if (mode === "annual") return delta === 365 || delta === 366;
    return delta >= 28 && delta <= 31;
  }

  function label(t, mode) {
    return mode === "seasonal" ? months[t] :
      new Date(t).toISOString().slice(0, mode === "annual" ? 4 : mode === "monthly" ? 7 : 10);
  }

  async function fetchLine(client, row, years, variable, mode) {
    if (!years.size) throw Error("no qualifying years for " + variable);
    const resolution = mode === "seasonal" ? "monthly" : mode;
    const manifest = await client.loadSiteManifest(row.site_id);
    const p = manifest.product, current = shuttle(row);
    if (manifest.siteId !== row.site_id || !p || !p.id || !p.name || p.id !== row.product_id ||
        p.name !== row.fluxnet_product_name || +p.firstYear !== +current.first_year || +p.lastYear !== +current.last_year) {
      throw Error("preview release differs from the catalog");
    }
    const meta = manifest.resolutions[resolution]?.variables[variable];
    if (!meta || meta.available === false) throw Error(variable + " unavailable at " + resolution + " resolution");
    if (!meta.unit?.trim() || /unavailable|unknown/i.test(meta.unit)) throw Error("unknown unit");
    const result = await client.loadSeries(row.site_id, resolution, variable);
    const points = pointsFor(result.records, years, mode);
    if (!points.size) throw Error("no numeric values in qualifying years");
    return { id: row.site_id, unit: result.variableMeta.unit, points, source: meta.sourceColumn || variable,
      productId: p.id, builtAt: manifest.lastPreviewBuild, synthetic: /synthetic/i.test(manifest.productLabel) };
  }

  // Use the same date order and numeric points as the chart inspector. Missing
  // values have no point and no row. Keep full precision, including zeroes.
  function csv({ lines, variable, mode, periodStart, periodEnd }, dates, escape) {
    const rows = ["date,site_id,variable,resolution,value,unit,source_column,contributing_years,period_start,period_end,product_id,preview_built_at,preview_type"];
    // Guard spreadsheet formula prefixes in metadata only. Negative values stay numeric.
    const text = value => escape(/^\s*[=+@-]/.test(value) ? "'" + value : value);
    const columns = lines.map(line => ({
      points: line.points,
      site: text(line.id),
      units: [line.unit, line.source].map(text),
      provenance: [periodStart, periodEnd, line.productId, line.builtAt,
        line.synthetic ? "synthetic" : "shuttle"].map(text)
    }));
    for (const t of dates) {
      const date = label(t, mode);
      for (const line of columns) {
        const point = line.points.get(t);
        if (!point) continue;
        rows.push([date, line.site, variable, mode, point.value, ...line.units,
          point.count ?? "", ...line.provenance].join(","));
      }
    }
    return rows.join("\r\n") + "\r\n";
  }

  function groupResults(results, rows) {
    const lines = [], warnings = [];
    const groups = new Map();
    for (const result of results) {
      if (result.status !== "fulfilled") continue;
      const unit = result.value.unit;
      groups.set(unit, (groups.get(unit) || 0) + 1);
    }
    const common = [...groups.keys()].sort((a, b) => groups.get(b) - groups.get(a))[0];
    results.forEach((result, i) => {
      const id = rows[i].site_id;
      if (result.status === "rejected") warnings.push(id + " · " + (result.reason?.message || "unavailable"));
      else if (common !== result.value.unit) {
        warnings.push(id + " · incompatible units (" + result.value.unit + ")");
      } else lines.push({ ...result.value, color: colors[i] });
    });
    return { lines, warnings };
  }

  const day = 86400000;
  const iso = time => new Date(time).toISOString().slice(0, 10);

  // Monthly and annual records are stamped on the first day of their period.
  function dateWindow(start, end, mode) {
    const from = new Date(start);
    if (mode === "monthly") from.setUTCDate(1);
    if (mode === "annual") from.setUTCMonth(0, 1);
    const to = new Date(end);
    if (mode === "monthly") to.setUTCMonth(to.getUTCMonth() + 1, 0);
    if (mode === "annual") to.setUTCMonth(11, 31);
    return [+from, +to];
  }

  // Shift monthly and annual views in calendar units so crossing February
  // or a leap year never changes how many periods fit in the window.
  function panWindow(range, mode, dates) {
    const index = time => {
      const d = new Date(time);
      if (mode === "annual") return d.getUTCFullYear();
      if (mode === "monthly") return d.getUTCFullYear() * 12 + d.getUTCMonth();
      return time / day;
    };
    const time = i => mode === "annual" ? Date.UTC(i, 0, 1) :
      mode === "monthly" ? Date.UTC(Math.floor(i / 12), i % 12, 1) : i * day;
    const [first, last] = range.map(index);
    const min = index(dates[0]) - first;
    const max = index(dates[dates.length - 1]) - last;
    const unit = mode === "weekly" ? 7 : 1;
    const step = unit * Math.max(1, Math.round((last - first + 1) / (10 * unit)));
    function shift(delta) {
      const offset = Math.max(Math.min(min, 0), Math.min(Math.max(max, 0), delta));
      if (!offset) return range;
      return dateWindow(time(first + offset), time(last + offset), mode);
    }
    return { shift, step, unit, span: Math.max(unit, last - first), earlier: min < 0, later: max > 0 };
  }

  function zoomLines(lines, bounds) {
    if (!bounds) return lines;
    return lines.map(line => {
      const points = new Map();
      for (const [time, point] of line.points) {
        if (time > bounds[1]) break; // pointsFor sorts each series chronologically.
        if (time >= bounds[0]) points.set(time, point);
      }
      return { ...line, points };
    });
  }

  function geometry(lines, mode, width, bounds) {
    const times = new Set();
    let low = Infinity, high = -Infinity;
    for (const line of lines) {
      for (const [t, point] of line.points) {
        times.add(t);
        low = Math.min(low, point.value);
        high = Math.max(high, point.value);
      }
    }
    const dates = mode === "seasonal" ? months.map((_, i) => i) : Array.from(times).sort((a, b) => a - b);
    const left = 72, right = width - 18, top = 62, bottom = 314;
    const [start, end] = bounds || [dates[0], dates[dates.length - 1]];
    const pad = (high - low || Math.abs(high) || 1) * 0.07;
    const rough = (high - low + pad * 2) / 7;
    const scale = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].find(n => n * scale >= rough) * scale;
    low -= pad;
    high += pad;
    const x = t => start === end ? (left + right) / 2 : left + (right - left) * (t - start) / (end - start);
    const y = v => bottom - (bottom - top) * (v - low) / (high - low);
    const timeAt = pos => start + Math.round((end - start) / day *
      Math.max(0, Math.min(1, (pos - left) / (right - left)))) * day;
    return { dates, left, right, top, bottom, low, high, step, x, y, width, timeAt };
  }

  function trace(points, mode, x, y, color) {
    const path = [], dots = [];
    let previous, last, length = 0;
    function finish() {
      if (length === 1) dots.push('<circle cx="' + last[0] + '" cy="' + last[1] + '" r="3" fill="' + color + '"/>');
    }
    for (const [time, point] of points) {
      if (length && !consecutive(previous, time, mode)) { finish(); length = 0; }
      last = [x(time).toFixed(2), y(point.value).toFixed(2)];
      path.push((length ? "L" : "M") + last.join(" "));
      previous = time;
      length++;
    }
    finish();
    return '<path d="' + path.join("") + '" fill="none" stroke="' + color +
      '" stroke-width="' + (points.size > 900 ? 1.15 : 2.1) + '" stroke-linejoin="round"/>' + dots.join("");
  }

  function svg(model, g, escape) {
    const { lines, mode, title, note } = model;
    const { width, dates, left, right, top, bottom, low, high, x, y } = g;
    const cols = Math.max(1, Math.floor((width - 24) / 115));
    const height = 382 + 23 * Math.ceil(lines.length / cols);
    const parts = [
      '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
        '" viewBox="0 0 ' + width + ' ' + height + '" role="img" aria-label="' + escape(title) +
        '" font-family="system-ui,sans-serif" font-size="12" fill="#33495e">',
      '<title>' + escape(title) + '</title><desc>' + escape(note) + '</desc>',
      '<rect width="100%" height="100%" fill="white"/>',
      '<text x="14" y="23" font-weight="600" font-size="14">' + escape(title) + '</text>',
      '<text x="14" y="43">' + escape(note) + '</text>'
    ];
    for (let i = Math.ceil(low / g.step); i <= Math.floor(high / g.step); i++) {
      const v = i === 0 ? 0 : i * g.step;
      parts.push('<path d="M' + left + ' ' + y(v) + 'H' + right + '" stroke="#dce5ed"/>',
        '<text x="' + (left - 8) + '" y="' + (y(v) + 4) + '" text-anchor="end">' +
        number.format(v) + '</text>');
    }
    if (low < 0 && high > 0) parts.push('<path d="M' + left + ' ' + y(0) + 'H' + right + '" stroke="#8c9faf" stroke-dasharray="4 3"/>');
    let lastTick = -Infinity;
    const final = dates[dates.length - 1];
    const byYear = mode !== "seasonal" && final - dates[0] > 2 * 365 * 86400000;
    const ticks = [];
    if (byYear) {
      for (let year = new Date(dates[0]).getUTCFullYear(); year <= new Date(final).getUTCFullYear(); year++) {
        const t = Date.UTC(year, 0, 1);
        if (t >= dates[0]) ticks.push(t);
      }
    }
    const spacing = byYear ? 43 : mode === "seasonal" ? 36 : mode === "annual" ? 48 : mode === "monthly" ? 74 : 96;
    for (const t of byYear ? ticks : dates) {
      const pos = x(t);
      if (pos - lastTick < spacing || (!byYear && t !== final && t !== dates[0] && right - pos < spacing)) continue;
      const anchor = byYear ? "middle" : t === final ? "end" : t === dates[0] ? "start" : "middle";
      parts.push('<text x="' + pos + '" y="336" text-anchor="' + anchor + '">' + label(t, byYear ? "annual" : mode) + '</text>');
      lastTick = pos + (anchor === "start" ? 12 : 0);
    }
    lines.forEach((line, i) => {
      const lx = 16 + (i % cols) * 115, ly = 358 + Math.floor(i / cols) * 23;
      parts.push(trace(line.points, mode, x, y, line.color),
        '<path d="M' + lx + ' ' + ly + 'h20" stroke="' + line.color + '" stroke-width="3"/>',
        '<text x="' + (lx + 26) + '" y="' + (ly + 4) + '">' + escape(line.id) + '</text>');
    });
    parts.push('<text x="14" y="' + (height - 10) + '" fill="#566d81" font-size="11">' +
      (lines.some(line => line.synthetic) ? "Synthetic examples only" : "FLUXNET Shuttle previews · May include gap-filled values") + '</text></svg>');
    return parts.join("");
  }

  function closest(dates, x, target) {
    let lo = 0, hi = dates.length - 1;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (x(dates[mid]) < target) lo = mid + 1;
      else hi = mid;
    }
    return lo && target - x(dates[lo - 1]) < x(dates[lo]) - target ? lo - 1 : lo;
  }

  function lookupSites(rows, text) {
    const query = text.trim().toLowerCase();
    if (!query) return [];
    const rank = row => {
      const code = row.site_id.toLowerCase();
      if (code === query) return 0;
      if (code.startsWith(query)) return 1;
      if (code.includes(query)) return 2;
      return (row.site_name || "").toLowerCase().includes(query) ? 3 : 4;
    };
    return rows.filter(row => shuttle(row) && rank(row) < 4)
      .sort((a, b) => rank(a) - rank(b) || a.site_id.localeCompare(b.site_id)).slice(0, 8);
  }

  function mountPicker(panel, explorer, addSites) {
    const input = panel.querySelector(".sc-search");
    const results = panel.querySelector(".sc-suggestions");
    const feedback = panel.querySelector(".sc-feedback");
    const optionId = "sc-options-" + Array.from(document.querySelectorAll(".sc-panel")).indexOf(panel);
    results.id = optionId;
    input.id = optionId + "-input";
    panel.querySelector(".sc-picker label").htmlFor = input.id;
    input.setAttribute("aria-controls", optionId);
    let matches = [], cursor = -1;
    function close() {
      cursor = -1;
      results.hidden = true;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    }
    function highlight(i) {
      cursor = i;
      Array.from(results.children).forEach((item, n) => item.setAttribute("aria-selected", String(n === i)));
      input.setAttribute("aria-activedescendant", results.children[i].id);
      results.children[i].scrollIntoView({ block: "nearest" });
    }
    function suggest() {
      close();
      feedback.textContent = "";
      matches = lookupSites(explorer.state.filteredRows, input.value);
      if (!matches.length) return;
      results.replaceChildren(...matches.map((row, i) => {
        const item = document.createElement("div");
        item.id = optionId + "-" + i;
        item.setAttribute("role", "option");
        item.dataset.index = i;
        item.textContent = row.site_id + " · " + (row.site_name || row.data_hub);
        return item;
      }));
      results.hidden = false;
      input.setAttribute("aria-expanded", "true");
    }
    function submit(row) {
      close();
      const codes = row ? [row.site_id] : input.value.trim().split(/[\s,;]+/).filter(Boolean);
      if (!codes.length) { input.focus(); return; }
      const remaining = addSites(codes);
      input.value = remaining.codes.join(", ");
      input.focus({ preventScroll: true });
      close();
      feedback.textContent = remaining.message;
    }
    input.oninput = suggest;
    input.onfocus = () => { if (input.value) suggest(); };
    input.onblur = close;
    input.onkeydown = event => {
      if (event.isComposing) return;
      if (event.key === "Escape") close();
      if (event.key === "Enter") {
        event.preventDefault();
        submit(matches[cursor]);
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        if (results.hidden) suggest();
        if (!matches.length) return;
        const next = event.key === "ArrowDown" ? cursor + 1 : cursor < 0 ? matches.length - 1 : cursor - 1;
        highlight((next + matches.length) % matches.length);
      }
    };
    input.onpaste = event => {
      const text = event.clipboardData?.getData("text");
      if (!text || !/[\r\n]/.test(text)) return;
      event.preventDefault();
      input.setRangeText(text.trim().replace(/[\r\n]+/g, ", "), input.selectionStart, input.selectionEnd, "end");
      suggest();
    };
    results.onmousedown = event => event.preventDefault();
    results.onclick = event => {
      if (event.target.dataset.index != null) submit(matches[+event.target.dataset.index]);
    };
    panel.querySelector(".sc-submit").onclick = () => submit();
    return () => { close(); input.value = ""; feedback.textContent = ""; };
  }

  const markup = `
    <summary class="shuttle-explorer__bulk-summary">Compare sites <span class="sc-count shuttle-explorer__bulk-summary-count"></span></summary>
    <div class="shuttle-explorer__bulk-body">
      <div class="sc-controls sc-picker">
        <label>Find sites</label>
        <div class="sc-entry">
          <input class="sc-search" type="text" role="combobox" aria-label="Find sites by code or name"
            aria-autocomplete="list" aria-expanded="false" autocomplete="off" autocapitalize="off" spellcheck="false"
            placeholder="Site name or codes, e.g. US-Ha1, US-MMS">
          <div class="sc-suggestions" role="listbox" aria-label="Matching Shuttle sites" hidden></div>
        </div>
        <button type="button" class="sc-submit">Add sites</button>
      </div>
      <div class="sc-feedback" role="status"></div>
      <p class="sc-scope"></p>
      <div class="sc-controls">
        <label>Variable <select class="sc-variable"></select></label>
        <label>Plot <select class="sc-mode"></select></label>
        <div class="sc-downloads">
          <button type="button" class="sc-csv" disabled>Download CSV</button>
          <button type="button" class="sc-export" disabled>Download SVG</button>
        </div>
      </div>
      <div class="sc-controls">
        <select class="sc-add" aria-label="Add selected site to chart"></select>
        <button type="button" class="sc-auto">Use selection</button>
        <div class="sc-chips"></div>
      </div>
      <div class="sc-status" role="status"></div>
      <div class="sc-warnings"></div>
      <button type="button" class="sc-retry" hidden>Retry previews</button>
      <div class="sc-zoom" hidden>
        <div class="sc-controls">
          <label>From <input type="date" class="sc-from"></label>
          <label>To <input type="date" class="sc-to"></label>
          <button type="button" class="sc-apply">Zoom</button>
          <button type="button" class="sc-reset">Reset zoom</button>
          <div class="sc-pan" hidden>
            <button type="button" class="sc-earlier">← Earlier</button>
            <button type="button" class="sc-later">Later →</button>
          </div>
        </div>
        <div class="sc-hint"></div>
        <div class="sc-error" role="status"></div>
      </div>
      <div class="sc-result" hidden>
        <div class="sc-chart"></div>
        <label class="sc-scrub">Inspect <input type="range" class="sc-slider" min="0" step="1" aria-label="Inspect comparison date"></label>
        <div class="sc-values" aria-live="polite"></div>
        <p class="sc-note"></p>
      </div>
    </div>`;

  function mount(panel, explorer, options) {
    panel.innerHTML = markup;
    const get = key => panel.querySelector(".sc-" + key);
    const variable = get("variable"), mode = get("mode"), add = get("add");
    const chart = get("chart"), slider = get("slider"), escape = options.escape;
    for (const [key, text] of Object.entries(modes)) mode.add(new Option(text, key));
    let manual = null, active = [], revision = 0, signature = "", model, g;
    let pending = Promise.resolve();
    let full, zoom = null, drag = null, pan, repeatTimer;
    const from = get("from"), to = get("to");

    function setPlotAvailable(available) {
      get("result").hidden = get("export").disabled = get("csv").disabled = !available;
    }

    const clearPicker = mountPicker(panel, explorer, codes => {
      const state = explorer.state;
      const matching = new Map(state.filteredRows.filter(shuttle).map(r => [r.site_id.toUpperCase(), r]));
      const catalog = new Map(state.rows.map(r => [r._selection_key, r]));
      const chosen = new Set(active.map(row => row.site_id));
      const updates = [], remaining = [], messages = [];
      for (const code of new Set(codes.map(text => text.toUpperCase()))) {
        const row = matching.get(code);
        const original = row && catalog.get(row._selection_key);
        if (!original) {
          const excluded = state.rows.some(r => r.site_id.toUpperCase() === code && shuttle(r));
          messages.push(code + (excluded ? " is outside the current filters." : " has no matching Shuttle site."));
          remaining.push(code);
        } else if (chosen.has(row.site_id)) {
          messages.push(row.site_id + " is already on the chart.");
        } else if (chosen.size >= colors.length) {
          messages.push("Remove a line before adding " + row.site_id + ".");
          remaining.push(code);
        } else {
          chosen.add(row.site_id);
          const saved = state.selectedKeys[row._selection_key];
          if (!saved || (saved !== true && !shuttle(saved))) {
            // Add only Shuttle, retaining any previously checked BASE products.
            const keep = saved?.surfacedProducts || [];
            const products = (original.surfacedProducts || []).filter(product =>
              product === shuttle(original) || keep.some(p => p.source_origin === product.source_origin &&
                p.api_data_product === product.api_data_product && p.data_policy === product.data_policy));
            updates.push(products.length ? options.project(original, products) : original);
          }
        }
      }
      if (chosen.size > active.length) {
        if (manual || candidates(explorer.getSelectedRows(), state.filteredRows).length + updates.length > colors.length) {
          manual = chosen;
        }
        explorer.selectRows(updates, true);
      }
      return { codes: remaining, message: messages.slice(0, 3).join(" ") };
    });

    function inspect(index) {
      const t = g.dates[index], date = label(t, model.mode);
      slider.value = index;
      slider.setAttribute("aria-valuetext", date);
      const marker = chart.querySelector("line");
      marker.setAttribute("x1", g.x(t));
      marker.setAttribute("x2", g.x(t));
      get("values").innerHTML = "<strong>" + date + "</strong>" + model.lines.map(line => {
        const point = line.points.get(t);
        const value = point ? number.format(point.value) + (point.count ? " (n=" + point.count + ")" : "") : "—";
        return '<span style="border-color:' + line.color + '">' + escape(line.id) + " <b>" + value + "</b></span>";
      }).join("");
    }

    function applyZoom(range) {
      zoom = range;
      if (!full) return;
      const { mode, title, filter, start, end, dates } = full;
      const seasonal = mode === "seasonal";
      const bounds = zoom && !seasonal ? dateWindow(...zoom, mode) : null;
      const lines = zoomLines(full.lines, bounds);
      // Place the last aggregate on the right edge, just as in an unzoomed plot.
      if (bounds && (mode === "annual" || mode === "monthly")) {
        bounds[1] = dateWindow(bounds[1], bounds[1], mode)[0];
      }
      const count = lines.reduce((total, line) => total + line.points.size, 0);
      const withValues = lines.filter(line => line.points.size).length;
      get("zoom").hidden = seasonal;
      get("reset").disabled = !zoom;
      pan = bounds ? panWindow(zoom, mode, dates) : null;
      get("pan").hidden = !pan;
      get("earlier").disabled = !pan?.earlier;
      get("later").disabled = !pan?.later;
      get("hint").textContent = (pan ?
        "Hold an arrow to scroll, or press and hold the plot before dragging to pan. Drag immediately to zoom. " :
        "Drag across the plot or enter dates to zoom. ") + ({
        daily: "Both dates are included.",
        weekly: "Dates refer to the start of each week.",
        monthly: "Includes whole months. Choose Daily for individual days.",
        annual: "Includes whole years. Choose Daily for individual days."
      }[mode] || "");
      if (!seasonal) {
        const defaults = dateWindow(dates[0], dates[dates.length - 1], mode);
        from.value = iso(zoom ? zoom[0] : defaults[0]);
        to.value = iso(zoom ? zoom[1] : defaults[1]);
      }
      get("error").textContent = "";
      setPlotAvailable(count > 0);
      if (!count) {
        model = null;
        chart.replaceChildren();
        get("status").textContent = "No values in this window. Adjust dates or reset zoom.";
        return;
      }
      const first = bounds ? bounds[0] : dates[0], last = bounds ? bounds[1] : dates[dates.length - 1];
      const periodStart = seasonal ? start : label(first, mode);
      const periodEnd = seasonal ? end : label(last, mode);
      const span = periodStart + " – " + periodEnd;
      model = { lines, variable: full.variable, mode, title, bounds, periodStart, periodEnd,
        note: modes[mode] + " · " + span + (filter ? " · filtered years" : "") };
      get("status").textContent = withValues + " of " + lines.length + " sites with values · " + count + " plotted values";
      draw(true);
    }

    function draw(center = false) {
      if (!model || !panel.open) return;
      if (!drag?.pan) stopDrag();
      g = geometry(model.lines, model.mode, Math.max(380, chart.clientWidth), model.bounds);
      chart.innerHTML = svg(model, g, escape);
      const cursor = document.createElementNS("http://www.w3.org/2000/svg", "line");
      cursor.setAttribute("stroke", "#33495e");
      cursor.setAttribute("stroke-dasharray", "3 3");
      cursor.setAttribute("y1", g.top);
      cursor.setAttribute("y2", g.bottom);
      chart.querySelector("svg").append(cursor);
      slider.max = g.dates.length - 1;
      if (center) slider.value = Math.floor(g.dates.length / 2);
      inspect(+slider.value);
    }

    function refresh() {
      const s = explorer.state;
      panel.hidden = s.mode !== "ready" || !s.rows.length;
      const selected = explorer.getSelectedRows();
      const eligible = candidates(selected, s.filteredRows);
      const ids = eligible.map(r => r.site_id);
      if (!selected.length) { manual = null; zoom = null; }
      if (manual) {
        const selectedIds = new Set(selected.map(r => r.site_id));
        for (const id of manual) if (!selectedIds.has(id)) manual.delete(id);
      }
      active = manual ? eligible.filter(r => manual.has(r.site_id)) : eligible.length <= colors.length ? eligible : [];
      get("count").textContent = ids.length + " matching Shuttle sites · " + active.length + " on chart";
      if (!panel.open) {
        stopMotion();
        revision++;
        signature = "";
        setPlotAvailable(false);
        model = null;
        return;
      }
      const filter = explorer.variableCoverage?.filter;
      const vars = filter ? filter.indices.map(i => options.variables[i]) : options.variables;
      const preferred = explorer.variableCoverage?.snapshot().variable[0];
      const key = vars.includes(variable.value) ? variable.value : preferred || vars[0];
      const start = s.yearRangeStart, end = s.yearRangeEnd;
      const next = JSON.stringify([ids, selected.length, active.map(r => [r.site_id, r.fluxnet_product_name, r.product_id]),
        start, end, vars, key, mode.value, filter?.threshold, filter?.any, !!manual]);
      if (next === signature) return;
      signature = next;
      const token = ++revision;
      variable.replaceChildren(...vars.map(v => new Option(v, v)));
      variable.value = key;
      const outside = selected.length - eligible.length;
      get("scope").textContent = "Type or paste up to six site codes. Adding a site also selects its Shuttle product in the table. " +
        (outside ? outside + " selected outside these results or without a matching Shuttle product. " : "") +
        (filter ? "Only years meeting the daily filter and the plotted variable’s threshold are shown." :
          "The year sliders set the comparison period.");
      const chosen = new Set(active.map(r => r.site_id));
      add.replaceChildren(new Option("Add a selected site…", ""), ...eligible.filter(r => !chosen.has(r.site_id))
        .map(r => new Option(r.site_id + " · " + (r.site_name || r.data_hub), r.site_id)));
      add.hidden = add.disabled = active.length >= colors.length || add.options.length < 2;
      get("auto").hidden = !manual;
      get("auto").disabled = !manual;
      get("auto").textContent = eligible.length > colors.length ? "Clear lines" : "Use selection";
      get("chips").innerHTML = active.map((r, i) =>
        '<button type="button" style="border-left:5px solid ' + colors[i] + '" data-id="' + escape(r.site_id) +
        '" aria-label="Remove ' + escape(r.site_id) + ' from chart" title="' + escape(r.site_name) + '">' +
        escape(r.site_id) + ' ×</button>').join("");
      model = null;
      full = null;
      stopMotion();
      setPlotAvailable(false);
      get("zoom").hidden = get("retry").hidden = true;
      get("warnings").textContent = "";
      chart.replaceChildren();
      if (active.length < 2) {
        get("status").textContent = eligible.length < 2 ?
          "Add at least two matching Shuttle sites above or select them in the table." :
          "Choose two to six sites above. Removing lines keeps the download selection intact.";
        return;
      }
      const rows = active.slice(), plotMode = mode.value;
      get("status").textContent = "Loading " + rows.length + " previews…";
      pending = Promise.allSettled(rows.map(async row => {
        const years = eligibleYears(row, options.intervals(shuttle(row)), filter, key, start, end);
        return fetchLine(explorer.previewClient, row, years, key, plotMode);
      })).then(results => {
        if (token !== revision) return;
        const { lines, warnings } = groupResults(results, rows);
        get("warnings").textContent = warnings.join(" · ");
        get("retry").hidden = !warnings.length;
        if (lines.length < 2) {
          get("status").textContent = "Fewer than two compatible series. Try another variable, period or site.";
          return;
        }
        const dates = geometry(lines, plotMode, 500).dates;
        const columns = new Set(lines.map(l => l.source));
        full = { lines, variable: key, mode: plotMode, title: key + " (" + lines[0].unit + ")", filter, start, end, dates };
        get("note").textContent = (plotMode === "seasonal" ?
          "Each month is the mean of available monthly preview values. n counts contributing years at each site. " :
          "Move over the chart or use the slider to compare exact dates. Gaps are left open. ") +
          (columns.size === 1 ? "Source column · " + lines[0].source :
            "Source columns · " + lines.map(l => l.id + " " + l.source).join(" · "));
        get("note").textContent += ". CSV includes one row per plotted preview value. Values may be gap-filled.";
        applyZoom(zoom);
      });
    }

    function snapshot() {
      return {
        compare: panel.open ? "1" : "0", measure: variable.value, resolution: mode.value,
        zoomStart: zoom ? iso(zoom[0]) : "", zoomEnd: zoom ? iso(zoom[1]) : "",
        manual: manual ? "1" : "0", line: manual ? [...manual] : []
      };
    }

    function restore(view) {
      clearPicker();
      zoom = view.zoomStart ? [Date.parse(view.zoomStart), Date.parse(view.zoomEnd)] : null;
      revision++;
      signature = "";
      manual = view.manual === "1" ? new Set(view.line) : null;
      variable.replaceChildren(new Option(view.measure, view.measure));
      mode.value = view.resolution;
      panel.open = view.compare === "1";
    }

    panel.addEventListener("toggle", refresh);
    mode.onchange = () => {
      if (mode.value === "seasonal") zoom = null;
      refresh();
    };
    variable.onchange = refresh;
    add.onchange = () => {
      if (!add.value) return;
      manual = new Set([...active.map(r => r.site_id), add.value]);
      refresh();
    };
    get("chips").onclick = event => {
      if (!event.target.dataset.id) return;
      manual = new Set(active.map(r => r.site_id));
      manual.delete(event.target.dataset.id);
      refresh();
    };
    get("auto").onclick = () => { manual = null; refresh(); };
    get("retry").onclick = () => { signature = ""; refresh(); };
    slider.oninput = () => inspect(+slider.value);
    function stopRepeat() {
      clearTimeout(repeatTimer);
    }
    function stopDrag() {
      clearTimeout(drag?.timer);
      drag?.band.remove();
      drag = null;
      chart.classList.remove("sc-panning");
    }
    function stopMotion() {
      stopRepeat();
      stopDrag();
    }
    window.addEventListener("blur", stopMotion);
    for (const [name, direction] of [["earlier", -1], ["later", 1]]) {
      const button = get(name);
      let repeated = false;
      function move() {
        if (!pan || button.disabled) return;
        applyZoom(pan.shift(direction * pan.step));
      }
      button.onpointerdown = event => {
        if (event.button !== 0 || !event.isPrimary) return;
        stopMotion();
        button.setPointerCapture(event.pointerId);
        repeated = false;
        repeatTimer = setTimeout(function repeat() {
          repeated = true;
          move();
          if (!button.disabled) repeatTimer = setTimeout(repeat, 110);
        }, 350);
      };
      button.onpointerup = button.onpointercancel = button.onlostpointercapture = stopRepeat;
      button.onclick = event => { if (!repeated || !event.detail) move(); };
    }
    get("apply").onclick = () => {
      const a = from.valueAsNumber, b = to.valueAsNumber;
      if (!Number.isFinite(a) || !Number.isFinite(b) || a > b ||
          from.value.length !== 10 || to.value.length !== 10) {
        get("error").textContent = "Enter two valid dates with the start on or before the end.";
        return;
      }
      applyZoom([a, b]);
    };
    get("reset").onclick = () => { stopMotion(); applyZoom(null); };
    for (const field of [from, to]) {
      field.oninput = () => { get("reset").disabled = false; };
      field.onkeydown = event => { if (event.key === "Enter") get("apply").click(); };
    }

    function position(event) {
      const box = chart.querySelector("svg").getBoundingClientRect();
      return Math.max(g.left, Math.min(g.right, (event.clientX - box.left) * g.width / box.width));
    }

    function hover(x) {
      const index = closest(g.dates, g.x, x);
      if (index !== +slider.value) inspect(index);
    }
    chart.onpointerdown = event => {
      if (!model || event.button !== 0 || !event.isPrimary) return;
      const x = position(event);
      hover(x);
      if (model.mode === "seasonal") return;
      const svg = chart.querySelector("svg");
      const rect = svg.getBoundingClientRect();
      const y = (event.clientY - rect.top) * svg.viewBox.baseVal.height / rect.height;
      if (y < g.top || y > g.bottom) return;
      stopMotion();
      chart.setPointerCapture(event.pointerId);
      const band = document.createElementNS(svg.namespaceURI, "rect");
      for (const [key, value] of Object.entries({y:g.top, height:g.bottom-g.top, fill:"#087968", opacity:0.2})) {
        band.setAttribute(key, value);
      }
      svg.append(band);
      drag = { id: event.pointerId, x, band, startX: event.clientX };
      if (pan && (pan.earlier || pan.later)) {
        drag.timer = setTimeout(() => {
          drag.pan = pan;
          drag.width = rect.width * (g.right - g.left) / g.width;
          band.remove();
          chart.classList.add("sc-panning");
        }, 320);
      }
    };
    chart.onpointermove = event => {
      if (!event.isPrimary) return;
      if (drag?.pan) {
        const units = (drag.startX - event.clientX) * drag.pan.span / drag.pan.unit;
        const delta = Math.round(units / drag.width) * drag.pan.unit;
        const next = drag.pan.shift(delta);
        if (next[0] !== zoom[0] || next[1] !== zoom[1]) applyZoom(next);
        return;
      }
      if (!model) return;
      const x = position(event);
      if (drag) {
        if (Math.abs(x - drag.x) >= 6) clearTimeout(drag.timer);
        drag.band.setAttribute("x", Math.min(x, drag.x));
        drag.band.setAttribute("width", Math.abs(x - drag.x));
      }
      hover(x);
    };
    chart.onpointerup = event => {
      if (!drag || drag.id !== event.pointerId) return;
      if (drag.pan || !model) return stopDrag();
      const x = position(event), start = drag.x;
      stopDrag();
      if (Math.abs(start - x) >= 6) {
        applyZoom([g.timeAt(Math.min(start, x)), g.timeAt(Math.max(start, x))]);
      }
    };
    chart.onpointercancel = chart.onlostpointercapture = stopDrag;
    get("csv").onclick = () => {
      if (!model) return;
      const { variable, mode, periodStart, periodEnd } = model;
      const prefix = model.lines.some(line => line.synthetic) ? "synthetic" : "fluxnet";
      const filename = prefix + "-comparison-" + variable + "-" + mode + "-" + periodStart + "_" + periodEnd + ".csv";
      explorer.downloadTextFile(filename, csv(model, g.dates, options.csvEscape), "text/csv;charset=utf-8");
    };
    get("export").onclick = () => {
      if (model) explorer.downloadTextFile("fluxnet-comparison.svg",
        svg(model, geometry(model.lines, model.mode, 960, model.bounds), escape), "image/svg+xml");
    };
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        if (chart.clientWidth && g?.width !== Math.max(380, chart.clientWidth)) draw();
      }).observe(chart);
    }
    return { refresh, snapshot, restore, settled: () => pending };
  }

  return { dateWindow, panWindow, zoomLines, lookupSites, candidates, eligibleYears, pointsFor, consecutive, fetchLine, groupResults, geometry, svg, csv, closest, mount };
});

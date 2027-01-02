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
      synthetic: /synthetic/i.test(manifest.productLabel) };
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

  function geometry(lines, mode, width) {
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
    const start = dates[0], end = dates[dates.length - 1];
    const pad = (high - low || Math.abs(high) || 1) * 0.07;
    const rough = (high - low + pad * 2) / 7;
    const scale = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 2.5, 5, 10].find(n => n * scale >= rough) * scale;
    low -= pad;
    high += pad;
    const x = t => start === end ? (left + right) / 2 : left + (right - left) * (t - start) / (end - start);
    const y = v => bottom - (bottom - top) * (v - low) / (high - low);
    return { dates, left, right, top, bottom, low, high, step, x, y, width };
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

  const markup = `
    <summary class="shuttle-explorer__bulk-summary">Compare sites <span class="sc-count shuttle-explorer__bulk-summary-count"></span></summary>
    <div class="shuttle-explorer__bulk-body">
      <p class="sc-scope"></p>
      <div class="sc-controls">
        <label>Variable <select class="sc-variable"></select></label>
        <label>Plot <select class="sc-mode"></select></label>
        <button type="button" class="sc-export" disabled>Download SVG</button>
      </div>
      <div class="sc-controls">
        <select class="sc-add" aria-label="Add selected site to chart"></select>
        <button type="button" class="sc-auto">Use selection</button>
        <div class="sc-chips"></div>
      </div>
      <div class="sc-status" role="status"></div>
      <div class="sc-warnings"></div>
      <button type="button" class="sc-retry" hidden>Retry previews</button>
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

    function draw() {
      if (!model || !panel.open) return;
      g = geometry(model.lines, model.mode, Math.max(380, chart.clientWidth));
      chart.innerHTML = svg(model, g, escape);
      const cursor = document.createElementNS("http://www.w3.org/2000/svg", "line");
      cursor.setAttribute("stroke", "#33495e");
      cursor.setAttribute("stroke-dasharray", "3 3");
      cursor.setAttribute("y1", g.top);
      cursor.setAttribute("y2", g.bottom);
      chart.querySelector("svg").append(cursor);
      slider.max = g.dates.length - 1;
      inspect(+slider.value);
    }

    function refresh() {
      const s = explorer.state;
      panel.hidden = s.mode !== "ready" || !s.rows.length;
      const selected = explorer.getSelectedRows();
      const eligible = candidates(selected, s.filteredRows);
      const ids = eligible.map(r => r.site_id);
      if (!selected.length) manual = null;
      if (manual) {
        const selectedIds = new Set(selected.map(r => r.site_id));
        for (const id of manual) if (!selectedIds.has(id)) manual.delete(id);
      }
      active = manual ? eligible.filter(r => manual.has(r.site_id)) : eligible.length <= colors.length ? eligible : [];
      get("count").textContent = ids.length + " matching Shuttle sites · " + active.length + " on chart";
      if (!panel.open) {
        revision++;
        signature = "";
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
      get("scope").textContent = "Choose up to six selected Shuttle sites from the current results. " +
        (outside ? outside + " selected outside these results or without a matching Shuttle product. " : "") +
        (filter ? "Only years meeting the daily filter and the plotted variable’s threshold are shown." :
          "The year sliders set the comparison period.");
      const chosen = new Set(active.map(r => r.site_id));
      add.replaceChildren(new Option("Add a selected site…", ""), ...eligible.filter(r => !chosen.has(r.site_id))
        .map(r => new Option(r.site_id + " · " + (r.site_name || r.data_hub), r.site_id)));
      add.disabled = active.length >= colors.length || add.options.length < 2;
      get("auto").disabled = !manual;
      get("auto").textContent = eligible.length > colors.length ? "Clear lines" : "Use selection";
      get("chips").innerHTML = active.map((r, i) =>
        '<button type="button" style="border-left:5px solid ' + colors[i] + '" data-id="' + escape(r.site_id) +
        '" aria-label="Remove ' + escape(r.site_id) + ' from chart" title="' + escape(r.site_name) + '">' +
        escape(r.site_id) + ' ×</button>').join("");
      model = null;
      get("result").hidden = get("retry").hidden = get("export").disabled = true;
      get("warnings").textContent = "";
      chart.replaceChildren();
      if (active.length < 2) {
        get("status").textContent = eligible.length < 2 ?
          "Select at least two matching Shuttle sites in the table below." :
          "Add at least two sites above. Changing chart lines leaves the download selection intact.";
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
        const count = lines.reduce((total, line) => total + line.points.size, 0);
        const extent = geometry(lines, plotMode, 500).dates;
        const columns = new Set(lines.map(l => l.source));
        const span = plotMode === "seasonal" ? start + "–" + end :
          label(extent[0], plotMode) + " – " + label(extent[extent.length - 1], plotMode);
        model = { lines, mode: plotMode, title: key + " (" + lines[0].unit + ")",
          note: modes[plotMode] + " · " + span + (filter ? " · filtered years" : "") };
        get("status").textContent = lines.length + " sites · " + count + " plotted values";
        get("note").textContent = (plotMode === "seasonal" ?
          "Each month is the mean of available monthly preview values. n counts contributing years at each site. " :
          "Move over the chart or use the slider to compare exact dates. Gaps are left open. ") +
          (columns.size === 1 ? "Source column · " + lines[0].source :
            "Source columns · " + lines.map(l => l.id + " " + l.source).join(" · "));
        get("result").hidden = get("export").disabled = false;
        slider.max = extent.length - 1;
        slider.value = Math.floor(extent.length / 2);
        draw();
      });
    }

    function snapshot() {
      return {
        compare: panel.open ? "1" : "0", measure: variable.value, resolution: mode.value,
        manual: manual ? "1" : "0", line: manual ? [...manual] : []
      };
    }

    function restore(view) {
      revision++;
      signature = "";
      manual = view.manual === "1" ? new Set(view.line) : null;
      variable.replaceChildren(new Option(view.measure, view.measure));
      mode.value = view.resolution;
      panel.open = view.compare === "1";
    }

    panel.addEventListener("toggle", refresh);
    mode.onchange = variable.onchange = refresh;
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
    chart.onpointermove = chart.onpointerdown = event => {
      if (!model) return;
      const box = chart.getBoundingClientRect();
      const index = closest(g.dates, g.x, (event.clientX - box.left) * g.width / box.width);
      if (index !== +slider.value) inspect(index);
    };
    get("export").onclick = () => {
      if (model) explorer.downloadTextFile("fluxnet-comparison.svg",
        svg(model, geometry(model.lines, model.mode, 960), escape), "image/svg+xml");
    };
    if (typeof ResizeObserver === "function") {
      new ResizeObserver(() => {
        if (chart.clientWidth && g?.width !== Math.max(380, chart.clientWidth)) draw();
      }).observe(chart);
    }
    return { refresh, snapshot, restore, settled: () => pending };
  }

  return { candidates, eligibleYears, pointsFor, consecutive, fetchLine, groupResults, geometry, svg, closest, mount };
});

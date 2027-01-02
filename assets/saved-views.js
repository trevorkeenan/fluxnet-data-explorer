/* Portable Explorer searches. Only explicit search fields and product identifiers
 * cross the boundary between a URL/file and the current catalog. */
(function (root, factory) {
  "use strict";
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.FluxnetViews = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const storageKey = "fluxnet-explorer.views.v1";
  const multi = {
    level: "selectedAvailabilities", source: "selectedSources", network: "selectedNetworks",
    country: "selectedCountries", veg: "selectedVegetations"
  };
  const defaults = {
    q: "", from: "", to: "", min: "1", mode: "overlap", sort: "data_hub", dir: "asc",
    overlay: "1", threshold: "0", match: "all", filter: "1", heatmap: "0",
    compare: "0", measure: "", resolution: "monthly", manual: "0", zoomStart: "", zoomEnd: ""
  };
  const lists = [...Object.keys(multi), "variable", "pick", "line"];
  const limit = 1000000;

  function requireValid(ok) {
    if (!ok) throw Error("Invalid or unsupported Explorer search.");
  }

  // Reuse the current provider's files and citation metadata. Never turn a
  // stored URL, array index, or old row object into a download action.
  function productKey(product) {
    return [product.source_origin, product.data_hub, product.productFamily,
      product.api_data_product, product.data_policy, product.download_mode].map(v => v || "");
  }

  function products(row) {
    return row.surfacedProducts?.length ? row.surfacedProducts : [row];
  }

  function groupSelection(rows) {
    const groups = new Map();
    for (const row of rows) {
      const keys = products(row).map(productKey);
      const id = JSON.stringify(keys);
      if (!groups.has(id)) groups.set(id, { products: keys, sites: [] });
      groups.get(id).sites.push(row.site_id);
    }
    return Array.from(groups.values());
  }

  function resolveSelection(rows, groups, project) {
    const bySite = new Map();
    const requested = new Map();
    const selected = Object.create(null);
    const missing = [];
    for (const row of rows) {
      if (!bySite.has(row.site_id)) bySite.set(row.site_id, []);
      bySite.get(row.site_id).push(row);
    }
    for (const group of groups) {
      const signatures = group.products.map(key => JSON.stringify(key));
      for (const site of group.sites) {
        if (!requested.has(site)) requested.set(site, new Set());
        const keys = requested.get(site);
        for (const key of signatures) keys.add(key);
      }
    }
    for (const [site, keys] of requested) {
      const candidates = new Map();
      for (const row of bySite.get(site) || []) {
        for (const product of products(row)) {
          const key = JSON.stringify(productKey(product));
          candidates.set(key, candidates.has(key) ? null : { row, product });
        }
      }
      const matches = new Map();
      for (const key of keys) {
        const found = candidates.get(key);
        if (!found) {
          missing.push(site);
          continue;
        }
        if (!matches.has(found.row)) matches.set(found.row, []);
        matches.get(found.row).push(found.product);
      }
      for (const [row, subset] of matches) {
        selected[row._selection_key] = row.surfacedProducts?.length ? project(row, subset) : row;
      }
    }
    return { selected, missing };
  }

  function capture(explorer, includeSelection) {
    const s = explorer.state;
    const range = s.yearRangeBounds;
    const allYears = s.yearRangeStart === range.start && s.yearRangeEnd === range.end;
    const view = {
      fx: "1", ...defaults, q: explorer.bindings.search.value,
      min: String(s.minimumYears), mode: s.coverageMode, sort: s.sortKey, dir: s.sortDir,
      overlay: s.knownSiteOverlayEnabled ? "1" : "0",
      variable: [], ...explorer.variableCoverage?.snapshot(),
      line: [], ...(includeSelection ? explorer.comparison?.snapshot() : {}),
      pick: includeSelection ? groupSelection(explorer.getSelectedRows()) : []
    };
    if (!allYears && range.hasBounds) {
      view.from = String(s.yearRangeStart);
      view.to = String(s.yearRangeEnd);
    }
    for (const [name, key] of Object.entries(multi)) view[name] = s[key].slice();
    return view;
  }

  // Standard site codes can share a delimiter without quoting each code.
  // Keep literal arrays for provider identifiers containing other characters.
  function encodeGroup(group) {
    const sites = group.sites.every(id => /^[a-z0-9_-]+$/i.test(id)) ? group.sites.join(".") : group.sites;
    return JSON.stringify([group.products, sites]);
  }

  function decodeGroup(value) {
    const pair = JSON.parse(value);
    requireValid(Array.isArray(pair) && pair.length === 2);
    return { products: pair[0], sites: typeof pair[1] === "string" ? pair[1].split(".") : pair[1] };
  }

  function encode(view) {
    const params = new URLSearchParams({ fx: "1" });
    for (const [key, value] of Object.entries(defaults)) {
      if (view[key] !== value) params.set(key, view[key]);
    }
    for (const key of lists) {
      for (const item of view[key]) params.append(key, key === "pick" ? encodeGroup(item) : item);
    }
    return "#" + params;
  }

  function decode(hash) {
    requireValid(hash.startsWith("#fx=") && hash.length <= limit && !/%(?![a-f\d]{2})/i.test(hash));
    const params = new URLSearchParams(hash.slice(1));
    const view = { ...defaults };
    for (const key of lists) view[key] = [];
    const seen = new Set();
    for (const [key, value] of params) {
      requireValid(!value.includes("\uFFFD"));
      if (lists.includes(key)) view[key].push(key === "pick" ? decodeGroup(value) : value);
      else {
        requireValid((key === "fx" || Object.hasOwn(defaults, key)) && !seen.has(key));
        seen.add(key);
        view[key] = value;
      }
    }
    return view;
  }

  function validate(view, config) {
    // Earlier version-one files predate comparison plots.
    view = { compare: "0", measure: "", resolution: "monthly", manual: "0", zoomStart: "", zoomEnd: "", line: [], ...view };
    requireValid(view && view.fx === "1" && typeof view.q === "string" && view.q.length <= 4096);
    requireValid(Object.keys(view).every(k => k === "fx" || lists.includes(k) || Object.hasOwn(defaults, k)));
    requireValid(["overlap", "within", "every"].includes(view.mode) &&
      config.sortKeys.includes(view.sort) && ["asc", "desc"].includes(view.dir) &&
      ["0", "50", "75", "90", "95", "100"].includes(view.threshold) &&
      ["all", "any"].includes(view.match) &&
      ["annual", "monthly", "weekly", "daily", "seasonal"].includes(view.resolution) &&
      (view.measure === "" || config.options.variable.has(view.measure)) &&
      [view.overlay, view.filter, view.heatmap, view.compare, view.manual].every(v => v === "0" || v === "1"));
    requireValid(typeof view.min === "string" && /^[1-9]\d{0,3}$/.test(view.min));
    if (view.zoomStart !== "" || view.zoomEnd !== "") {
      requireValid(view.resolution !== "seasonal" && [view.zoomStart, view.zoomEnd].every(date =>
        typeof date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(Date.parse(date)) &&
        new Date(date).toISOString().slice(0, 10) === date) && view.zoomStart <= view.zoomEnd);
    }
    if (+view.min > config.maximum) throw Error("The minimum record length exceeds the current catalog.");
    if (view.from !== "" || view.to !== "") {
      requireValid([view.from, view.to].every(v => typeof v === "string" && /^\d{4}$/.test(v)) && +view.from <= +view.to);
      if (+view.from < config.bounds.start || +view.to > config.bounds.end) {
        throw Error("The requested years fall outside the current catalog.");
      }
    }
    for (const key of lists) {
      requireValid(Array.isArray(view[key]));
      if (key === "pick" || key === "line") continue;
      const allowed = config.options[key];
      for (const value of view[key]) {
        requireValid(typeof value === "string" && value.length <= 256);
        if (!allowed.has(value)) throw Error("Unavailable " + key + " option “" + value + "”.");
      }
    }
    for (const group of view.pick) {
      requireValid(group && Array.isArray(group.products) && group.products.length > 0 && group.products.length <= 10 &&
        group.products.every(p => Array.isArray(p) && p.length === 6 && p.every(v => typeof v === "string" && v.length <= 256)) &&
        Array.isArray(group.sites) && group.sites.length > 0 &&
        group.sites.every(v => typeof v === "string" && v.length > 0 && v.length <= 128));
    }
    const selected = new Set(view.pick.flatMap(group => group.sites));
    requireValid(view.line.length <= 6 && view.line.every(id => selected.has(id)) &&
      (view.manual === "1" || !view.line.length));
    return view;
  }

  const markup = `
    <div class="fv-bar">
      <button type="button" class="fv-link">Copy search link</button>
      <button type="button" class="fv-picks">Copy link with selection</button>
      <button type="button" class="fv-toggle" aria-expanded="false">Saved searches &amp; selections</button>
    </div>
    <div class="fv-library" hidden>
      <p>Save the current filters and all selected products, including those outside the results. Opening a save or file replaces the current search and selection using the latest catalog.</p>
      <div class="fv-bar">
        <label>Name <input class="fv-name" type="text" maxlength="80" placeholder="e.g. Forest sites 2010–2020"></label>
        <button type="button" class="fv-save">Save in this browser</button>
      </div>
      <div class="fv-bar">
        <label>Saved <select class="fv-list"></select></label>
        <button type="button" class="fv-load">Open</button>
        <button type="button" class="fv-delete">Delete</button>
      </div>
      <div class="fv-bar">
        <button type="button" class="fv-export">Export current view</button>
        <button type="button" class="fv-import">Open file</button>
        <input type="file" class="fv-file" accept=".json,application/json" hidden>
        <span>Use JSON for backups and large selections.</span>
      </div>
    </div>
    <div class="fv-message" role="status"></div>
    <input class="fv-url" type="text" aria-label="Search link" readonly hidden>
    <button type="button" class="fv-retry" hidden>Retry opening</button>`;

  function mount(panel, explorer, options) {
    panel.innerHTML = markup;
    const find = name => panel.querySelector(".fv-" + name);
    const list = find("list"), name = find("name"), message = find("message");
    let ready = false, revision = 0;
    function report(text, error = false) {
      message.textContent = text;
      message.classList.toggle("is-warning", error);
      find("url").hidden = true;
      find("retry").hidden = true;
    }

    function settings() {
      const choices = { variable: new Set(options.variables) };
      for (const field of explorer.getMultiFilterContainers()) {
        const key = Object.keys(multi).find(k => multi[k] === field.dataset.filterKey);
        choices[key] = new Set(Array.from(field.querySelectorAll('[data-role="multi-option"]'), el => el.value));
      }
      return { sortKeys: options.sortKeys, maximum: explorer.state.maxAvailableYears,
        bounds: explorer.state.yearRangeBounds, options: choices };
    }

    function current(includeSelection) {
      return validate(capture(explorer, includeSelection), settings());
    }

    async function open(read, source) {
      const token = ++revision;
      const s = explorer.state;
      report("Opening " + source + "…");
      explorer.root.inert = true;
      try {
        const view = validate(await read(), settings());
        if (token !== revision) return;
        if (view.variable.length || view.heatmap === "1") {
          report("Loading daily availability for " + source + "…");
          if (!await explorer.variableCoverage?.load()) throw Error("Daily availability is unavailable.");
        }
        if (token !== revision) return;
        const { selected, missing } = resolveSelection(s.rows, view.pick, options.project);
        clearTimeout(explorer._searchDebounceTimer);
        const b = explorer.bindings;
        s.search = b.search.value = view.q;
        for (const [field, key] of Object.entries(multi)) explorer.setMultiFilterSelection(key, view[field]);
        s.minimumYears = +view.min;
        s.coverageMode = b.coverageMode.value = view.mode;
        s.yearRangeStart = view.from ? +view.from : s.yearRangeBounds.start;
        s.yearRangeEnd = view.to ? +view.to : s.yearRangeBounds.end;
        s.sortKey = view.sort;
        s.sortDir = view.dir;
        s.knownSiteOverlayEnabled = view.overlay === "1";
        s.page = 1;
        s.selectedKeys = selected;
        explorer.variableCoverage?.restore(view);
        explorer.comparison?.restore(view);
        explorer.closeMultiSelects();
        explorer.syncMultiSelectFilterControls();
        explorer.syncMinimumYearsFilterControl();
        explorer.syncYearRangeFilterControl(true);
        explorer.updateDerivedState();
        explorer.render();
        const sites = [...new Set(missing)];
        const warning = missing.length ? " Skipped " + missing.length + " missing or ambiguous product(s) at " +
          sites.slice(0, 6).join(", ") + (sites.length > 6 ? "…" : ".") : "";
        report("Opened " + source + " · " + s.filteredRows.length + " results · " +
          explorer.getSelectedCount() + " selected using the current catalog." + warning, !!missing.length);
      } catch (err) {
        if (token !== revision) return;
        report("Could not open " + source + ". " + (err instanceof SyntaxError ? "Invalid format." : err.message), true);
        find("retry").hidden = false;
        find("retry").onclick = () => open(read, source);
      } finally {
        if (token === revision) explorer.root.inert = false;
      }
    }

    function fromLocation() {
      const hash = window.location.hash;
      if (hash.startsWith("#fx=")) return open(() => decode(hash), "shared search");
      revision++;
      explorer.root.inert = false;
    }

    function copy(withSelection) {
      const link = window.location.href.split(/[?#]/)[0] + encode(current(withSelection));
      const kind = withSelection ? "Search and selection" : "Search";
      const long = link.length > 2000;
      const show = success => {
        report((success ? kind + " link copied." : "Select and copy the link below.") +
          (long ? " Some apps truncate long links. Export the current view as a file instead." : ""), long);
        if (!success) {
          find("url").value = link;
          find("url").hidden = false;
          find("url").select();
        }
      };
      explorer.copyPlainText(link, () => show(true), () => show(false));
    }

    function readLibrary() {
      const library = JSON.parse(window.localStorage.getItem(storageKey) || "[]");
      requireValid(Array.isArray(library) && library.every(item => item && typeof item.name === "string" && item.view));
      return library;
    }

    function refresh(preferred) {
      list.replaceChildren();
      try {
        const library = readLibrary();
        for (const item of library) list.add(new Option(item.name, item.name));
        if (!library.length) list.add(new Option("No saved searches", ""));
        if (preferred && library.some(item => item.name === preferred)) list.value = preferred;
      } catch {
        list.add(new Option("Storage unavailable", ""));
        report("Browser saves unavailable. You can still share a link or use files.", true);
      }
      find("delete").disabled = find("load").disabled = !list.value;
    }

    function changeLibrary(remove) {
      const key = remove ? list.value : name.value.trim();
      if (!key) { report("Enter a name to save this search.", true); name.focus(); return; }
      const library = readLibrary();
      const existing = library.find(item => item.name === key);
      if (existing && !window.confirm((remove ? "Delete" : "Replace") + " “" + key + "” in this browser?")) return;
      const next = library.filter(item => item.name !== key);
      if (!remove) next.unshift({ name: key, view: current(true) });
      window.localStorage.setItem(storageKey, JSON.stringify(next));
      refresh(key);
      name.value = "";
      report(remove ? "Deleted “" + key + "”." : "Saved “" + key + "” in this browser.");
    }

    function action(key, handler) {
      find(key).onclick = () => {
        try { handler(); }
        catch { report("Could not complete this action. Check browser storage or export the current view.", true); }
      };
    }
    action("link", () => copy(false));
    action("picks", () => copy(true));
    action("toggle", () => {
      const library = find("library");
      library.hidden = !library.hidden;
      find("toggle").setAttribute("aria-expanded", String(!library.hidden));
      if (!library.hidden) refresh(list.value);
    });
    action("save", () => changeLibrary(false));
    action("delete", () => changeLibrary(true));
    action("load", () => {
      const item = readLibrary().find(item => item.name === list.value);
      if (!item) { refresh(); report("This save is no longer available.", true); return; }
      open(() => item.view, "“" + item.name + "”");
    });
    action("export", () => explorer.downloadTextFile("fluxnet-view.json",
      JSON.stringify(current(true), null, 2) + "\n", "application/json"));
    action("import", () => find("file").click());
    find("file").onchange = () => {
      const file = find("file").files[0];
      if (!file) return;
      find("file").value = "";
      open(async () => {
        requireValid(file.size <= limit);
        return JSON.parse(await file.text());
      }, "view file");
    };
    window.addEventListener("hashchange", () => { if (ready) fromLocation(); });
    return {
      begin() {
        ready = false;
        panel.inert = true;
        report("Sharing and saving will be available when the catalog finishes loading.");
        if (window.location.hash.startsWith("#fx=")) {
          explorer.root.inert = true;
          report("Waiting for the catalog to open this shared search…");
        }
      },
      start() {
        ready = true;
        panel.inert = false;
        explorer.root.inert = false;
        report("");
        if (explorer.state.mode === "ready") return fromLocation();
      },
      render() {
        const count = explorer.getSelectedCount();
        find("picks").disabled = !count;
        find("picks").textContent = count ? "Copy link with " + count + " selected" : "Copy link with selection";
      }
    };
  }

  return { capture, encode, decode, validate, groupSelection, resolveSelection, mount };
});

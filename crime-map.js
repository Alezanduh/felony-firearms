/* Interactive map of offenses reported to Detroit police.
   Data files in crime/data/ come from crime/build_crime_data.py. */
(() => {
  const root = document.querySelector("#crime-map");
  if (!root) return;

  const LIBRARY = "https://unpkg.com/maplibre-gl@5.6.0/dist/maplibre-gl";
  const HASHES = {
    js: "sha384-GfxBM9x46BaAFxtCq39Fxir8fNZ4VDnwgfi6Kzi5/F1tAFsm0amuuV8kd+Pxzuf/",
    css: "sha384-Nq6PQ+9vJPvw7U/VfDELyrWoGQMsy0gi6QShhaSrGzkpF5KkM40csg2leky+YMTd",
  };
  const BASEMAP = "https://tiles.openfreemap.org/styles/positron";
  const CITY = [[-83.29, 42.255], [-82.91, 42.452]];
  const PAGE = 20;

  // Colors checked for color-blind separation against the cream basemap.
  const GROUPS = [
    { name: "People", color: "#9e3b22", match: ["AGGRAVATED ASSAULT", "ASSAULT", "HOMICIDE", "KIDNAPPING", "ROBBERY", "SEX OFFENSES", "SEXUAL ASSAULT"] },
    { name: "Property", color: "#1b8cc4", match: ["ARSON", "BURGLARY", "DAMAGE TO PROPERTY", "EXTORTION", "FORGERY", "FRAUD", "LARCENY", "STOLEN PROPERTY", "STOLEN VEHICLE"] },
    { name: "Weapons offenses", color: "#a57c00", match: ["WEAPONS OFFENSES"] },
    { name: "Other", color: "#6d3b7a", match: [] },
  ];
  const WEAPONS = 2;
  const RAMP = ["#c9a05f", "#b37d43", "#985f2d", "#77421d", "#512713"]; // density, light to dark
  const NONE = "#e4e0d0";
  // [zoom, smallest radius, radius of a dot at the reference count], in pixels
  const SIZES = [[10, 1, 8], [13, 2, 17], [17, 5, 34]];
  const NO_HOOD = 255;
  const CATEGORY_NAMES = { OUIL: "Impaired driving (OUIL)", "INVASION OF PRIVACY -OTHER": "Invasion of privacy" };

  const $ = (selector) => root.querySelector(selector);
  const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const number = (n) => n.toLocaleString("en-US");
  const sentence = (text) =>
    (text.charAt(0) + text.slice(1).toLowerCase()).replace(/\b(ccw|ouil|csc|dwls)\b/gi, (word) => word.toUpperCase());
  const dateFormat = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });

  let meta, hoods, map, groupOf, selectedCats, totals, places, leading;
  let hoodTotals, hoodOrder, densities, breaks;
  let reference = 1; // offense count that SIZES refers to
  let view = "places"; // or "hoods"
  const years = new Map(); // year -> decoded columns
  let selected = null; // index into meta.places or hoods, depending on the view
  let shown = PAGE;
  let request = 0;

  /* ---------- loading ---------- */

  function load(tag, attributes) {
    return new Promise((resolve, reject) => {
      const el = Object.assign(document.createElement(tag), attributes);
      el.onload = resolve;
      el.onerror = () => {
        el.remove();
        reject(new Error(`could not load ${el.src || el.href}`));
      };
      document.head.append(el);
    });
  }

  window.CRIME_YEAR = (year, text) => {
    const raw = atob(text);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    const n = bytes.length / 13;
    const { buffer } = bytes;
    const data = {
      n,
      minute: new Uint32Array(buffer, 0, n),
      place: new Uint16Array(buffer, 4 * n, n),
      description: new Uint16Array(buffer, 6 * n, n),
      charge: new Uint16Array(buffer, 8 * n, n),
      category: new Uint8Array(buffer, 10 * n, n),
      status: new Uint8Array(buffer, 11 * n, n),
      hood: new Uint8Array(buffer, 12 * n, n),
      start: new Uint32Array(meta.places.length + 1), // rows are sorted by place
    };
    for (let i = 0; i < n; i++) data.start[data.place[i] + 1]++;
    for (let i = 1; i < data.start.length; i++) data.start[i] += data.start[i - 1];
    years.set(year, data);
  };

  const loadYear = (year) => (years.has(year) ? Promise.resolve() : load("script", { src: `crime/data/${year}.js` }));

  const yearRange = () => {
    const [from, to] = [Number($("#crime-from").value), Number($("#crime-to").value)];
    return Object.keys(meta.years).map(Number).filter((y) => y >= from && y <= to);
  };
  const rangeLabel = () => {
    const [from, to] = [$("#crime-from").value, $("#crime-to").value];
    return from === to ? from : `${from} to ${to}`;
  };

  /* ---------- filtering ---------- */

  async function update() {
    const mine = ++request;
    const range = yearRange();
    $("#crime-status").textContent = "Loading reports…";
    try {
      await Promise.all(range.map(loadYear));
    } catch {
      $("#crime-status").textContent = "Some reports could not be loaded. Check that the crime/data folder is next to this page.";
      return;
    }
    if (mine !== request) return;

    const size = meta.places.length;
    const total = new Uint32Array(size);
    const byGroup = new Uint32Array(size * GROUPS.length);
    const byCategory = new Uint32Array(meta.categories.length);
    const byHood = new Uint32Array(NO_HOOD + 1);
    for (const year of range) {
      const data = years.get(year);
      for (let i = 0; i < data.n; i++) {
        const category = data.category[i];
        byCategory[category]++;
        if (!selectedCats[category]) continue;
        const place = data.place[i];
        total[place]++;
        byGroup[place * GROUPS.length + groupOf[category]]++;
        byHood[data.hood[i]]++;
      }
    }

    totals = total;
    places = [];
    for (let i = 0; i < size; i++) if (total[i]) places.push(i);
    places.sort((a, b) => total[b] - total[a]);
    leading = places.map((i) => {
      const counts = byGroup.subarray(i * GROUPS.length, (i + 1) * GROUPS.length);
      return counts.indexOf(Math.max(...counts));
    });
    // 99th percentile, so a few very busy corners do not shrink every other dot.
    reference = Math.max(4, places.length ? total[places[Math.floor(places.length / 100)]] : 0);

    hoodTotals = hoods.map((_, h) => byHood[h]);
    densities = hoods.map((hood, h) => hoodTotals[h] / hood.properties.sqmi);
    hoodOrder = hoods.map((_, h) => h).filter((h) => hoodTotals[h]).sort((a, b) => densities[b] - densities[a]);
    // Five groups with about as many neighborhoods in each.
    const ascending = hoodOrder.map((h) => densities[h]).reverse();
    const cuts = [1, 2, 3, 4].map((q) => Number((ascending[Math.floor((ascending.length * q) / 5)] || 0).toPrecision(2)));
    breaks = [...new Set(cuts)].filter((cut) => cut > ascending[0]);

    paintCounts(byCategory);
    paintView();
  }

  function paintView() {
    const hoodView = view === "hoods";
    const sum = hoodView ? hoodTotals.reduce((a, b) => a + b, 0) : places.reduce((a, i) => a + totals[i], 0);
    const where = hoodView ? `${number(hoodOrder.length)} neighborhoods` : `${number(places.length)} intersections`;
    $("#crime-status").textContent = sum
      ? `${number(sum)} offenses at ${where}, ${rangeLabel()}`.replace(" at ", hoodView ? " in " : " at ")
      : "No offenses match. Choose at least one category.";
    paintBusiest();
    paintMap();
    paintKey();
    shown = PAGE;
    paintPanel();
  }

  const densityLabel = (d) => number(d >= 10 ? Math.round(d) : Number(d.toPrecision(2)));
  const densityColor = (h) => {
    if (!hoodTotals[h]) return NONE;
    const step = breaks.filter((cut) => densities[h] >= cut).length;
    return RAMP[breaks.length ? Math.round((step * (RAMP.length - 1)) / breaks.length) : RAMP.length - 1];
  };

  function paintMap() {
    if (!map?.getSource("places")) return;
    map.getSource("places").setData({
      type: "FeatureCollection",
      features: places.map((i, at) => {
        const [lon, lat] = meta.places[i];
        return {
          type: "Feature",
          geometry: { type: "Point", coordinates: [lon, lat] },
          properties: { i, n: totals[i], r: Math.sqrt(totals[i] / reference), g: leading[at] },
        };
      }),
    });
    map.getSource("hoods").setData({
      type: "FeatureCollection",
      features: hoods.map((hood, h) => ({ ...hood, properties: { ...hood.properties, color: densityColor(h) } })),
    });
    for (const [layer, on] of [["places", "places"], ["selected", "places"], ["hood-fill", "hoods"], ["hood-line", "hoods"], ["hood-selected", "hoods"]]) {
      map.setLayoutProperty(layer, "visibility", view === on ? "visible" : "none");
    }
  }

  // Same rule the map uses, so the key matches the dots at any zoom.
  function radiusAt(zoom, count) {
    const at = SIZES.map(([z, min, k]) => [z, Math.max(min, k * Math.sqrt(count / reference))]);
    if (zoom <= at[0][0]) return at[0][1];
    for (let s = 1; s < at.length; s++) {
      const [z0, r0] = at[s - 1];
      const [z1, r1] = at[s];
      if (zoom <= z1) return r0 + ((r1 - r0) * (zoom - z0)) / (z1 - z0);
    }
    return at[at.length - 1][1];
  }

  const roundDown = (n) => {
    const unit = 10 ** Math.floor(Math.log10(n));
    return unit * (n >= 5 * unit ? 5 : n >= 2 * unit ? 2 : 1);
  };

  function paintKey() {
    const key = $("#crime-key");
    if (view === "hoods") {
      const used = [...new Set(hoodOrder.map(densityColor))].sort((a, b) => RAMP.indexOf(a) - RAMP.indexOf(b));
      const edges = [null, ...breaks, null];
      const rows = used.map((color, s) => {
        const [low, high] = [edges[s], edges[s + 1]];
        const label = low === null ? (high === null ? "Any offenses" : `Under ${densityLabel(high)}`)
          : high === null ? `${densityLabel(low)} or more` : `${densityLabel(low)} to ${densityLabel(high)}`;
        return `<li><i style="background:${color}"></i>${label}</li>`;
      });
      if (hoodOrder.length < hoods.length) rows.unshift(`<li><i style="background:${NONE}"></i>None</li>`);
      key.innerHTML = `<p><b>Offenses per sq. mile</b></p><ul class="crime-swatches">${rows.join("")}</ul>`;
      return;
    }
    const zoom = map ? map.getZoom() : 11;
    const largest = places.length ? totals[places[0]] : 0;
    const values = largest ? [...new Set([1, roundDown(Math.max(1, reference / 3)), roundDown(Math.min(largest, reference))])] : [];
    key.innerHTML = `<p><b>Number of Offenses</b></p>
      <ul class="crime-sizes">${values
        .map((v) => {
          const size = (2 * radiusAt(zoom, v)).toFixed(1);
          return `<li><i style="width:${size}px;height:${size}px"></i>${number(v)}</li>`;
        })
        .join("")}</ul>
      <p>Colour indicates most common offense</p>
      <ul class="crime-swatches">${GROUPS.map((g) => `<li><i style="background:${g.color}"></i>${g.name}</li>`).join("")}</ul>`;
  }

  function paintCounts(byCategory) {
    root.querySelectorAll("[data-count]").forEach((el) => {
      const sum = el.dataset.count.split(",").reduce((total, c) => total + byCategory[Number(c)], 0);
      el.textContent = number(sum);
    });
    root.querySelectorAll("[data-group]").forEach((box) => {
      const members = meta.categories.map((_, c) => c).filter((c) => groupOf[c] === Number(box.dataset.group));
      const on = members.filter((c) => selectedCats[c]).length;
      box.checked = on === members.length;
      box.indeterminate = on > 0 && on < members.length;
    });
    root.querySelectorAll("[data-category]").forEach((box) => (box.checked = selectedCats[Number(box.dataset.category)]));
    root.querySelectorAll("[data-preset]").forEach((button) => {
      const preset = button.dataset.preset;
      const matches = selectedCats.every((on, c) => on === (preset === "all" || (preset === "weapons" && groupOf[c] === WEAPONS)));
      button.setAttribute("aria-pressed", String(matches));
    });
  }

  function paintBusiest() {
    const row = (attribute, id, name, detail, value) =>
      `<li><button type="button" ${attribute}="${id}"><span>${esc(name)}<small>${esc(detail)}</small></span><b>${value}</b></button></li>`;
    const hoodView = view === "hoods";
    $("#crime-top-title").textContent = hoodView ? "Neighborhoods with the most reports per square mile" : "Intersections with the most reports";
    $("#crime-busiest").innerHTML = hoodView
      ? hoodOrder.slice(0, 8).map((h) => row("data-hood", h, hoods[h].properties.name, `${number(hoodTotals[h])} offenses`, densityLabel(densities[h]))).join("")
      : places.slice(0, 8).map((i) => row("data-place", i, meta.places[i][2], meta.places[i][3], number(totals[i]))).join("");
  }

  /* ---------- one intersection ---------- */

  function incidentsAt(place) {
    const incidents = [];
    const summary = new Map();
    let id = 0;
    for (const year of yearRange().reverse()) {
      const data = years.get(year);
      if (!data) continue;
      let last = -1;
      for (let i = data.start[place]; i < data.start[place + 1]; i++) {
        if (!(data.status[i] & 128)) id++; // high bit: same incident as the row above
        const category = data.category[i];
        if (!selectedCats[category]) continue;
        summary.set(category, (summary.get(category) || 0) + 1);
        if (last !== id) {
          incidents.push({ year, minute: data.minute[i], offenses: [] });
          last = id;
        }
        incidents[incidents.length - 1].offenses.push({
          category,
          description: meta.descriptions[data.description[i]],
          charge: meta.descriptions[data.charge[i]],
          status: meta.statuses[data.status[i] & 127],
        });
      }
    }
    return { incidents, summary: [...summary].sort((a, b) => b[1] - a[1]) };
  }

  const categoryName = (c) => CATEGORY_NAMES[meta.categories[c]] || sentence(meta.categories[c]);
  const dot = (c) => `<i class="crime-key" style="background:${GROUPS[groupOf[c]].color}"></i>`;

  function incidentMarkup({ year, minute, offenses }) {
    const when = dateFormat.format(Date.UTC(year, 0, 1) + minute * 60000);
    const rows = offenses.map(
      (o) =>
        `<p class="crime-offense">${dot(o.category)}${esc(sentence(o.description))}</p>` +
        `<p class="crime-detail">${esc(categoryName(o.category))}. Case ${esc(o.status.toLowerCase())}.` +
        `${o.charge === o.description ? "" : ` Charge listed: ${esc(sentence(o.charge))}.`}</p>`
    );
    return `<li><p class="crime-when">${when}</p>${rows.join("")}</li>`;
  }

  const summaryList = (summary) =>
    `<ul class="crime-summary">${summary.slice(0, 5).map(([c, n]) => `<li>${dot(c)}<span>${esc(categoryName(c))}</span><b>${number(n)}</b></li>`).join("")}</ul>`;

  const panelHead = (title, text) => `
    <div class="crime-panel-head">
      <div><h3 tabindex="-1">${esc(title)}</h3><p>${text}</p></div>
      <button type="button" class="crime-close">Close</button>
    </div>`;

  function placePanel(place) {
    const [, , name, hood] = meta.places[place];
    const { incidents, summary } = incidentsAt(place);
    const count = summary.reduce((sum, [, n]) => sum + n, 0);
    const text = `${hood ? `${esc(hood)}. ` : ""}${number(count)} ${count === 1 ? "offense" : "offenses"}, ${rangeLabel()}.`;
    return (
      panelHead(name || "Unnamed location", text) +
      (count
        ? `${summaryList(summary)}<ol class="crime-incidents">${incidents.slice(0, shown).map(incidentMarkup).join("")}</ol>`
        : "<p>Nothing here matches the current filters.</p>") +
      (incidents.length > shown ? `<button type="button" class="crime-more">Show more (${number(incidents.length - shown)} left)</button>` : "")
    );
  }

  function hoodPanel(h) {
    const byCategory = new Map();
    const byPlace = new Map();
    for (const year of yearRange()) {
      const data = years.get(year);
      for (let i = 0; i < data.n; i++) {
        if (data.hood[i] !== h || !selectedCats[data.category[i]]) continue;
        byCategory.set(data.category[i], (byCategory.get(data.category[i]) || 0) + 1);
        byPlace.set(data.place[i], (byPlace.get(data.place[i]) || 0) + 1);
      }
    }
    const top = (map_) => [...map_].sort((a, b) => b[1] - a[1]);
    const { name, sqmi } = hoods[h].properties;
    const count = hoodTotals[h];
    const text = `${number(count)} ${count === 1 ? "offense" : "offenses"}, ${rangeLabel()}, across ${sqmi.toFixed(2)} square miles.`;
    if (!count) return panelHead(name, text) + "<p>Nothing here matches the current filters.</p>";
    const corners = top(byPlace)
      .slice(0, 5)
      .map(([i, n]) => `<li><button type="button" data-place="${i}"><span>${esc(meta.places[i][2])}</span><b>${number(n)}</b></button></li>`);
    return `${panelHead(name, text)}
      <p class="crime-density"><b>${densityLabel(densities[h])}</b> per square mile, ranked ${hoodOrder.indexOf(h) + 1} of ${hoodOrder.length}</p>
      ${summaryList(top(byCategory))}
      <h4>Busiest intersections here</h4>
      <ul class="crime-corners">${corners.join("")}</ul>`;
  }

  function paintPanel() {
    const panel = $("#crime-panel");
    panel.hidden = selected === null;
    panel.setAttribute("aria-label", view === "hoods" ? "The selected neighborhood" : "Offenses at the selected intersection");
    if (map?.getLayer("selected")) {
      map.setFilter("selected", ["==", ["get", "i"], view === "places" ? (selected ?? -1) : -1]);
      map.setFilter("hood-selected", ["==", ["get", "i"], view === "hoods" ? (selected ?? -1) : -1]);
    }
    if (selected !== null) panel.innerHTML = view === "hoods" ? hoodPanel(selected) : placePanel(selected);
  }

  const wide = () => matchMedia("(min-width: 861px)").matches;

  function select(id, { fly = false } = {}) {
    selected = id;
    shown = PAGE;
    paintPanel();
    $("#crime-panel").scrollTop = 0;
    if (!fly || !map || id === null) return;
    if (view === "places") {
      const [lon, lat] = meta.places[id];
      map.flyTo({ center: [lon, lat], zoom: 15, offset: wide() ? [-170, 0] : [0, 0] });
    } else {
      const points = hoods[id].geometry.coordinates.flat(2);
      const lons = points.map((p) => p[0]);
      const lats = points.map((p) => p[1]);
      map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
        padding: { top: 40, bottom: 40, left: 40, right: wide() ? 400 : 40 },
        maxZoom: 14,
      });
    }
  }

  function setView(next) {
    if (view === next) return;
    view = next;
    selected = null;
    root.querySelectorAll("[data-view]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
    paintView();
  }

  /* ---------- interface ---------- */

  function buildControls() {
    groupOf = meta.categories.map((name) => {
      const found = GROUPS.findIndex((group) => group.match.includes(name));
      return found === -1 ? GROUPS.length - 1 : found;
    });
    selectedCats = meta.categories.map(() => true);

    const available = Object.keys(meta.years);
    const options = available.map((y) => `<option>${y}</option>`).join("");
    $("#crime-from").innerHTML = options;
    $("#crime-to").innerHTML = options;
    $("#crime-from").value = $("#crime-to").value = available[available.length - 1];

    const only = (c, name) => `<button type="button" class="crime-only" data-only="${c}" aria-label="Show only ${esc(name)}">only</button>`;
    $("#crime-categories").innerHTML = GROUPS.map((group, g) => {
      const members = meta.categories.map((_, c) => c).filter((c) => groupOf[c] === g);
      const single = members.length < 2;
      const toggle = single
        ? '<span class="crime-expand"></span>'
        : `<button type="button" class="crime-expand" aria-expanded="false" aria-controls="crime-list-${g}" aria-label="List the offenses under ${group.name}"></button>`;
      const items = single ? "" : `<ul id="crime-list-${g}" hidden>${members
        .map(
          (c) => `<li><label><input type="checkbox" data-category="${c}"><span>${esc(categoryName(c))}</span></label>
            ${only(c, categoryName(c))}<span class="crime-count" data-count="${c}"></span></li>`
        )
        .join("")}</ul>`;
      return `<div class="crime-group">
        <div class="crime-group-head">
          <label><input type="checkbox" data-group="${g}"><i class="crime-key" style="background:${group.color}"></i><span>${group.name}</span></label>
          <span class="crime-count" data-count="${members.join(",")}"></span>${toggle}
        </div>
        ${items}
      </div>`;
    }).join("");

    // The category list is a fixed column on wide screens and a drop-down on narrow ones.
    const media = matchMedia("(min-width: 861px)");
    const fitFilters = () => {
      $("#crime-filters").open = media.matches;
      $("#crime-filters summary").tabIndex = media.matches ? -1 : 0;
    };
    media.addEventListener("change", fitFilters);
    fitFilters();

    root.addEventListener("change", (event) => {
      const { target } = event;
      if (target.dataset.category !== undefined) selectedCats[Number(target.dataset.category)] = target.checked;
      else if (target.dataset.group !== undefined) {
        const g = Number(target.dataset.group);
        selectedCats = selectedCats.map((on, c) => (groupOf[c] === g ? target.checked : on));
      } else if (target.id === "crime-from") {
        if (Number(target.value) > Number($("#crime-to").value)) $("#crime-to").value = target.value;
      } else if (target.id === "crime-to") {
        if (Number(target.value) < Number($("#crime-from").value)) $("#crime-from").value = target.value;
      } else return;
      update();
    });

    root.addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      if (button.dataset.preset) {
        const preset = button.dataset.preset;
        selectedCats = selectedCats.map((_, c) => preset === "all" || (preset === "weapons" && groupOf[c] === WEAPONS));
        update();
      } else if (button.dataset.only !== undefined) {
        selectedCats = selectedCats.map((_, c) => c === Number(button.dataset.only));
        update();
      } else if (button.dataset.view) {
        setView(button.dataset.view);
      } else if (button.hasAttribute("aria-expanded")) {
        const open = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(open));
        document.getElementById(button.getAttribute("aria-controls")).hidden = !open;
      } else if (button.dataset.place !== undefined || button.dataset.hood !== undefined) {
        if (button.dataset.place !== undefined) setView("places");
        select(Number(button.dataset.place ?? button.dataset.hood), { fly: true });
        $(".crime-stage").scrollIntoView({ block: "nearest" });
        $("#crime-panel h3").focus({ preventScroll: true });
      } else if (button.classList.contains("crime-close")) {
        select(null);
      } else if (button.classList.contains("crime-more")) {
        const scroll = $("#crime-panel").scrollTop;
        shown += PAGE;
        paintPanel();
        $("#crime-panel").scrollTop = scroll;
      }
    });

    root.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && selected !== null) select(null);
    });
  }

  /* ---------- map ---------- */

  async function basemap() {
    const plain = { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#ece6d2" } }] };
    try {
      const response = await fetch(BASEMAP);
      if (!response.ok) return plain;
      const style = await response.json();
      for (const layer of style.layers) {
        const source = layer["source-layer"];
        if (layer.type === "background") layer.paint = { "background-color": "#f1ecd9" };
        else if (layer.type === "fill" && source === "water") layer.paint["fill-color"] = "#bccbc0";
        else if (layer.type === "fill" && (source === "park" || source === "landcover")) layer.paint["fill-color"] = "#dfe0c0";
      }
      return style;
    } catch {
      return plain;
    }
  }

  async function buildMap() {
    await Promise.all([
      load("link", { rel: "stylesheet", href: `${LIBRARY}.css`, integrity: HASHES.css, crossOrigin: "anonymous" }),
      load("script", { src: `${LIBRARY}.js`, integrity: HASHES.js, crossOrigin: "anonymous" }),
    ]);
    const { maplibregl } = window;
    map = new maplibregl.Map({
      container: $("#crime-canvas"),
      style: await basemap(),
      bounds: CITY,
      fitBoundsOptions: { padding: 12 },
      maxBounds: [[-83.65, 42.05], [-82.55, 42.65]],
      cooperativeGestures: true,
      dragRotate: false,
      pitchWithRotate: false,
      attributionControl: false,
    });
    map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-left"); // the panel covers the right
    map.touchZoomRotate.disableRotation();
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-left");
    await new Promise((resolve) => map.once("load", resolve));

    const radius = ["interpolate", ["linear"], ["zoom"],
      ...SIZES.flatMap(([zoom, min, k]) => [zoom, ["max", min, ["*", k, ["get", "r"]]]])];
    const empty = { type: "FeatureCollection", features: [] };
    const labels = map.getStyle().layers.find((layer) => layer.type === "symbol")?.id; // keep names above the fill
    map.addSource("hoods", { type: "geojson", data: empty });
    map.addLayer({ id: "hood-fill", type: "fill", source: "hoods", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.86 } }, labels);
    map.addLayer({ id: "hood-line", type: "line", source: "hoods", paint: { "line-color": "#fcf9ee", "line-width": 0.9 } }, labels);
    map.addLayer({ id: "hood-selected", type: "line", source: "hoods", filter: ["==", ["get", "i"], -1], paint: { "line-color": "#1d2b22", "line-width": 3 } });
    map.addSource("places", { type: "geojson", data: empty });
    map.addLayer({
      id: "places",
      type: "circle",
      source: "places",
      layout: { "circle-sort-key": ["-", 0, ["get", "n"]] }, // small dots on top
      paint: {
        "circle-radius": radius,
        "circle-color": ["match", ["get", "g"], 0, GROUPS[0].color, 1, GROUPS[1].color, 2, GROUPS[2].color, GROUPS[3].color],
        "circle-opacity": 0.68,
        "circle-stroke-color": "#fcf9ee",
        "circle-stroke-width": 0.7,
      },
    });
    map.addLayer({
      id: "selected",
      type: "circle",
      source: "places",
      filter: ["==", ["get", "i"], -1],
      paint: { "circle-radius": radius, "circle-opacity": 0, "circle-stroke-color": "#1d2b22", "circle-stroke-width": 3 },
    });
    map.on("zoomend", () => view === "places" && places && paintKey());

    // In the dot view, take the nearest dot within a few pixels so small dots are easy to hit.
    const pick = (point) => {
      if (view === "hoods") return map.queryRenderedFeatures(point, { layers: ["hood-fill"] })[0];
      const box = [[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]];
      const distance = (f) => {
        const p = map.project(f.geometry.coordinates);
        return Math.hypot(p.x - point.x, p.y - point.y);
      };
      return map.queryRenderedFeatures(box, { layers: ["places"] }).sort((a, b) => distance(a) - distance(b))[0];
    };
    const hover = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10, className: "crime-popup" });
    map.on("mousemove", (event) => {
      const feature = pick(event.point);
      map.getCanvas().style.cursor = feature ? "pointer" : "";
      if (!feature) return hover.remove();
      const { i } = feature.properties;
      const text = view === "hoods"
        ? `${hoods[i].properties.name}: ${densityLabel(densities[i])} per square mile`
        : `${meta.places[i][2]}: ${number(totals[i])} ${totals[i] === 1 ? "offense" : "offenses"}`;
      hover.setLngLat(view === "hoods" ? event.lngLat : feature.geometry.coordinates).setText(text).addTo(map);
    });
    map.on("mouseout", () => hover.remove());
    map.on("click", (event) => {
      const feature = pick(event.point);
      if (feature) select(feature.properties.i);
    });
  }

  async function start() {
    try {
      await Promise.all(["meta", "hoods"].map((name) => load("script", { src: `crime/data/${name}.js` })));
    } catch {
      $("#crime-status").textContent = "The crime data could not be loaded. Check that the crime/data folder is next to this page.";
      return;
    }
    meta = window.CRIME_META;
    hoods = window.CRIME_HOODS.features;
    buildControls();
    const updated = new Date(`${meta.updated}T00:00:00Z`);
    document.querySelector("#crime-updated").textContent = new Intl.DateTimeFormat("en-US", { dateStyle: "long", timeZone: "UTC" }).format(updated);
    const mapReady = buildMap().catch((error) => {
      console.warn(error);
      map = undefined;
      $("#crime-canvas").innerHTML = '<p class="crime-error">The map could not load. Check your connection and reload the page. The list below the map still works.</p>';
    });
    await update();
    await mapReady;
    if (map && places) {
      paintMap();
      paintKey();
    }
  }

  // The data and map library are large, so wait until the section is close.
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      start();
    },
    { rootMargin: "800px" }
  );
  observer.observe(root);
})();

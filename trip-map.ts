#!/usr/bin/env node
/**
 * trip-map.ts — turn an Apple Photos album into a route map.
 *
 *   osxphotos query --album "Europa 2026" --json > trip.json
 *   node trip-map.ts trip.json -o europa.html
 *
 * or with the Swift exporter in PhotosAlbum/ (fills "place" by reverse geocoding):
 *   PhotosAlbum/.build/release/photos-album "Europa 2026" > trip.json
 *
 * or as a pipe:
 *   osxphotos query --album "Europa 2026" --json | node trip-map.ts - -o europa.html
 *
 * Several inputs are merged, e.g. extra stops without photos:
 *   node trip-map.ts trip.json extra.json -o europa.html
 *   extra.json: [{ "date": "2026-07-05T12:00:00+02:00", "latitude": 48.58, "longitude": 7.75, "place": "Strasburg", "manual": true }]
 *
 * Requires Node 22.18+ / 23.6+ (native TypeScript), or run with `npx tsx trip-map.ts`.
 * No npm dependencies. The generated HTML loads Leaflet from a CDN.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

type Photo = {
  date?: string;
  latitude?: number | null;
  longitude?: number | null;
  place?: unknown;
  manual?: boolean;
};

type Stop = {
  lat: number;
  lon: number;
  name: string;
  first: string;
  last: string;
  count: number;
  manual: boolean;
};

const HELP = `Usage: node trip-map.ts <trip.json | -> [more.json ...] [options]

Inputs are merged and sorted by date. Records with "manual": true are stops
without photos: they are never dropped by --min-photos and show no photo count.

Options:
  -o, --output <file>      Output HTML file (default: trip-map.html)
  -t, --title <text>       Page title (default: "Trip")
  -r, --radius <km>        Photos closer than this to the current stop merge into it (default: 20)
  -m, --min-photos <n>     Drop stops with fewer photos, e.g. stray shots from the road (default: 1)
      --rename <old=new>   Rename a stop; "old" is its number or current name; repeatable
      --names <file>       Read renames from a text file, one "old = new" per line, # for comments
      --write-names <file> Write a names template with every stop listed, then edit and pass it to --names
      --skip <what>        Leave out a stop: its number from the list printed without --skip,
                           a range like 3-5, or its name; repeatable
      --loop               Draw a final arrow from the last stop back to the first
      --carto-key <key>    CARTO Basemaps API key (or env CARTO_API_KEY); without it OpenStreetMap tiles are used
  -h, --help               Show this help

Map tiles:
  CARTO needs a free key (carto.com/basemaps/apikey). Without one, OpenStreetMap tiles
  are used; OSM may refuse pages opened as file://, so serve the folder locally:
    npx serve .   (then open http://localhost:3000/trip-map.html)`;

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    output: { type: "string", short: "o", default: "trip-map.html" },
    title: { type: "string", short: "t", default: "Trip" },
    radius: { type: "string", short: "r", default: "20" },
    "min-photos": { type: "string", short: "m", default: "1" },
    rename: { type: "string", multiple: true, default: [] },
    names: { type: "string" },
    "write-names": { type: "string" },
    skip: { type: "string", multiple: true, default: [] },
    loop: { type: "boolean", default: false },
    "carto-key": { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (opts.help || positionals.length === 0) {
  console.log(HELP);
  process.exit(opts.help ? 0 : 1);
}

const radiusKm = Number(opts.radius);
const minPhotos = Number(opts["min-photos"]);
if (!Number.isFinite(radiusKm) || radiusKm <= 0) fail(`--radius must be a positive number, got "${opts.radius}"`);
if (!Number.isInteger(minPhotos) || minPhotos < 1) fail(`--min-photos must be a positive integer, got "${opts["min-photos"]}"`);

// Renames by stop number ("3") or by label ("Stop 3", "Paris"). The file goes first, --rename overrides it.
const renameByNum = new Map<number, string>();
const renameByLabel = new Map<string, string>();
function addRename(line: string, where: string): void {
  const i = line.indexOf("=");
  const key = i > 0 ? line.slice(0, i).trim() : "";
  const value = i > 0 ? line.slice(i + 1).replace(/\s+#.*$/, "").trim() : "";
  if (!key || !value) fail(`${where}: expected "old = new", got "${line}"`);
  if (/^\d+$/.test(key)) renameByNum.set(Number(key), value);
  else renameByLabel.set(key.toLowerCase(), value);
}
if (opts.names) {
  if (!existsSync(opts.names)) fail(`--names: file not found: ${opts.names}`);
  readFileSync(opts.names, "utf8").split(/\r?\n/).forEach((raw, n) => {
    const line = raw.trim();
    if (line && !line.startsWith("#")) addRename(line, `${opts.names}:${n + 1}`);
  });
}
for (const r of opts.rename ?? []) addRename(r, "--rename");

const raw: Photo[] = positionals.flatMap((file) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(file === "-" ? readFileSync(0, "utf8") : readFileSync(file, "utf8"));
  } catch (e) {
    fail(`${file}: not readable as JSON (${(e as Error).message})`);
  }
  if (!Array.isArray(parsed)) fail(`${file}: expected a JSON array of photos.`);
  return parsed as Photo[];
});

const photos = raw
  .filter((p) => isCoord(p.latitude, p.longitude) && p.date && !Number.isNaN(Date.parse(p.date)))
  .sort((a, b) => Date.parse(a.date!) - Date.parse(b.date!));

const skipped = raw.length - photos.length;
if (photos.length === 0) fail("No photos with GPS location and date found in the input.");

const allStops = clusterize(photos, radiusKm)
  .filter((s) => s.count >= minPhotos || s.manual)
  .map((s, i) => {
    const label = s.name || `Stop ${i + 1}`;
    const byNum = renameByNum.get(i + 1);
    const name = (byNum && byNum !== label ? byNum : undefined) ?? renameByLabel.get(label.toLowerCase()) ?? label;
    return { ...s, label, name };
  });

if (opts["write-names"]) {
  const file = opts["write-names"];
  if (existsSync(file)) fail(`--write-names: ${file} already exists, not overwriting it.`);
  const lines = [
    "# Stop names for trip-map.ts. Edit the right-hand side, then run with --names " + file,
    "# Left-hand side is the stop number from the terminal list. Lines starting with # are ignored.",
    "",
    ...allStops.map((s, i) => `${i + 1} = ${s.name}`.padEnd(32) + `# ${s.first.slice(0, 10)}, ${s.manual && !s.count ? "manual" : s.count + " photos"}`),
  ];
  writeFileSync(file, lines.join("\n") + "\n");
  console.error(`Wrote names template ${file}`);
}

// --skip uses the numbering of the full list, so numbers stay stable while you experiment.
const skipNums = new Set<number>();
const skipNames = new Set<string>();
for (const raw of opts.skip ?? []) {
  for (const part of raw.split(",").map((x) => x.trim()).filter(Boolean)) {
    const range = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (range) {
      for (let n = Number(range[1]); n <= Number(range[2]); n++) skipNums.add(n);
    } else if (/^\d+$/.test(part)) {
      skipNums.add(Number(part));
    } else {
      skipNames.add(part.toLowerCase());
    }
  }
}
for (const n of skipNums) {
  if (n < 1 || n > allStops.length) fail(`--skip ${n}: there are only ${allStops.length} stops.`);
}
for (const name of skipNames) {
  if (!allStops.some((s) => s.name.toLowerCase() === name || s.label.toLowerCase() === name)) {
    fail(`--skip "${name}": no stop with that name.`);
  }
}
const isSkipped = (s: (typeof allStops)[number], i: number) =>
  skipNums.has(i + 1) || skipNames.has(s.name.toLowerCase()) || skipNames.has(s.label.toLowerCase());
const stops = allStops.filter((s, i) => !isSkipped(s, i));

const cartoKey = (opts["carto-key"] ?? process.env.CARTO_API_KEY ?? "").trim();
writeFileSync(opts.output!, renderHtml(stops, opts.title!, opts.loop!, cartoKey));

console.error(
  `${photos.length} photos -> ${stops.length} stops` +
    (stops.length < allStops.length ? ` (${allStops.length - stops.length} skipped by --skip)` : "") +
    (skipped ? ` (${skipped} skipped: no GPS or date)` : "") +
    `\nWrote ${opts.output}` +
    (cartoKey ? " (CARTO tiles)" : " (OpenStreetMap tiles; open it via a local server, see --help)"),
);
for (const [i, s] of allStops.entries()) {
  const mark = isSkipped(s, i) ? "  [skipped]" : "";
  console.error(`  ${String(i + 1).padStart(2)}. ${s.name}  (${s.manual && !s.count ? "manual" : s.count + " photos"}, ${s.first.slice(0, 10)})${mark}`);
}

// ---------------------------------------------------------------------------

function clusterize(sorted: Photo[], radius: number): Stop[] {
  type Acc = {
    lat: number; lon: number; n: number; names: Map<string, number>;
    first: string; last: string; count: number; manual: boolean;
  };
  const out: Acc[] = [];
  let cur: Acc | undefined;

  for (const p of sorted) {
    const lat = p.latitude!, lon = p.longitude!;
    if (cur && haversineKm(cur.lat, cur.lon, lat, lon) <= radius) {
      cur.n++;
      cur.lat += (lat - cur.lat) / cur.n; // running mean = cluster centroid
      cur.lon += (lon - cur.lon) / cur.n;
      cur.last = p.date!;
    } else {
      cur = { lat, lon, n: 1, names: new Map(), first: p.date!, last: p.date!, count: 0, manual: false };
      out.push(cur);
    }
    if (p.manual) cur.manual = true;
    else cur.count++;
    const n = placeName(p.place);
    if (n) cur.names.set(n, (cur.names.get(n) ?? 0) + 1);
  }

  return out.map((a) => ({
    lat: a.lat,
    lon: a.lon,
    name: [...a.names.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] ?? "",
    first: a.first,
    last: a.last,
    count: a.count,
    manual: a.manual,
  }));
}

/**
 * osxphotos place: { name, names: { city: [...], area_of_interest: [...], ... } } — be defensive.
 * photos-album (Swift) writes the same shape with source: "clgeocoder"; there area_of_interest is
 * often a landmark or square, so the city goes first.
 */
function placeName(place: unknown): string {
  if (!place) return "";
  if (typeof place === "string") return place.split(",")[0].trim();
  if (typeof place !== "object") return "";
  const p = place as { name?: unknown; names?: Record<string, unknown>; source?: unknown };
  const pick = (k: string) => {
    const v = p.names?.[k];
    return Array.isArray(v) && typeof v[0] === "string" ? v[0] : "";
  };
  const [first, second] = p.source === "clgeocoder" ? ["city", "area_of_interest"] : ["area_of_interest", "city"];
  return (
    pick(first) ||
    pick(second) ||
    pick("sub_administrative_area") ||
    (typeof p.name === "string" ? p.name.split(",")[0].trim() : "")
  );
}

function isCoord(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === "number" && typeof lon === "number" &&
    Math.abs(lat) <= 90 && Math.abs(lon) <= 180 &&
    !(lat === 0 && lon === 0)
  );
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}

function fail(msg: string): never {
  console.error(`trip-map: ${msg}`);
  process.exit(1);
}

function escHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function renderHtml(stops: Stop[], title: string, loop: boolean, cartoKey: string): string {
  const data = JSON.stringify({ stops, loop, cartoKey }).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="pl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escHtml(title)}</title>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400;12..96,600&display=swap" rel="stylesheet">
<style>
  :root {
    --bg: #f6f7f5; --panel: #ffffff; --ink: #1d2321; --muted: #5d6662;
    --route: #0f6e56; --route-ink: #ffffff; --line: #dde2de;
    color-scheme: light;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #141816; --panel: #1b201e; --ink: #e8ece9; --muted: #9aa49f;
      --route: #5dcaa5; --route-ink: #06261d; --line: #2c3330;
      color-scheme: dark;
    }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; margin: 0; }
  body {
    display: grid; grid-template-columns: 300px 1fr; background: var(--bg); color: var(--ink);
    font-family: "Bricolage Grotesque", ui-sans-serif, system-ui, -apple-system, sans-serif;
  }
  aside { background: var(--panel); border-right: 1px solid var(--line); overflow-y: auto; padding: 28px 20px; }
  h1 { font-size: 28px; font-weight: 600; line-height: 1.1; margin: 0 0 6px; letter-spacing: -0.01em; }
  .meta { color: var(--muted); font-size: 14px; margin: 0 0 24px; }
  ol { list-style: none; margin: 0; padding: 0; position: relative; }
  ol::before { content: ""; position: absolute; left: 13px; top: 14px; bottom: 14px; width: 2px; background: var(--line); }
  li button {
    all: unset; box-sizing: border-box; display: grid; grid-template-columns: 28px 1fr; gap: 12px;
    width: 100%; padding: 8px 6px 8px 0; cursor: pointer; border-radius: 8px; position: relative;
  }
  li button:hover .name { color: var(--route); }
  li button:focus-visible { outline: 2px solid var(--route); outline-offset: 2px; }
  .num {
    width: 28px; height: 28px; border-radius: 50%; background: var(--route); color: var(--route-ink);
    display: grid; place-items: center; font-size: 13px; font-weight: 600; box-shadow: 0 0 0 3px var(--panel);
  }
  .name { font-size: 16px; line-height: 1.3; }
  .when { color: var(--muted); font-size: 13px; }
  #map { height: 100%; }
  .osm-dark .leaflet-tile-pane { filter: invert(1) hue-rotate(180deg) brightness(0.85) contrast(0.9); }
  .pin {
    width: 26px; height: 26px; border-radius: 50%; background: var(--route); color: var(--route-ink);
    border: 2px solid var(--panel); display: grid; place-items: center;
    font: 600 12px "Bricolage Grotesque", system-ui, sans-serif;
  }
  .leaflet-tooltip.label {
    background: var(--panel); color: var(--ink); border: 1px solid var(--line); box-shadow: none;
    font: 13px "Bricolage Grotesque", system-ui, sans-serif; padding: 2px 6px;
  }
  .leaflet-tooltip.label::before { display: none; }
  /* Poster (#plakat): a layout for a screenshot to keep in Apple Photos. Header above a full-width map. */
  .poster-head { display: none; }
  body.poster { grid-template-columns: 1fr; grid-template-rows: auto 1fr; }
  body.poster aside, body.poster .leaflet-control-zoom { display: none; }
  body.poster .poster-head {
    display: block; padding: 40px 48px 32px; background: var(--panel); border-bottom: 1px solid var(--line);
  }
  .poster-head h1 { font-size: 52px; margin-bottom: 10px; }
  .poster-head p { margin: 0; color: var(--muted); font-size: 22px; line-height: 1.4; }
  /* The poster uses fractional zoom, which leaves hairline seams between scaled tiles: overlap them
     by half a pixel, blending normally (Leaflet's plus-lighter would turn the overlap into a bright line). */
  body.poster .leaflet-container img.leaflet-tile {
    mix-blend-mode: normal; width: 256.5px !important; height: 256.5px !important;
  }
  @media (max-width: 720px) {
    body { grid-template-columns: 1fr; grid-template-rows: 60vh auto; }
    aside { order: 2; border-right: 0; border-top: 1px solid var(--line); }
  }
</style>
</head>
<body>
<header class="poster-head">
  <h1>${escHtml(title)}</h1>
  <p id="poster-dates"></p>
  <p id="poster-stats"></p>
</header>
<aside>
  <h1>${escHtml(title)}</h1>
  <p class="meta" id="meta"></p>
  <ol id="list"></ol>
</aside>
<div id="map" role="region" aria-label="Mapa trasy"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
const { stops, loop, cartoKey } = ${data};
// #plakat in the address switches to the poster layout; map options differ, so reload on change.
const poster = location.hash === "#plakat";
if (poster) document.body.classList.add("poster");
addEventListener("hashchange", () => location.reload());
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
const css = getComputedStyle(document.documentElement);
const fmt = new Intl.DateTimeFormat(navigator.language, { day: "numeric", month: "short" });
const esc = (s) => s.replace(/[&<>"']/g, (c) => "&#" + c.charCodeAt(0) + ";");

// Poster: fit the route exactly (fractional zoom), no fade-in that would leave tiles at uneven brightness.
const map = L.map("map", poster ? { zoomSnap: 0, fadeAnimation: false } : { zoomSnap: 0.25 });
const osmAttr = '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

// Everything theme-dependent lives here so it can follow a live system/browser theme change.
// Declared before applyTheme() first runs (no TDZ); route lines are added to routeLines later.
let tiles = null;
let routeColor = "";
const routeLines = [];
let viewReady = false; // set after the first fitBounds; arrowheads need a positioned map

function applyTheme() {
  const dark = darkQuery.matches;
  if (tiles) map.removeLayer(tiles);
  if (cartoKey) {
    tiles = L.tileLayer("https://{s}.basemaps.cartocdn.com/" + (dark ? "dark_all" : "light_all") + "/{z}/{x}/{y}{r}.png?key=" + encodeURIComponent(cartoKey), {
      maxZoom: 19, subdomains: "abcd",
      attribution: osmAttr + ' &copy; <a href="https://carto.com/attributions">CARTO</a>',
    }).addTo(map);
  } else {
    tiles = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: osmAttr }).addTo(map);
    document.body.classList.toggle("osm-dark", dark);
  }
  routeColor = css.getPropertyValue("--route").trim();
  for (const line of routeLines) line.setStyle({ color: routeColor });
  if (viewReady) drawHeads();
}
applyTheme();
darkQuery.addEventListener("change", applyTheme);

const legs = [];
for (let i = 0; i < stops.length - 1; i++) legs.push([stops[i], stops[i + 1]]);
if (loop && stops.length > 2) legs.push([stops[stops.length - 1], stops[0]]);

// Gently curved legs so A->B and B->A don't overlap.
function curve(a, b, n = 24) {
  const dx = b.lon - a.lon, dy = b.lat - a.lat, k = 0.15;
  const cx = (a.lon + b.lon) / 2 - dy * k, cy = (a.lat + b.lat) / 2 + dx * k;
  const pts = [];
  for (let t = 0; t <= 1.0001; t += 1 / n) {
    const u = 1 - t;
    pts.push([u * u * a.lat + 2 * u * t * cy + t * t * b.lat, u * u * a.lon + 2 * u * t * cx + t * t * b.lon]);
  }
  return pts;
}

const curves = legs.map(([a, b]) => curve(a, b));
curves.forEach((pts) => routeLines.push(L.polyline(pts, { color: routeColor, weight: 3, opacity: 0.9, lineCap: "round" }).addTo(map)));

// Arrowheads are drawn in screen space so they stay the same size at every zoom.
const heads = L.layerGroup().addTo(map);
function drawHeads() {
  heads.clearLayers();
  for (const pts of curves) {
    const P = pts.map((p) => map.latLngToLayerPoint(p));
    const end = P[P.length - 1];
    let j = P.length - 2;
    while (j > 0 && P[j].distanceTo(end) < 26) j--;
    const tail = P[j], d = end.distanceTo(tail);
    if (d < 1) continue;
    const ux = (end.x - tail.x) / d, uy = (end.y - tail.y) / d;
    const tip = L.point(end.x - ux * 15, end.y - uy * 15); // stop short of the pin
    const base = L.point(tip.x - ux * 12, tip.y - uy * 12);
    const tri = [tip, L.point(base.x - uy * 6, base.y + ux * 6), L.point(base.x + uy * 6, base.y - ux * 6)]
      .map((p) => map.layerPointToLatLng(p));
    L.polygon(tri, { color: routeColor, fillColor: routeColor, fillOpacity: 1, weight: 1, interactive: false }).addTo(heads);
  }
}
map.on("zoomend viewreset", drawHeads);

const markers = stops.map((s, i) => {
  const when = fmt.format(new Date(s.first)) + (s.first.slice(0, 10) !== s.last.slice(0, 10) ? " – " + fmt.format(new Date(s.last)) : "");
  const m = L.marker([s.lat, s.lon], {
    icon: L.divIcon({ className: "", html: '<div class="pin">' + (i + 1) + "</div>", iconSize: [26, 26], iconAnchor: [13, 13] }),
    title: s.name,
  }).addTo(map);
  m.bindTooltip(esc(s.name), { permanent: true, direction: "right", offset: [14, 0], className: "label" });
  const photosTxt = s.count ? s.count + " zdj." : "bez zdjęć";
  m.bindPopup("<strong>" + esc(s.name) + "</strong><br>" + esc(when) + "<br>" + photosTxt);

  const li = document.createElement("li");
  const btn = document.createElement("button");
  btn.innerHTML = '<span class="num"></span><span><div class="name"></div><div class="when"></div></span>';
  btn.querySelector(".num").textContent = i + 1;
  btn.querySelector(".name").textContent = s.name;
  btn.querySelector(".when").textContent = when + ", " + photosTxt;
  btn.addEventListener("click", () => { map.flyTo([s.lat, s.lon], 11, { duration: 0.8 }); m.openPopup(); });
  li.appendChild(btn);
  document.getElementById("list").appendChild(li);
  return m;
});

const total = stops.reduce((n, s) => n + s.count, 0);
const km = legs.reduce((sum, [a, b]) => sum + map.distance([a.lat, a.lon], [b.lat, b.lon]) / 1000, 0);
const stats = stops.length + " przystanków, " + total + " zdjęć, ok. " + Math.round(km).toLocaleString() + " km w linii prostej";
document.getElementById("meta").textContent = stats;

if (poster) {
  document.getElementById("poster-dates").textContent = new Intl.DateTimeFormat(navigator.language, { day: "numeric", month: "long", year: "numeric" })
    .formatRange(new Date(stops[0].first), new Date(stops[stops.length - 1].last));
  document.getElementById("poster-stats").textContent = stats;
}

// Poster: margin of 12% of the map's shorter side, plus room for the labels right of the pins.
const pad = poster ? Math.round(Math.min(map.getSize().x, map.getSize().y) * 0.12) + 20 : 50;
map.fitBounds(L.featureGroup(markers).getBounds(), { paddingTopLeft: [pad, pad], paddingBottomRight: [pad + (poster ? 90 : 0), pad] });
drawHeads();
viewReady = true;

// Poster: move a label to the left of its pin when it would cover another pin.
if (poster) {
  markers.forEach((m, i) => {
    const p = map.latLngToContainerPoint(m.getLatLng());
    const w = m.getTooltip().getElement().offsetWidth;
    const covers = markers.some((o, j) => {
      const q = map.latLngToContainerPoint(o.getLatLng());
      return j !== i && q.x > p.x && q.x - 13 < p.x + 14 + w && Math.abs(q.y - p.y) < 26;
    });
    if (covers) m.unbindTooltip().bindTooltip(esc(stops[i].name), { permanent: true, direction: "left", offset: [-14, 0], className: "label" });
  });
}
</script>
</body>
</html>
`;
}

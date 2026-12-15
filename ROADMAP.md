# Roadmap

Ideas for taking Trip Map further, roughly in the order worth doing them. Nothing here
is committed to; pick, reorder or drop freely. Tick items off and note decisions as
they land.

## Ground rules

Keep these unless an item below explicitly decides otherwise:

- `trip-map.ts` stays dependency-free and writes one self-contained HTML file
  (Leaflet and fonts from a CDN are the only external loads).
- The page's interface text is Polish; code, comments and docs are English.
- Anything theme-dependent in the page's script goes through `applyTheme()`, so it
  follows a live light/dark switch (see the `--route` colour, route lines, arrowheads).
- Privacy: personal trip data and generated maps stay out of git (`/*.json`, `/*.html`,
  `/*.txt`); only `examples/` is shared. New outputs (thumbnails, PNGs) must be covered
  too.
- The JSON input format stays backward compatible: new fields are optional, and
  `osxphotos query --json` output keeps working.

## 1. Route playback

A ▶ button that tours the stops in order: `flyTo` each stop, draw the leg into it
progressively, highlight the current entry in the list, open its popup; pause/stop.

- Page-only change: no new data needed.
- Progressive drawing: grow each leg's polyline with `setLatLngs` over its `curve()`
  points; show the leg's arrowhead when it completes.
- Respect `prefers-reduced-motion` (jump instead of fly).
- **Recommended first step**: big effect, small change.

## 2. Day-by-day timeline

Group the list by trip day ("Dzień 3 · 31 lip") and show how long each stop lasted
(nights or hours), optionally a day slider that filters the map.

- Stops already carry `first` / `last` (ISO, UTC). Decide which time zone defines a
  "day": the browser's, or each stop's local one (needs a time zone per stop).

## 3. Photo thumbnails in popups

One or two small images per stop instead of just "201 zdj.".

- `photos-album` (Swift): request small JPEGs with `PHImageManager` (about 320 px),
  preferring favourites, else the first photo of the stop; write them as an optional
  field per photo, e.g. `"thumb"`.
- Decide: embed as base64 (one portable file, bigger) or write next to the HTML
  (smaller, two things to share). Add the output folder to `.gitignore`.
- Thumbnails show photo content: worth an explicit flag (e.g. `--thumbs`), off by
  default.

## 4. Statistics and country flags

Countries visited, number of days, longest leg, most photographed stop; a flag next to
each stop.

- `photos-album` already writes `place.country_code`; `trip-map.ts` drops it today.
  Carry the most common code per stop into `Stop` and render it as a flag emoji.
- osxphotos and manual stops may lack it: show nothing then.

## 5. Route colour by day or stage

A gradient from start to finish, or one colour per country, so the way out and the way
back of a `--loop` read apart.

- Must stay theme-aware: derive colours from CSS variables in `applyTheme()`, and
  colour the arrowheads to match their leg.

## 6. Photo heatmap layer

An optional layer with every photo position, showing where you actually walked
(e.g. around Paris), not only stop centroids.

- Embeds every GPS point in the HTML: bigger file and more sensitive data; make it a
  flag.
- Prefer a small hand-written canvas layer over a plugin, or load `leaflet.heat` from
  the CDN.

## 7. Real roads instead of arcs

Driving routes between stops and real distances instead of "w linii prostej".

- Query a routing service (OSRM) at generation time, store the geometry in the HTML,
  cache answers like the geocoder does. Behind a flag; check the service's terms
  (the public OSRM demo server is not for heavy use).

## 8. Poster / PNG export

A print-friendly layout, or `--png` that renders the map with title and stats to an
image via headless Chrome (`--headless --screenshot --window-size ...
--force-device-scale-factor=2 --virtual-time-budget=8000` works on this Mac).

## 9. Several trips on one map

All holidays on one page with a switcher between trips.

- Needs a grouping concept in the input (one file per trip, or a trip name per
  record) and per-trip titles; a bigger format change, so last.

## Done

- 2026-12: live light/dark switching of the basemap, route colour and arrowheads.
- 2026-12: removed the old JXA exporter (`photos-album.js`); the Swift
  `photos-album` is the only exporter.

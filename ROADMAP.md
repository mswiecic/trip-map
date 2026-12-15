# Roadmap

## Goal

Show the trip **inside Apple Photos**, next to the photos themselves: on an iPhone,
without this app or a generated HTML page at hand. So the main outputs are images
(and later a video) that live in the album and sync through iCloud. The interactive
HTML map stays, and benefits from the same work where it applies.

Items are in the order worth doing them. Pick, reorder or drop freely; tick items off
and note decisions as they land.

## Ground rules

Keep these unless an item below explicitly decides otherwise:

- `trip-map.ts` stays dependency-free (Node built-ins only). The HTML page loads
  Leaflet and fonts from a CDN; nothing else is fetched at view time.
- Images come from the same page. For one image a browser screenshot of the `#plakat`
  layout is enough; automated rendering (headless Chrome over the DevTools protocol,
  preferred over MapKit: same look, same code) waits until many images are needed, i.e.
  stop cards (3). A working prototype was tried and dropped as too much code for one
  image: forcing the light theme, waiting for tiles and fonts, a local HTTP server so
  OpenStreetMap tiles load. Revisit MapKit only if video needs it.
- Interface text on maps and images is Polish; code, comments and docs are English.
- Anything theme-dependent in the page's script goes through `applyTheme()`.
  Images default to the light theme (Photos has no theme switch for an image).
- Privacy: personal trip data and generated outputs stay out of git (`/*.json`,
  `/*.html`, `/*.txt`, plus any new kinds such as `/*.png`); only `examples/` is shared.
- The JSON input format stays backward compatible: new fields are optional, and
  `osxphotos query --json` output keeps working.

## 1. Whole-route map as a picture — done

`trip-map.html#plakat`: a poster layout to screenshot and add to the album. Title,
date range and stats ("11 przystanków, 557 zdjęć, ok. N km") above a full-width map,
no side list or zoom buttons.

- Lessons for automated rendering later: disable Leaflet's tile fade-in (a capture
  catches tiles at uneven brightness), and at fractional zoom overlap tiles by half a
  pixel with normal blending (Leaflet's `plus-lighter` makes the seams bright lines).

## 2. Real roads instead of arcs

Driving routes between stops and real distances instead of "w linii prostej". The
biggest visual upgrade for a still image, and used by the HTML page too.

- Query a routing service (OSRM) at generation time, store the geometry in the output,
  cache answers on disk like the geocoder does, so re-runs make no requests. Check the
  service's terms: the public OSRM demo server is not for heavy use.
- Fall back to the current arc when no road route exists or looks wrong (ferry,
  flight, manual stops far apart).
- Arrowheads follow the road's last segment; distances shown as road kilometres.

## 3. Stop cards with a photo heatmap

One image per stop, e.g. "Dzień 3 · Bamberg": a zoomed map of the stop with a heatmap
of where the photos were taken (where you actually walked, e.g. around Paris), the
leg that led there, dates and photo count, optionally the country flag.

- Each card is dated just before the stop's first photo, so Photos places it at the
  start of that stop's photos: browsing the album reads like chapters.
- Heatmap drawn on a small hand-written canvas layer (no plugin). The image shows only
  the rendered heat, not raw GPS points.
- Country flag from `place.country_code`, which `photos-album` already writes but
  `trip-map.ts` drops today; show nothing when missing (osxphotos, manual stops).

## 4. Add the images to the album automatically

`photos-album` (Swift) imports generated images into the trip's album through
PhotoKit, setting each asset's creation date and location directly (no EXIF
editing), so cards land in the right place on the timeline and on the Photos map.

- Needs read-write Photos access (today it is read-only).
- Re-runs must replace earlier generated assets, not duplicate them: remember their
  local identifiers, or mark them recognisably.
- Manual import of the PNGs remains possible; then order depends on file dates.

## 5. Route playback video

The route tour as an MP4 for the start of the album: fly from stop to stop, drawing
each leg progressively, with the stop name and day.

- Same page in headless Chrome: step an animation clock frame by frame, capture each
  frame, encode (ffmpeg if available, otherwise AVFoundation in Swift).
- The HTML page can get the same playback as a ▶ button; respect
  `prefers-reduced-motion` there.

## Later

- **Day-by-day timeline:** group the HTML list by trip day and show how long each stop
  lasted. Decide which time zone defines a "day" (`first` / `last` are UTC).
- **Route colour by day or stage:** gradient or per-country colours, theme-aware via
  `applyTheme()`, arrowheads matching their leg.
- **Photo thumbnails in HTML popups:** small JPEGs from `photos-album`
  (`PHImageManager`), behind a flag; embed or write alongside, kept out of git.
- **Several trips on one map:** needs a trip grouping in the input; a bigger format
  change.

## Done

- 2026-12: `#plakat` poster layout of the map, for a screenshot to keep in Photos.
- 2026-12: live light/dark switching of the basemap, route colour and arrowheads.
- 2026-12: removed the old JXA exporter (`photos-album.js`); the Swift
  `photos-album` is the only exporter.

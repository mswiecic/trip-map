# Trip Map

Turn an Apple Photos album into an interactive route map: photos are grouped into
stops by place and time, named from reverse geocoding, and drawn as a numbered route
on a Leaflet map in a single self-contained HTML file.

```
Apple Photos album ──photos-album──▶ trip.json ──trip-map.ts──▶ trip-map.html
   (PhotoKit, macOS)                  dates, GPS,               stops, route,
                                      place names               list, popups
```

<table>
  <tr>
    <th></th>
    <th>Light</th>
    <th>Dark</th>
  </tr>
  <tr>
    <th>Map</th>
    <td><img src="docs/screenshots/map-light.jpg" alt="Interactive map, light theme: numbered stop list beside a route across Central Europe"></td>
    <td><img src="docs/screenshots/map-dark.jpg" alt="Interactive map, dark theme"></td>
  </tr>
  <tr>
    <th><code>#plakat</code></th>
    <td><img src="docs/screenshots/poster-light.jpg" alt="Poster layout, light theme: title, date range and stats above a full-width map"></td>
    <td><img src="docs/screenshots/poster-dark.jpg" alt="Poster layout, dark theme"></td>
  </tr>
</table>

<sub>Generated from <code>examples/</code> with CARTO tiles; the theme follows the system setting.</sub>

## Requirements

- macOS 14 or later with the Swift toolchain (Xcode or Command Line Tools), for the exporter
- Node.js 22.18+ / 23.6+ (runs TypeScript natively), or `npx tsx`, for the map
- No npm dependencies; the generated page loads Leaflet from a CDN

## Quick start

```sh
# 1. Build the exporter (once)
cd PhotosAlbum && swift build -c release && cd ..

# 2. Find your album and export it
PhotosAlbum/.build/release/photos-album --list
PhotosAlbum/.build/release/photos-album --locale pl_PL "Summer 2026" > trip.json

# 3. Draw the map
node trip-map.ts trip.json -t "Summer 2026" -o trip-map.html
open trip-map.html
```

The first export asks for Photos access for your terminal app
(System Settings › Privacy & Security › Photos).

Try the map without your own photos:

```sh
node trip-map.ts examples/demo-trip.json examples/extra.json --names examples/names.txt -t "Demo" -o demo.html
```

## Exporting photos: `photos-album`

A small Swift command-line tool built on PhotoKit. It writes one JSON record per item
in the album:

```json
{ "filename": "IMG_3937.HEIC", "date": "2026-07-29T18:30:46.612Z",
  "latitude": 51.0231, "longitude": 15.2634,
  "place": { "source": "clgeocoder", "name": "Leśna, Dolnośląskie, Polska",
             "names": { "city": ["Leśna"], "area_of_interest": [], ... } } }
```

- **Any album:** albums inside folders, your smart albums, built-in smart albums
  (`Smart Albums / Favorites`) and shared albums (`Shared Albums / Family`).
- **Forgiving matching:** case, spacing and Unicode normalization are ignored. A full
  path such as `"Trips / Summer 2026"` resolves duplicates, and a unique fragment is
  enough.
- **Place names** come from reverse geocoding (CLGeocoder), with a cache: a photo within
  `--geo-radius` km of an already resolved point reuses that answer, and answers persist
  in `~/Library/Caches/photos-album/geocode.json`. A few hundred photos need only tens of
  requests, and a re-run needs none.

| Option | Meaning |
| --- | --- |
| `--list` | List all albums with folder path, item count and kind |
| `--locale <id>` | Language of place names, e.g. `pl_PL` (default: system) |
| `--geo-radius <km>` | Reuse radius for cached places (default: 1) |
| `--no-geocode` | Leave `place` null; no network |
| `--cache <file>` / `--no-cache` | Use another cache file, or none |

More in [PhotosAlbum/README.md](PhotosAlbum/README.md).

## Drawing the map: `trip-map.ts`

```sh
node trip-map.ts trip.json [more.json ...] [options]
```

Photos are sorted by date, and consecutive photos within `--radius` km form one stop.
Each stop takes the place name most of its photos share.

| Option | Meaning |
| --- | --- |
| `-o, --output <file>` | Output HTML (default `trip-map.html`) |
| `-t, --title <text>` | Page title |
| `-r, --radius <km>` | Merge radius for a stop (default 20) |
| `-m, --min-photos <n>` | Drop stops with fewer photos, e.g. stray shots from the road |
| `--skip <n\|a-b\|name>` | Leave out stops by number, range or name; repeatable |
| `--rename <old=new>` | Rename a stop by number or name; repeatable |
| `--write-names <file>` / `--names <file>` | Write a renaming template, edit it, read it back |
| `--loop` | Close the route back to the first stop |
| `--carto-key <key>` | CARTO basemap key (or `CARTO_API_KEY`); otherwise OpenStreetMap |

**Stops without photos:** add records with `"manual": true` in an extra file
(see [examples/extra.json](examples/extra.json)) and pass it as another input.

**Iterating on names:** stop numbers printed in the terminal stay stable while you add
`--skip`, so a typical loop is:

```sh
node trip-map.ts trip.json --write-names names.txt   # list every stop
$EDITOR names.txt                                    # fix the names you care about
node trip-map.ts trip.json --names names.txt --skip 4,9-11 --loop -o trip-map.html
```

**Map tiles:** with a free [CARTO key](https://carto.com/basemaps/) the map uses CARTO
light/dark tiles and works from `file://`. Without one it uses OpenStreetMap, which may
refuse pages opened as files: serve the folder instead (`npx serve .`).

The page follows the system light/dark theme. Its interface text is in Polish.

**A picture for Apple Photos:** add `#plakat` to the address (`trip-map.html#plakat`) for a
poster layout: title, date range and stats above a full-width map, without the stop list
and zoom buttons. Size the window to the shape you want, take a screenshot (⇧⌘4, then
Space and click the window) and add it to the trip's album.

## Privacy

Exported JSON holds the GPS position of every photo, and a generated map embeds your
CARTO key. `.gitignore` keeps `*.json`, `*.html` and `*.txt` in the repository root out
of git, so put your own trips there; only `examples/` is meant to be shared.

## Project layout

```
PhotosAlbum/        Swift package: photos-album exporter (PhotoKit + CLGeocoder)
trip-map.ts         JSON → HTML map generator (Node, no dependencies)
examples/           Sample trip, manual stop and names file
docs/screenshots/   Pictures used in this README
```

## License

[MIT](LICENSE)

`trip-map.ts` also reads the output of `osxphotos query --json`.

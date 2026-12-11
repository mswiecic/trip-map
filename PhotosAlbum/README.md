# photos-album

Swift (PhotoKit) replacement for `photos-album.js`: exports the date and GPS of every
item in an Apple Photos album as JSON for `trip-map.ts`, and fills `place` by reverse
geocoding with CLGeocoder.

```sh
swift build -c release                       # binary: .build/release/photos-album
.build/release/photos-album --list           # all albums: folders, smart, shared
.build/release/photos-album "Europa 2026" > ../trip.json
node ../trip-map.ts ../trip.json -o ../europa.html
```

The first run asks for Photos access for your terminal app (System Settings >
Privacy & Security > Photos).

## Output

```json
[{ "filename": "IMG_3937.HEIC", "date": "2026-07-29T18:30:46.612Z",
   "latitude": 51.0231, "longitude": 15.2634,
   "place": { "source": "clgeocoder", "name": "Leśna, Powiat lubański, Dolnośląskie, Polska", "country_code": "PL",
              "names": { "city": ["Leśna"], "area_of_interest": [], ... },
              "address": { "city": "Leśna", ... } } }]
```

`place` has the shape `osxphotos query --json` uses. Because of `"source": "clgeocoder"`,
`trip-map.ts` names such stops city first, then area of interest (from CLGeocoder that
is often a landmark or square, e.g. "Wieża Eiffla" for all of Paris). osxphotos data
keeps the old order. Dates keep milliseconds; the JXA script cut them to `.000`.
Items without GPS have `latitude`, `longitude` and `place` set to `null`.

## Album matching

Same as the JXA script: case, extra spaces and Unicode normalization are ignored; a
name or full path (`Wakacje / Wakacje 2026`) matches exactly, otherwise a unique
partial match is used. Shared albums appear as `Shared Albums / …`, built-in smart
albums as `Smart Albums / …`; your own smart albums keep their folder path.

## Geocoding

- A photo within `--geo-radius` km (default 1) of an already resolved point reuses
  that answer, so a trip of a few hundred photos needs only tens of requests.
- Answers are stored in `~/Library/Caches/photos-album/geocode.json`, keyed by
  locale, so the next run needs no requests at all for the same places.
- Requests are paced (about 50 a minute, Apple's limit); when Apple throttles or the
  network is down it retries, then gives up and leaves the remaining `place` values
  `null`. Run again later: what was resolved is already cached.

Options: `--no-geocode`, `--geo-radius <km>`, `--locale pl_PL`, `--cache <file>`,
`--no-cache`. See `--help`.

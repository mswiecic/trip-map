#!/usr/bin/osascript -l JavaScript
// Export date + GPS of every item in an Apple Photos album as JSON
// (same shape trip-map.ts expects from `osxphotos query --json`).
//
//   osascript -l JavaScript photos-album.js "Europa 2026" > trip.json
//   osascript -l JavaScript photos-album.js --list          # show all albums with folder paths
//
// Finds albums inside folders too. Matching ignores case, extra spaces and
// Unicode normalization; if that fails, a unique partial match is accepted.

function run(argv) {
  var Photos = Application("Photos");
  var all = collectAlbums(Photos);

  if (argv[0] === "--list") {
    all.forEach(function (a) { console.log(a.path + "  (" + a.album.mediaItems.length + ")"); });
    return "";
  }
  if (argv.length !== 1) {
    throw new Error('Usage: osascript -l JavaScript photos-album.js "<album name>" | --list');
  }

  var album = findAlbum(all, argv[0]);
  var items = album.mediaItems;
  // Bulk property reads: one Apple Event per property instead of one per photo.
  var dates = items.date();
  var locations = items.location();
  var names = items.filename();

  var out = [];
  for (var i = 0; i < dates.length; i++) {
    var loc = locations[i];
    var hasLoc = loc && loc.length === 2 && typeof loc[0] === "number" && typeof loc[1] === "number";
    out.push({
      filename: names[i],
      date: dates[i] ? dates[i].toISOString() : null,
      latitude: hasLoc ? loc[0] : null,
      longitude: hasLoc ? loc[1] : null,
      place: null,
    });
  }
  console.log(out.length + " items exported from album: " + argv[0]);
  return JSON.stringify(out);
}

function collectAlbums(Photos) {
  var out = [], seen = {};
  function add(album, path) {
    var id = album.id();
    if (seen[id]) return;
    seen[id] = true;
    out.push({ album: album, name: album.name(), path: path.concat(album.name()).join(" / ") });
  }
  function walk(container, path) {
    var albums = container.albums();
    for (var i = 0; i < albums.length; i++) add(albums[i], path);
    var folders = container.folders();
    for (var j = 0; j < folders.length; j++) walk(folders[j], path.concat(folders[j].name()));
  }
  walk(Photos, []);
  return out;
}

function norm(s) {
  return String(s).normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

function findAlbum(all, wanted) {
  var w = norm(wanted);
  var exact = all.filter(function (a) { return norm(a.name) === w || norm(a.path) === w; });
  if (exact.length === 1) return exact[0].album;
  if (exact.length > 1) {
    throw new Error("Several albums match, use the full path:\n" + exact.map(function (a) { return "  " + a.path; }).join("\n"));
  }
  var partial = all.filter(function (a) { return norm(a.path).indexOf(w) !== -1; });
  if (partial.length === 1) {
    console.log("Using closest match: " + partial[0].path);
    return partial[0].album;
  }
  throw new Error(
    "Album not found: " + wanted +
    "\nAvailable albums (smart and shared albums are not scriptable):\n" +
    all.map(function (a) { return "  " + a.path; }).join("\n")
  );
}

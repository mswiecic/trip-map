import CoreLocation
import Foundation
import Photos

let usage = """
Usage: photos-album [options] "<album name or path>" > trip.json
       photos-album --list

Exports date and GPS of every item in an Apple Photos album as JSON for trip-map.ts:
[{ "filename", "date", "latitude", "longitude", "place" }, ...]

Albums inside folders, smart albums and shared albums are found. Matching ignores
case, extra spaces and Unicode normalization; a unique partial match is accepted.
"place" is filled by reverse geocoding (CLGeocoder) in the shape osxphotos uses.

Options:
  --list                 List all albums with folder paths, kind and item count
  --no-geocode           Leave "place" null (no network)
  --geo-radius <km>      Reuse a place for photos within this distance of an
                         already geocoded point (default: 1)
  --locale <id>          Language of place names, e.g. pl_PL (default: system)
  --cache <file>         Geocode cache file
                         (default: ~/Library/Caches/photos-album/geocode.json)
  --no-cache             Don't read or write the cache file (in-run reuse still applies)
  -h, --help             Show this help
"""

struct Options {
    var list = false
    var album: String?
    var geocode = true
    var radiusKm = 1.0
    var locale: Locale?
    var cacheURL: URL? = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
        .appendingPathComponent("photos-album/geocode.json")

    init(_ args: [String]) throws(CLIError) {
        var it = args.makeIterator()
        func value(_ flag: String) throws(CLIError) -> String {
            guard let v = it.next() else { throw .usage("\(flag) needs a value") }
            return v
        }
        while let arg = it.next() {
            switch arg {
            case "-h", "--help": throw .help
            case "--list": list = true
            case "--no-geocode": geocode = false
            case "--geo-radius":
                let v = try value(arg)
                guard let km = Double(v), km >= 0 else { throw .usage("--geo-radius must be a number >= 0, got \"\(v)\"") }
                radiusKm = km
            case "--locale": locale = Locale(identifier: try value(arg))
            case "--cache": cacheURL = URL(fileURLWithPath: (try value(arg) as NSString).expandingTildeInPath)
            case "--no-cache": cacheURL = nil
            default:
                if arg.hasPrefix("--") { throw .usage("unknown option \(arg)") }
                if album != nil { throw .usage("give one album name (quote names with spaces)") }
                album = arg
            }
        }
        if !list, album == nil { throw .usage("no album given") }
    }
}

enum CLIError: Error {
    case help
    case usage(String)
}

struct Item: Encodable {
    var filename: String?
    var date: String?
    var latitude: Double?
    var longitude: Double?
    var place: Place?

    enum CodingKeys: String, CodingKey { case filename, date, latitude, longitude, place }

    // Write nulls explicitly: items without GPS keep latitude, longitude and place as null.
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(filename, forKey: .filename)
        try c.encode(date, forKey: .date)
        try c.encode(latitude, forKey: .latitude)
        try c.encode(longitude, forKey: .longitude)
        try c.encode(place, forKey: .place)
    }
}

func log(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
}

func fail(_ message: String) -> Never {
    log("photos-album: \(message)")
    exit(1)
}

@main
struct PhotosAlbumCLI {
    @MainActor
    static func main() async {
        let opts: Options
        do {
            opts = try Options(Array(CommandLine.arguments.dropFirst()))
        } catch {
            switch error {
            case .help:
                print(usage)
                exit(0)
            case let .usage(message):
                log("photos-album: \(message)\n\n\(usage)")
                exit(1)
            }
        }

        let status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        guard status == .authorized || status == .limited else {
            fail("no access to Photos (status \(status.rawValue)). Allow it for your terminal app in "
                + "System Settings > Privacy & Security > Photos, then run again.")
        }
        if status == .limited { log("Note: Photos access is limited; only the photos you selected are visible.") }

        let all = Albums.collect()

        if opts.list {
            for a in all {
                let kind = a.kind == .album ? "" : ", \(a.kind.rawValue)"
                print("\(a.path)  (\(a.count)\(kind))")
            }
            return
        }

        let album: AlbumRef
        do { album = try Albums.find(opts.album!, in: all) } catch { fail("\(error)") }

        let assets = PHAsset.fetchAssets(in: album.collection, options: nil)
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds] // = JS toISOString()

        var items: [Item] = []
        items.reserveCapacity(assets.count)
        for i in 0..<assets.count {
            let asset = assets.object(at: i)
            var item = Item(filename: filename(of: asset), date: asset.creationDate.map(iso.string(from:)))
            if let c = asset.location?.coordinate, CLLocationCoordinate2DIsValid(c), !(c.latitude == 0 && c.longitude == 0) {
                item.latitude = c.latitude
                item.longitude = c.longitude
            }
            items.append(item)
        }

        if opts.geocode {
            let resolver = PlaceResolver(radiusKm: opts.radiusKm, locale: opts.locale, cacheURL: opts.cacheURL)
            // Date order keeps consecutive photos close together, so the cache does most of the work.
            let order = items.indices.filter { items[$0].latitude != nil }.sorted { (items[$0].date ?? "") < (items[$1].date ?? "") }
            for (n, i) in order.enumerated() {
                items[i].place = await resolver.place(latitude: items[i].latitude!, longitude: items[i].longitude!)
                if (n + 1) % 100 == 0 { log("  places: \(n + 1)/\(order.count)") }
            }
            log("Places: \(resolver.requests) geocoder requests, \(resolver.cacheHits) from cache"
                + (resolver.unresolved > 0 ? ", \(resolver.unresolved) unresolved" : ""))
        }

        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes] // stable output between runs
        do {
            FileHandle.standardOutput.write(try encoder.encode(items) + Data("\n".utf8))
        } catch {
            fail("could not encode JSON: \(error)")
        }
        let located = items.filter { $0.latitude != nil }.count
        log("\(items.count) items exported from album: \(album.path) (\(located) with GPS)")
    }

    /// Original file name; PhotoKit has no direct property, the primary resource carries it.
    static func filename(of asset: PHAsset) -> String? {
        let resources = PHAssetResource.assetResources(for: asset)
        let primary: [PHAssetResourceType] = [.photo, .video, .audio, .fullSizePhoto, .fullSizeVideo]
        return (resources.first { primary.contains($0.type) } ?? resources.first)?.originalFilename
    }
}

import CoreLocation
import Foundation

/// Place in the shape osxphotos writes (`place.name`, `place.names.<field>: [String]`),
/// so trip-map.ts reads it with its existing placeName().
struct Place: Codable, Sendable {
    /// Tells trip-map.ts these names come from CLGeocoder, where area_of_interest is
    /// often a landmark or square rather than the place a stop should be named after.
    var source = "clgeocoder"
    var name: String
    var country_code: String?
    var names: [String: [String]]
    var address: [String: String]

    // Tolerant decoding, so cache files written by an older version stay usable.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = try c.decodeIfPresent(String.self, forKey: .source) ?? "clgeocoder"
        name = try c.decodeIfPresent(String.self, forKey: .name) ?? ""
        country_code = try c.decodeIfPresent(String.self, forKey: .country_code)
        names = try c.decodeIfPresent([String: [String]].self, forKey: .names) ?? [:]
        address = try c.decodeIfPresent([String: String].self, forKey: .address) ?? [:]
    }

    init(_ p: CLPlacemark) {
        func list(_ s: String?) -> [String] { s.flatMap { $0.isEmpty ? nil : [$0] } ?? [] }
        let street = [p.thoroughfare, p.subThoroughfare].compactMap { $0 }.joined(separator: " ")

        names = [
            "area_of_interest": p.areasOfInterest ?? [],
            "street_address": list(street),
            "additional_city_info": list(p.subLocality),
            "city": list(p.locality),
            "sub_administrative_area": list(p.subAdministrativeArea),
            "state_province": list(p.administrativeArea),
            "country": list(p.country),
            "inland_water": list(p.inlandWater),
            "ocean": list(p.ocean),
        ]

        var parts: [String] = []
        for part in [p.areasOfInterest?.first, p.locality, p.subAdministrativeArea, p.administrativeArea, p.country, p.inlandWater, p.ocean] {
            if let part, !part.isEmpty, !parts.contains(part) { parts.append(part) }
        }
        name = parts.isEmpty ? (p.name ?? "") : parts.joined(separator: ", ")
        country_code = p.isoCountryCode

        address = [:]
        address["street"] = street.isEmpty ? nil : street
        address["city"] = p.locality
        address["state_province"] = p.administrativeArea
        address["postal_code"] = p.postalCode
        address["country"] = p.country
        address["iso_country_code"] = p.isoCountryCode
    }
}

/// Reverse geocoding through CLGeocoder with a cache, so a photo near an already
/// resolved point reuses its answer instead of sending another request.
/// The cache is kept on disk between runs and keyed by locale, because names depend on it.
@MainActor
final class PlaceResolver {
    struct Entry: Codable {
        var lat: Double
        var lon: Double
        var locale: String
        var place: Place? // nil = Apple has no place for this point; don't ask again
    }

    private let radiusKm: Double
    private let locale: Locale?
    private let localeKey: String
    private let cacheURL: URL?
    private var entries: [Entry] = []
    private let geocoder = CLGeocoder()
    private var lastRequest: ContinuousClock.Instant?
    private var givenUp = false

    private(set) var requests = 0
    private(set) var cacheHits = 0
    private(set) var unresolved = 0

    /// Apple throttles CLGeocoder (around 50 requests a minute); stay below that.
    private let minInterval: Duration = .milliseconds(1200)
    private let retryDelays: [Duration] = [.seconds(5), .seconds(20), .seconds(60)]

    init(radiusKm: Double, locale: Locale?, cacheURL: URL?) {
        self.radiusKm = radiusKm
        self.locale = locale
        self.localeKey = (locale ?? Locale.current).identifier
        self.cacheURL = cacheURL
        if let cacheURL, let data = try? Data(contentsOf: cacheURL) {
            if let saved = try? JSONDecoder().decode([Entry].self, from: data) {
                entries = saved
            } else {
                log("Warning: ignoring unreadable geocode cache \(cacheURL.path)")
            }
        }
    }

    func place(latitude: Double, longitude: Double) async -> Place? {
        if let hit = nearest(latitude, longitude) {
            cacheHits += 1
            return hit.place
        }
        if givenUp {
            unresolved += 1
            return nil
        }

        let location = CLLocation(latitude: latitude, longitude: longitude)
        for (attempt, delay) in ([nil] + retryDelays.map(Optional.some)).enumerated() {
            if let delay {
                log("  geocoder busy or offline, retrying in \(delay.components.seconds) s (attempt \(attempt + 1))")
                try? await Task.sleep(for: delay)
            }
            await pace()
            requests += 1
            switch await lookup(location) {
            case let .found(place):
                remember(latitude, longitude, place)
                return place
            case .noResult:
                remember(latitude, longitude, nil)
                return nil
            case .retry:
                continue
            case let .failed(message):
                log("  geocoding \(latitude),\(longitude) failed: \(message)")
                unresolved += 1
                return nil
            }
        }

        log("Warning: reverse geocoding keeps failing (network or rate limit); remaining places are left empty. Run again later: resolved places are cached.")
        givenUp = true
        unresolved += 1
        return nil
    }

    // MARK: - Private

    private enum Outcome: Sendable {
        case found(Place)
        case noResult
        case retry
        case failed(String)
    }

    private func lookup(_ location: CLLocation) async -> Outcome {
        await withCheckedContinuation { (cont: CheckedContinuation<Outcome, Never>) in
            geocoder.reverseGeocodeLocation(location, preferredLocale: locale) { placemarks, error in
                if let first = placemarks?.first {
                    cont.resume(returning: .found(Place(first)))
                } else if let error = error as? CLError {
                    switch error.code {
                    case .geocodeFoundNoResult, .geocodeFoundPartialResult:
                        cont.resume(returning: .noResult)
                    case .network:
                        cont.resume(returning: .retry)
                    default:
                        cont.resume(returning: .failed(error.localizedDescription))
                    }
                } else if let error {
                    cont.resume(returning: .failed(error.localizedDescription))
                } else {
                    cont.resume(returning: .noResult)
                }
            }
        }
    }

    private func pace() async {
        let clock = ContinuousClock()
        if let last = lastRequest {
            let wait = minInterval - (clock.now - last)
            if wait > .zero { try? await Task.sleep(for: wait) }
        }
        lastRequest = clock.now
    }

    private func nearest(_ lat: Double, _ lon: Double) -> Entry? {
        var best: (Entry, Double)?
        for e in entries where e.locale == localeKey {
            let d = haversineKm(lat, lon, e.lat, e.lon)
            if d <= radiusKm, d < (best?.1 ?? .infinity) { best = (e, d) }
        }
        return best?.0
    }

    private func remember(_ lat: Double, _ lon: Double, _ place: Place?) {
        entries.append(Entry(lat: lat, lon: lon, locale: localeKey, place: place))
        save() // after every answer, so an interrupted run keeps what it paid for
    }

    private func save() {
        guard let cacheURL else { return }
        do {
            try FileManager.default.createDirectory(at: cacheURL.deletingLastPathComponent(), withIntermediateDirectories: true)
            try JSONEncoder().encode(entries).write(to: cacheURL, options: .atomic)
        } catch {
            log("Warning: could not write geocode cache \(cacheURL.path): \(error.localizedDescription)")
        }
    }
}

func haversineKm(_ lat1: Double, _ lon1: Double, _ lat2: Double, _ lon2: Double) -> Double {
    let rad = Double.pi / 180
    let dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad
    let a = pow(sin(dLat / 2), 2) + cos(lat1 * rad) * cos(lat2 * rad) * pow(sin(dLon / 2), 2)
    return 6371 * 2 * asin(min(1, sqrt(a)))
}

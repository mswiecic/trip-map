import Photos

struct AlbumRef {
    enum Kind: String { case album, smart, shared }

    let collection: PHAssetCollection
    let name: String
    let path: String
    let kind: Kind

    /// Exact count; estimatedAssetCount is NSNotFound for smart albums.
    var count: Int { PHAsset.fetchAssets(in: collection, options: nil).count }
}

enum AlbumError: Error, CustomStringConvertible {
    case ambiguous(String, [AlbumRef])
    case notFound(String, [AlbumRef])

    var description: String {
        switch self {
        case let .ambiguous(_, matches):
            return "Several albums match, use the full path:\n" + matches.map { "  " + $0.path }.joined(separator: "\n")
        case let .notFound(wanted, all):
            return "Album not found: \(wanted)\nAvailable albums:\n" + all.map { "  " + $0.path }.joined(separator: "\n")
        }
    }
}

enum Albums {
    /// Every album the library exposes: user albums and smart albums (walking folders),
    /// then shared albums and the built-in smart albums. Paths use " / " like Photos' sidebar.
    static func collect() -> [AlbumRef] {
        var out: [AlbumRef] = []
        var seen = Set<String>()

        func add(_ c: PHAssetCollection, _ folders: [String], _ kind: AlbumRef.Kind) {
            guard seen.insert(c.localIdentifier).inserted else { return }
            let name = c.localizedTitle ?? "(untitled)"
            out.append(AlbumRef(collection: c, name: name, path: (folders + [name]).joined(separator: " / "), kind: kind))
        }

        func kind(of c: PHAssetCollection) -> AlbumRef.Kind {
            if c.assetCollectionType == .smartAlbum { return .smart }
            return c.assetCollectionSubtype == .albumCloudShared ? .shared : .album
        }

        func walk(_ result: PHFetchResult<PHCollection>, _ folders: [String]) {
            for i in 0..<result.count {
                let item = result.object(at: i)
                if let album = item as? PHAssetCollection {
                    add(album, folders, kind(of: album))
                } else if let folder = item as? PHCollectionList {
                    walk(PHCollection.fetchCollections(in: folder, options: nil), folders + [folder.localizedTitle ?? "(folder)"])
                }
            }
        }

        walk(PHCollectionList.fetchTopLevelUserCollections(with: nil), [])

        let shared = PHAssetCollection.fetchAssetCollections(with: .album, subtype: .albumCloudShared, options: nil)
        for i in 0..<shared.count { add(shared.object(at: i), ["Shared Albums"], .shared) }

        let smart = PHAssetCollection.fetchAssetCollections(with: .smartAlbum, subtype: .any, options: nil)
        for i in 0..<smart.count { add(smart.object(at: i), ["Smart Albums"], .smart) }

        return out
    }

    /// Matching ignores case, extra spaces and Unicode normalization; a name or a full
    /// path matches exactly, otherwise a unique partial match of the path is accepted.
    static func find(_ wanted: String, in all: [AlbumRef]) throws -> AlbumRef {
        let w = norm(wanted)
        let exact = all.filter { norm($0.name) == w || norm($0.path) == w }
        if exact.count == 1 { return exact[0] }
        if exact.count > 1 { throw AlbumError.ambiguous(wanted, exact) }

        let partial = all.filter { norm($0.path).contains(w) }
        if partial.count == 1 {
            log("Using closest match: \(partial[0].path)")
            return partial[0]
        }
        if partial.count > 1 { throw AlbumError.ambiguous(wanted, partial) }
        throw AlbumError.notFound(wanted, all)
    }

    static func norm(_ s: String) -> String {
        s.precomposedStringWithCanonicalMapping
            .split(whereSeparator: \.isWhitespace)
            .joined(separator: " ")
            .lowercased()
    }
}

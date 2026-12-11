// swift-tools-version: 6.0
import Foundation
import PackageDescription

// The linker does not run in the package folder, so give it an absolute path.
let infoPlist = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
    .appendingPathComponent("Sources/PhotosAlbum/Info.plist").path

let package = Package(
    name: "PhotosAlbum",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "photos-album",
            path: "Sources/PhotosAlbum",
            exclude: ["Info.plist"],
            linkerSettings: [
                // A command-line tool has no bundle, so embed an Info.plist with the
                // Photos usage description; macOS shows it in the access prompt.
                .unsafeFlags([
                    "-Xlinker", "-sectcreate",
                    "-Xlinker", "__TEXT",
                    "-Xlinker", "__info_plist",
                    "-Xlinker", infoPlist,
                ]),
            ]
        ),
    ]
)

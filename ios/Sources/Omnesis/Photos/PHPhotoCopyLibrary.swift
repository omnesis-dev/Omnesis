// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(Photos)
import Photos
#if canImport(UIKit)
import UIKit
#endif

/// `PhotoCopyLibrary` over PhotoKit. Every fetch goes through the access the
/// owner granted, so a photo outside a limited selection is never seen here.
public final class PHPhotoCopyLibrary: PhotoCopyLibrary, @unchecked Sendable {
    private let imageManager: PHImageManager
    /// How long one picture may take to arrive, iCloud download included.
    private let requestTimeout: TimeInterval

    public init(imageManager: PHImageManager = .default(), requestTimeout: TimeInterval = 60) {
        self.imageManager = imageManager
        self.requestTimeout = requestTimeout
    }

    public func select(
        limit: Int,
        standing: @escaping @Sendable (String, Date, Date) -> PhotoCopyStanding
    ) async
        -> PhotoCopySelection {
        let options = PHFetchOptions()
        options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
        var tally = PhotoCopyTally()
        var chosen: [PHAsset] = []
        PHAsset.fetchAssets(with: .image, options: options).enumerateObjects { asset, _, stop in
            if Task.isCancelled {
                stop.pointee = true
                return
            }
            let found = standing(asset.localIdentifier, Self.created(asset), Self.modified(asset))
            tally.count(found)
            if found == .ready, chosen.count < limit { chosen.append(asset) }
        }
        let externalIds = chosen.isEmpty ? [:] : StableAssetId.resolve(for: chosen)
        let next = chosen.map { asset in
            PhotoAssetRef(
                localIdentifier: asset.localIdentifier,
                externalId: externalIds[asset.localIdentifier] ?? asset.localIdentifier,
                creationDate: Self.created(asset),
                modificationDate: Self.modified(asset),
                isScreenshot: false
            )
        }
        return PhotoCopySelection(next: next, tally: tally)
    }

    public func isVisible(_ asset: PhotoAssetRef) async -> Bool {
        Self.fetch(asset) != nil
    }

    public func render(_ asset: PhotoAssetRef, allowDownload: Bool) async -> PhotoCopyImage? {
        #if canImport(UIKit)
        guard let found = Self.fetch(asset) else { return nil }
        var picture = await request(found, mode: .highQualityFormat, allowDownload: allowDownload)
        // Without the original at hand PhotoKit still has the reduced picture
        // the Photos app shows in its grid.
        if picture == nil { picture = await request(found, mode: .fastFormat, allowDownload: false) }
        guard let picture, let encoded = PhotoCopyEncoder.encode(picture) else { return nil }
        let attainable = min(PhotoCopyEncoder.maximumSide, max(found.pixelWidth, found.pixelHeight))
        return PhotoCopyImage(
            jpeg: encoded.jpeg,
            width: encoded.width,
            height: encoded.height,
            // Fitting the target size can round a pixel or two away.
            reduced: max(encoded.width, encoded.height) < attainable - 2
        )
        #else
        // `PHImageManager` hands out `UIImage`s; the macOS build of this file
        // only has to type-check.
        return nil
        #endif
    }

    private static func fetch(_ asset: PhotoAssetRef) -> PHAsset? {
        PHAsset.fetchAssets(withLocalIdentifiers: [asset.localIdentifier], options: nil).firstObject
    }

    private static func created(_ asset: PHAsset) -> Date {
        asset.creationDate ?? .distantPast
    }

    private static func modified(_ asset: PHAsset) -> Date {
        asset.modificationDate ?? created(asset)
    }

    #if canImport(UIKit)
    private func request(_ asset: PHAsset, mode: PHImageRequestOptionsDeliveryMode, allowDownload: Bool) async -> CGImage? {
        let imageManager = imageManager
        let side = CGFloat(PhotoCopyEncoder.maximumSide)
        let answer = await BoundedCallback.value(timeout: requestTimeout, fallback: UprightPicture(nil)) { answer in
            let options = PHImageRequestOptions()
            options.isSynchronous = false
            options.deliveryMode = mode
            options.isNetworkAccessAllowed = allowDownload
            options.resizeMode = .exact
            options.version = .current
            let request = imageManager.requestImage(
                for: asset,
                targetSize: CGSize(width: side, height: side),
                contentMode: .aspectFit,
                options: options
            ) { image, _ in
                answer(UprightPicture(image))
            }
            return { imageManager.cancelImageRequest(request) }
        }
        return answer.picture
    }
    #endif
}

#if canImport(UIKit)
/// A decoded picture, turned the right way up, crossing from PhotoKit's
/// callback to the awaiting task. `CGImage` is immutable once made.
private struct UprightPicture: @unchecked Sendable {
    let picture: CGImage?

    init(_ image: UIImage?) {
        guard let image, image.imageOrientation != .up else {
            picture = image?.cgImage
            return
        }
        let format = UIGraphicsImageRendererFormat()
        format.scale = image.scale
        picture = UIGraphicsImageRenderer(size: image.size, format: format).image { _ in
            image.draw(at: .zero)
        }.cgImage
    }
}
#endif
#endif

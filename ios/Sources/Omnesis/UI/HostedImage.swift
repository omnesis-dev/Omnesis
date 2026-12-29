// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && (canImport(UIKit) || canImport(AppKit))
import SwiftUI
#if canImport(UIKit)
import UIKit

typealias HostedPlatformImage = UIImage
#else
import AppKit

typealias HostedPlatformImage = NSImage
#endif

/// Keeps decoded images from hosted URLs in memory for the life of the process.
///
/// `AsyncImage` loads through `URLSession.shared` and its HTTP cache, which can
/// crash the app; see `URLSessionConfiguration.withoutResponseCache()`.
@MainActor
final class HostedImageStore {
    typealias Fetch = @Sendable (URL) async throws -> (Data, URLResponse)

    static let shared = HostedImageStore()

    private let images = NSCache<NSURL, HostedPlatformImage>()
    private var loading: [URL: Task<HostedPlatformImage?, Never>] = [:]
    private let fetch: Fetch

    init(fetch: @escaping Fetch = { try await OmnesisURLSession.systemTrust.data(from: $0) }) {
        self.fetch = fetch
        images.countLimit = 200
    }

    func cached(_ url: URL) -> HostedPlatformImage? {
        images.object(forKey: url as NSURL)
    }

    /// The image at `url`, or `nil` when it cannot be loaded. Views that ask for
    /// the same address share one request, and one of them going away does not
    /// cancel it for the others. A failure is not kept, so the next view retries.
    func image(at url: URL) async -> HostedPlatformImage? {
        if let image = cached(url) { return image }
        if let task = loading[url] { return await task.value }
        let task = Task { [fetch] () -> HostedPlatformImage? in
            guard let (data, response) = try? await fetch(url),
                  (response as? HTTPURLResponse).map({ (200 ... 299).contains($0.statusCode) }) ?? true
            else { return nil }
            return HostedPlatformImage(data: data)
        }
        loading[url] = task
        let image = await task.value
        loading[url] = nil
        if let image { images.setObject(image, forKey: url as NSURL) }
        return image
    }
}

/// Shows the image at a hosted URL; `content` receives `nil` until it is there.
public struct HostedImage<Content: View>: View {
    private let url: URL
    private let content: (Image?) -> Content
    @State private var loaded: (url: URL, image: HostedPlatformImage)?

    public init(url: URL, @ViewBuilder content: @escaping (Image?) -> Content) {
        self.url = url
        self.content = content
    }

    public var body: some View {
        let image = loaded?.url == url ? loaded?.image : HostedImageStore.shared.cached(url)
        content(image.map { Self.picture($0) })
            .task(id: url) {
                guard let image = await HostedImageStore.shared.image(at: url), !Task.isCancelled else { return }
                loaded = (url, image)
            }
    }

    private static func picture(_ image: HostedPlatformImage) -> Image {
        #if canImport(UIKit)
        Image(uiImage: image)
        #else
        Image(nsImage: image)
        #endif
    }
}
#endif

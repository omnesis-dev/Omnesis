// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// Keeps decoded images from hosted URLs in memory for the life of the process.
///
/// `AsyncImage` loads through `URLSession.shared` and its HTTP cache, which can
/// crash the app; see `URLSessionConfiguration.withoutResponseCache()`.
@MainActor
final class HostedImageStore {
    typealias Fetch = @Sendable (URL) async throws -> (Data, URLResponse)

    static let shared = HostedImageStore()

    private let images = NSCache<NSURL, UIImage>()
    private var loading: [URL: Task<UIImage?, Never>] = [:]
    private let fetch: Fetch

    init(fetch: @escaping Fetch = { try await OmnesisURLSession.systemTrust.data(from: $0) }) {
        self.fetch = fetch
        images.countLimit = 200
    }

    func cached(_ url: URL) -> UIImage? {
        images.object(forKey: url as NSURL)
    }

    /// The image at `url`, or `nil` when it cannot be loaded. Views that ask for
    /// the same address share one request, and one of them going away does not
    /// cancel it for the others. A failure is not kept, so the next view retries.
    func image(at url: URL) async -> UIImage? {
        if let image = cached(url) { return image }
        if let task = loading[url] { return await task.value }
        let task = Task { [fetch] () -> UIImage? in
            guard let (data, response) = try? await fetch(url),
                  (response as? HTTPURLResponse).map({ (200 ... 299).contains($0.statusCode) }) ?? true
            else { return nil }
            return UIImage(data: data)
        }
        loading[url] = task
        let image = await task.value
        loading[url] = nil
        if let image { images.setObject(image, forKey: url as NSURL) }
        return image
    }
}

/// Shows the image at a hosted URL; `content` receives `nil` until it is there.
struct HostedImage<Content: View>: View {
    let url: URL
    @ViewBuilder let content: (Image?) -> Content
    @State private var loaded: (url: URL, image: UIImage)?

    var body: some View {
        let image = loaded?.url == url ? loaded?.image : HostedImageStore.shared.cached(url)
        content(image.map { Image(uiImage: $0) })
            .task(id: url) {
                guard let image = await HostedImageStore.shared.image(at: url), !Task.isCancelled else { return }
                loaded = (url, image)
            }
    }
}
#endif

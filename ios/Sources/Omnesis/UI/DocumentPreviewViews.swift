// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import ImageIO
import SwiftUI
import UIKit

/// The largest pixel edge each surface decodes a preview at. A viewport
/// screenshot can be several thousand pixels wide; decoding it whole for a
/// row thumbnail would cost far more memory than the tile shows.
enum DocumentPreviewPixelSize {
    static let thumbnail = 216
    static let largeThumbnail = 480
    static let banner = 1400
    static let full = 2800
}

/// Decoded preview images, keyed by preview and pixel size, so a row that
/// scrolls back into view or a reopened document shows its image at once.
/// The encoded bytes live in `DocumentPreviewCache`; this holds only what
/// was drawn recently and lets the system reclaim it under memory pressure.
final class DocumentPreviewImageCache: @unchecked Sendable {
    static let shared = DocumentPreviewImageCache()

    private let images: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 48 * 1024 * 1024
        return cache
    }()

    func image(for preview: DocumentPreview, maxPixelSize: Int) -> UIImage? {
        images.object(forKey: Self.key(preview, maxPixelSize))
    }

    func insert(_ image: UIImage, for preview: DocumentPreview, maxPixelSize: Int) {
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        images.setObject(image, forKey: Self.key(preview, maxPixelSize), cost: cost)
    }

    func removeAll() {
        images.removeAllObjects()
    }

    private static func key(_ preview: DocumentPreview, _ maxPixelSize: Int) -> NSString {
        "\(preview.url)|\(preview.capturedAt)|\(maxPixelSize)" as NSString
    }
}

enum DocumentPreviewDecoder {
    /// Decode `data` (WebP, JPEG or any format ImageIO reads) with its
    /// longest edge capped at `maxPixelSize`, without first decoding the
    /// full-size bitmap.
    static func image(from data: Data, maxPixelSize: Int) -> UIImage? {
        let sourceOptions = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions) else { return nil }
        let options = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ] as CFDictionary
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options) else { return nil }
        return UIImage(cgImage: image)
    }

    /// The same decode, off the caller's actor.
    static func decode(_ data: Data, maxPixelSize: Int) async -> UIImage? {
        image(from: data, maxPixelSize: maxPixelSize)
    }
}

/// Drop every cached preview image, decoded and encoded. Called when the
/// pairing ends, so a later pairing never shows the previous gateway's
/// images.
@MainActor
func clearDocumentPreviewCaches() {
    DocumentPreviewImageCache.shared.removeAll()
    Task { await DocumentPreviewCache.shared.removeAll() }
}

private struct DocumentPreviewSourceKey: EnvironmentKey {
    static let defaultValue: (any DocumentPreviewImageSource)? = nil
}

extension EnvironmentValues {
    /// Where preview images come from when not from the paired gateway.
    /// Unset in the app, which loads through the read client's
    /// `DocumentPreviewLoader`; previews and snapshot tests set an
    /// in-memory source.
    var documentPreviewSource: (any DocumentPreviewImageSource)? {
        get { self[DocumentPreviewSourceKey.self] }
        set { self[DocumentPreviewSourceKey.self] = newValue }
    }
}

extension DocumentPreviewImageSource {
    /// The preview decoded for display, kept for the next view that asks; nil
    /// when it cannot be fetched or read.
    func image(for preview: DocumentPreview, maxPixelSize: Int) async -> UIImage? {
        if let cached = DocumentPreviewImageCache.shared.image(for: preview, maxPixelSize: maxPixelSize) { return cached }
        guard let data = try? await imageData(for: preview),
              let image = await DocumentPreviewDecoder.decode(data, maxPixelSize: maxPixelSize) else { return nil }
        DocumentPreviewImageCache.shared.insert(image, for: preview, maxPixelSize: maxPixelSize)
        return image
    }
}

enum DocumentPreviewPhase {
    case loading
    case loaded(UIImage)
    case failed
}

/// Loads one preview image and hands its phase to `content`. A decoded copy
/// already in `DocumentPreviewImageCache` renders on the first frame.
@available(iOS 17.0, *)
struct DocumentPreviewPicture<Content: View>: View {
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.documentPreviewSource) private var sourceOverride

    let preview: DocumentPreview
    let maxPixelSize: Int
    @ViewBuilder let content: (DocumentPreviewPhase) -> Content

    @State private var loaded: (preview: DocumentPreview, image: UIImage)?
    @State private var failed = false

    var body: some View {
        content(phase)
            .task(id: preview) { await load() }
    }

    private var phase: DocumentPreviewPhase {
        if let loaded, loaded.preview == preview {
            return .loaded(loaded.image)
        }
        if let image = DocumentPreviewImageCache.shared.image(for: preview, maxPixelSize: maxPixelSize) {
            return .loaded(image)
        }
        return failed ? .failed : .loading
    }

    private func load() async {
        if let cached = DocumentPreviewImageCache.shared.image(for: preview, maxPixelSize: maxPixelSize) {
            loaded = (preview, cached)
            return
        }
        loaded = nil
        failed = false
        let gatewaySource: (any DocumentPreviewImageSource)? = store?.search?.previews
        guard let source = sourceOverride ?? gatewaySource else {
            failed = true
            return
        }
        if let image = await source.image(for: preview, maxPixelSize: maxPixelSize) {
            loaded = (preview, image)
        } else if !Task.isCancelled {
            failed = true
        }
    }
}

/// What a preview shows, which decides the part that matters when it is
/// cropped. The document's type says which.
enum DocumentPreviewSubject: Equatable {
    /// A capture of a web page: read from its top, and dated by its capture.
    case page
    /// A photo or a picture.
    case picture

    init(documentType: String?) {
        self = documentType == "webpage" ? .page : .picture
    }

    var cropAlignment: Alignment {
        self == .page ? .top : Alignment(horizontal: .center, vertical: .pictureCrop)
    }

    /// The narrowest frame a document's banner takes: a portrait photo is
    /// shown whole, a long page is cut before it fills the screen.
    var minimumBannerAspectRatio: Double {
        self == .page ? 0.9 : 0.75
    }
}

private enum PictureCropAlignment: AlignmentID {
    static func defaultValue(in context: ViewDimensions) -> CGFloat {
        context.height * 0.3
    }
}

extension VerticalAlignment {
    /// Keeps the part a little above the middle, where faces tend to be.
    static let pictureCrop = VerticalAlignment(PictureCropAlignment.self)
}

/// A small tile for list rows. It holds its size while the image loads. A tile
/// whose image cannot be shown takes no room with Image Understanding, where
/// most rows may have one, and holds its place with a glyph without it.
@available(iOS 17.0, *)
struct DocumentPreviewThumbnail: View {
    enum Size {
        case row
        /// Beside a document an answer cites.
        case cited
        /// The picture is why the row is there.
        case match

        /// At the default text size.
        var base: CGSize {
            switch self {
            case .row: CGSize(width: 64, height: 44)
            case .cited: CGSize(width: 96, height: 66)
            case .match: CGSize(width: 96, height: 72)
            }
        }
    }

    /// The most a tile grows with the text, so the words beside it keep room.
    static let maximumScale: CGFloat = 1.6

    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let preview: DocumentPreview
    var subject = DocumentPreviewSubject.picture
    var size = Size.row

    private var knowsPictures: Bool {
        store?.imageUnderstandingEnabled == true
    }

    private var tile: CGSize {
        guard size != .row else { return size.base }
        let growth = ScaledType.bodySize(at: dynamicTypeSize) / ScaledType.defaultBodySize
        let scale = min(max(growth, 1), Self.maximumScale)
        return CGSize(width: size.base.width * scale, height: size.base.height * scale)
    }

    var body: some View {
        DocumentPreviewPicture(
            preview: preview,
            maxPixelSize: size == .row ? DocumentPreviewPixelSize.thumbnail : DocumentPreviewPixelSize.largeThumbnail
        ) { phase in
            if case .failed = phase, knowsPictures {
                Color.clear.frame(width: 0, height: 0)
            } else {
                ZStack {
                    Theme.bgTertiary
                    switch phase {
                    case .loaded(let image):
                        Color.clear.overlay(alignment: (knowsPictures ? subject : .page).cropAlignment) {
                            Image(uiImage: image)
                                .resizable()
                                .scaledToFill()
                        }
                    case .loading:
                        Theme.bgTertiary.modifier(LoadingShimmer())
                    case .failed:
                        Image(systemName: "photo")
                            .font(.system(size: 13))
                            .foregroundStyle(Theme.textMuted)
                    }
                }
                .frame(width: tile.width, height: tile.height)
                .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
                .overlay(
                    RoundedRectangle(cornerRadius: Theme.Radius.medium)
                        .stroke(Theme.border, lineWidth: 0.5)
                )
            }
        }
        .accessibilityHidden(true)
    }
}

/// The preview at the top of a document: shaped from the gateway's width and
/// height before the image arrives, tap to see it full size. A preview taller
/// than its subject allows is cropped rather than pushing the document below
/// the fold. Hidden when the image cannot load.
@available(iOS 17.0, *)
struct DocumentPreviewBanner: View {
    static let defaultAspectRatio = 16.0 / 10.0

    @Environment(AppStore.self) private var store: AppStore?

    let preview: DocumentPreview
    let title: String
    private let documentSubject: DocumentPreviewSubject
    @State private var showFullSize = false

    init(preview: DocumentPreview, title: String, subject: DocumentPreviewSubject = .picture) {
        self.preview = preview
        self.title = title
        documentSubject = subject
    }

    /// Without Image Understanding every preview is shown as a page's.
    private var subject: DocumentPreviewSubject {
        store?.imageUnderstandingEnabled == true ? documentSubject : .page
    }

    private var frameAspectRatio: CGFloat {
        CGFloat(max(preview.aspectRatio ?? Self.defaultAspectRatio, subject.minimumBannerAspectRatio))
    }

    var body: some View {
        DocumentPreviewPicture(preview: preview, maxPixelSize: DocumentPreviewPixelSize.banner) { phase in
            switch phase {
            case .failed:
                Color.clear.frame(height: 0)
            case .loading, .loaded:
                VStack(alignment: .leading, spacing: 6) {
                    Button {
                        showFullSize = true
                    } label: {
                        previewFrame(phase)
                    }
                    .buttonStyle(.plain)
                    .disabled(!phase.isLoaded)
                    .accessibilityLabel(DocumentPreviewLabel.text(title: title, store: store))
                    .accessibilityHint("Shows the preview full size")
                    // A picture's copy is made long after the picture was.
                    if subject == .page, let when = formatTimeAgo(preview.capturedAt) {
                        Text("Preview captured \(when)")
                            .font(.system(size: 11))
                            .foregroundStyle(Theme.textMuted)
                    }
                }
            }
        }
        .fullScreenCover(isPresented: $showFullSize) {
            DocumentPreviewFullScreen(preview: preview, title: title)
        }
    }

    private func previewFrame(_ phase: DocumentPreviewPhase) -> some View {
        Theme.bgTertiary
            .aspectRatio(frameAspectRatio, contentMode: .fit)
            .frame(maxWidth: .infinity)
            .overlay(alignment: subject.cropAlignment) {
                switch phase {
                case .loaded(let image):
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFill()
                case .loading:
                    Theme.bgTertiary.modifier(LoadingShimmer())
                case .failed:
                    EmptyView()
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.Radius.large)
                    .stroke(Theme.border, lineWidth: 1)
            )
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
    }
}

/// How VoiceOver names a document's preview.
@available(iOS 17.0, *)
private enum DocumentPreviewLabel {
    @MainActor
    static func text(title: String, store: AppStore?) -> LocalizedStringKey {
        store?.imageUnderstandingEnabled == true ? "Picture of \(title)" : "Preview image"
    }
}

extension DocumentPreviewPhase {
    var isLoaded: Bool {
        if case .loaded = self { return true }
        return false
    }
}

/// The whole preview on a dark canvas: pinch to zoom, drag to move a
/// zoomed image, double-tap to reset, Done to close.
@available(iOS 17.0, *)
struct DocumentPreviewFullScreen: View {
    @Environment(AppStore.self) private var store: AppStore?
    @Environment(\.dismiss) private var dismiss

    let preview: DocumentPreview
    let title: String
    @State private var zoom: CGFloat = 1
    @State private var settledZoom: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var settledOffset: CGSize = .zero

    var body: some View {
        NavigationStack {
            DocumentPreviewPicture(preview: preview, maxPixelSize: DocumentPreviewPixelSize.full) { phase in
                ZStack {
                    Color.black.ignoresSafeArea()
                    switch phase {
                    case .loaded(let image):
                        Image(uiImage: image)
                            .resizable()
                            .scaledToFit()
                            .scaleEffect(zoom)
                            .offset(offset)
                            .gesture(magnify.simultaneously(with: pan))
                            .onTapGesture(count: 2) { reset() }
                            .accessibilityLabel(DocumentPreviewLabel.text(title: title, store: store))
                    case .loading:
                        Color(white: 0.12)
                            .aspectRatio(CGFloat(preview.aspectRatio ?? DocumentPreviewBanner.defaultAspectRatio), contentMode: .fit)
                            .modifier(LoadingShimmer())
                            .environment(\.colorScheme, .dark)
                            .accessibilityLabel("Loading…")
                    case .failed:
                        VStack(spacing: 8) {
                            Image(systemName: "photo")
                                .font(.system(size: 28))
                            Text("The preview could not be loaded.")
                                .font(.footnote)
                        }
                        .foregroundStyle(Color.white.opacity(0.7))
                    }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(.black, for: .navigationBar)
            .toolbarColorScheme(.dark, for: .navigationBar)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .tint(.white)
                }
            }
        }
    }

    private var magnify: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                zoom = min(max(settledZoom * value.magnification, 1), 5)
            }
            .onEnded { _ in
                settledZoom = zoom
                if zoom == 1 { reset() }
            }
    }

    private var pan: some Gesture {
        DragGesture()
            .onChanged { value in
                guard zoom > 1 else { return }
                offset = CGSize(
                    width: settledOffset.width + value.translation.width,
                    height: settledOffset.height + value.translation.height
                )
            }
            .onEnded { _ in
                settledOffset = offset
            }
    }

    private func reset() {
        withAnimation(.easeOut(duration: 0.2)) {
            zoom = 1
            settledZoom = 1
            offset = .zero
            settledOffset = .zero
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Preview thumbnail — states") {
    HStack(spacing: 12) {
        DocumentPreviewThumbnail(preview: PreviewMocks.webPagePreview, subject: .page)
        DocumentPreviewThumbnail(preview: PreviewMocks.tallPagePreview, subject: .page)
        DocumentPreviewThumbnail(preview: PreviewMocks.missingPagePreview, subject: .page)
    }
    .padding()
    .background(Theme.bgPrimary)
    .environment(AppStore.preview())
    .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
}

@available(iOS 17.0, *)
#Preview("Preview banner — landscape") {
    ScrollView {
        DocumentPreviewBanner(preview: PreviewMocks.webPagePreview, title: "Spring ceramics workshops", subject: .page)
            .padding(Theme.Spacing.lg)
    }
    .background(Theme.bgPrimary)
    .environment(AppStore.preview())
    .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
}

@available(iOS 17.0, *)
#Preview("Preview banner — tall capture") {
    ScrollView {
        DocumentPreviewBanner(preview: PreviewMocks.tallPagePreview, title: "Spring ceramics workshops", subject: .page)
            .padding(Theme.Spacing.lg)
    }
    .background(Theme.bgPrimary)
    .environment(AppStore.preview())
    .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
}

@available(iOS 17.0, *)
#Preview("Preview full size") {
    DocumentPreviewFullScreen(preview: PreviewMocks.webPagePreview, title: "Spring ceramics workshops")
        .environment(AppStore.preview())
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
}
#endif
#endif

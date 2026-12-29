// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// Renders every screen image search changes: Photos' opt-in, search, a
/// photo's page, the documents an answer cites and the model page.
extension PreviewSnapshotTests {
    private func photosSettings(_ store: AppStore, name: String) {
        snapshot(
            SettingsView(initialDestination: .source(.photos), previewData: true).environment(store),
            name: name,
            size: CGSize(width: 393, height: 1250)
        )
    }

    func testPhotoCopiesSettingsStates() {
        let sent = PhotoCopyTally(sent: 8264)
        photosSettings(
            PhotoCopiesPreview.store(isOn: false, imageSearch: PhotoCopiesPreview.ready),
            name: "image-photos-settings-off"
        )
        photosSettings(
            PhotoCopiesPreview.store(isOn: false, imageSearch: PhotoCopiesPreview.noModel),
            name: "image-photos-settings-off-no-model"
        )
        photosSettings(
            PhotoCopiesPreview.store(isOn: false, mayHaveCopies: true, imageSearch: PhotoCopiesPreview.ready),
            name: "image-photos-settings-off-kept"
        )
        photosSettings(
            PhotoCopiesPreview.store(
                isOn: false,
                mayHaveCopies: true,
                photosEnabled: false,
                imageSearch: PhotoCopiesPreview.ready
            ),
            name: "image-photos-settings-photos-off-kept"
        )
        photosSettings(
            PhotoCopiesPreview.store(isOn: true, tally: sent, imageSearch: PhotoCopiesPreview.ready),
            name: "image-photos-settings-on"
        )
        photosSettings(
            PhotoCopiesPreview.store(
                isOn: true,
                tally: PhotoCopyTally(sent: 3410, waiting: 4854),
                network: .metered,
                imageSearch: PhotoCopiesPreview.remote
            ),
            name: "image-photos-settings-indexing"
        )
        photosSettings(
            PhotoCopiesPreview.store(
                isOn: true,
                tally: PhotoCopyTally(sent: 1204, ready: 7060),
                imageSearch: PhotoCopiesPreview.noModel
            ),
            name: "image-photos-settings-no-model"
        )
        photosSettings(
            PhotoCopiesPreview.store(isOn: false, imageSearch: nil),
            name: "image-photos-settings-unsupported"
        )
    }

    func testPhotoCopiesDeleteDialog() {
        let store = PhotoCopiesPreview.store(
            isOn: true,
            tally: PhotoCopyTally(sent: 8264),
            imageSearch: PhotoCopiesPreview.ready
        )
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        let window = scene.map { UIWindow(windowScene: $0) } ?? UIWindow(frame: UIScreen.main.bounds)
        let host = UIHostingController(
            rootView: Form { PhotoCopiesSettingsSection(asksAboutCopies: true) }
                .environment(store)
                .preferredColorScheme(.light)
        )
        window.overrideUserInterfaceStyle = .light
        window.rootViewController = host
        window.makeKeyAndVisible()
        let deadline = Date().addingTimeInterval(10)
        while host.presentedViewController == nil, Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        defer { window.isHidden = true }
        guard let alert = host.presentedViewController as? UIAlertController else {
            return XCTFail("the alert is not up: \(String(describing: host.presentedViewController))")
        }
        XCTAssertEqual(alert.actions.map(\.title), ["Delete copies", "Keep copies", "Cancel"])
        XCTAssertEqual(alert.title?.isEmpty, false)
        XCTAssertEqual(alert.message?.isEmpty, false)
        // The render server draws the system alert and no capture includes it, so
        // the picture is its own words laid out on a card.
        snapshot(
            VStack(spacing: 14) {
                Text(alert.title ?? "").font(.headline)
                Text(alert.message ?? "").font(.subheadline)
                ForEach(Array(alert.actions.enumerated()), id: \.offset) { _, action in
                    Divider()
                    Text(action.title ?? "")
                        .fontWeight(action.style == .cancel ? .semibold : .regular)
                        .foregroundStyle(action.style == .destructive ? Theme.danger : Theme.accent)
                }
            }
            .multilineTextAlignment(.center)
            .foregroundStyle(Theme.textPrimary)
            .padding(20)
            .frame(width: 300)
            .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: 28)),
            name: "image-photos-delete-dialog",
            size: CGSize(width: 393, height: 460)
        )
    }

    func testLeavingPhotosMentionsTheSmallCopies() {
        for (isOn, suffix) in [(true, "on"), (false, "kept")] {
            snapshot(
                SourceDepartureConfirmation(
                    sourceName: "Photos",
                    note: SettingsView.smallCopiesDepartureNote(isOn: isOn, mayHaveCopies: true),
                    onConfirm: {}
                ),
                name: "image-photos-departure-\(suffix)"
            )
        }
        XCTAssertNil(SettingsView.smallCopiesDepartureNote(isOn: false, mayHaveCopies: false))
    }

    func testSearchMatchedByImage() {
        PreviewMocks.primeDocumentPreviewImages()
        let store = AppStore.preview(
            statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding,
            sourceLabelByType: ["photos": "Photos"]
        )
        let items = PreviewMocks.searchResultsMatchedByImage
        let view = NavigationStack {
            ScrollView {
                VStack(spacing: 0) {
                    ImageMatchBar(matches: 12, imagesOnly: false) { _ in }
                        .padding(.horizontal, -Theme.Spacing.lg)
                    ForEach(items) { item in
                        SearchResultRow(item: item, store: store)
                            .padding(.vertical, 10)
                        if item.id != items.last?.id { Divider().background(Theme.borderLight) }
                    }
                }
                .padding(.horizontal, Theme.Spacing.lg)
            }
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle("Search")
        }
        .environment(store)
        .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
        snapshot(view, name: "image-search-results", size: CGSize(width: 393, height: 620))
        snapshot(
            view.environment(\.dynamicTypeSize, .accessibility2),
            name: "image-search-results-large-text",
            size: CGSize(width: 393, height: 1100)
        )
    }

    func testPicturesOnlyBar() {
        snapshot(
            VStack(spacing: 0) {
                ImageMatchBar(matches: 12, imagesOnly: false) { _ in }
                ImageMatchBar(matches: 1, imagesOnly: false) { _ in }
                ImageMatchBar(matches: nil, imagesOnly: true) { _ in }
                ImageMatchBar(matches: 12, imagesOnly: false) { _ in }
                    .environment(\.dynamicTypeSize, .accessibility2)
            },
            name: "image-search-only-pictures",
            size: CGSize(width: 393, height: 340)
        )
    }

    /// A web page is cropped and dated as a page; anything else is a picture.
    func testPhotoDocumentDetail() {
        XCTAssertEqual(DocumentPreviewSubject(documentType: "webpage"), .page)
        XCTAssertEqual(DocumentPreviewSubject(documentType: "photo"), .picture)
        XCTAssertEqual(DocumentPreviewSubject(documentType: nil), .picture)
        PreviewMocks.primeDocumentPreviewImages()
        let view = NavigationStack { DocumentDetailView(previewDocument: PreviewMocks.photoDocumentDetail) }
            .environment(AppStore.preview(
                statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding,
                sourceLabelByType: ["photos": "Photos"]
            ))
            .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
        snapshot(view, name: "image-photo-document")
    }

    func testCitedPhotosInTimeline() {
        PreviewMocks.primeDocumentPreviewImages()
        let view = CitationsDrawer(trailAnnotations: PreviewMocks.citedPhotoAnnotations, isOpen: .constant(true))
            .environment(\.documentPictures, PreviewMocks.citedPhotoPictures)
            .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
            .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding))
        snapshot(view, name: "image-ask-sources")
    }

    func testImageSearchModelPage() throws {
        let overview = ModelsPreviewData.overview()
        let cap = try XCTUnwrap(overview.capabilities.first { $0.role == ImageSearchProgressRows.role })
        for (state, status) in [
            ("no-model", PhotoCopiesPreview.noModel),
            ("indexing", PhotoCopiesPreview.indexing),
        ] {
            snapshot(
                ModelPickerSheet(cap: cap, overview: overview, imageSearch: status, currentlyConfigured: state != "no-model")
                    .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)),
                name: "image-model-page-\(state)"
            )
        }
        snapshot(
            NavigationStack {
                ModelsContent(overview: overview, imageSearch: PhotoCopiesPreview.indexing)
                    .background(Theme.bgPrimary.ignoresSafeArea())
                    .navigationTitle("Models")
                    .navigationBarTitleDisplayMode(.inline)
            }
            .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)),
            name: "image-models-list"
        )
        snapshot(
            Form {
                Section {
                    ImageSearchProgressRows(status: PhotoCopiesPreview.noModel)
                    ImageSearchProgressRows(status: PhotoCopiesPreview.remote)
                    ImageSearchProgressRows(status: PhotoCopiesPreview.ready)
                    ImageSearchProgressRows(status: ImageSearchStatus(
                        state: .unavailable,
                        model: "studio/Qwen3-VL-Embedding-2B",
                        images: 3410,
                        bytes: 221_600_000,
                        reason: "Studio could not be reached."
                    ))
                }
                .groupedRows()
            }
            .groupedPage(),
            name: "image-model-progress-states",
            size: CGSize(width: 393, height: 600)
        )
    }
}

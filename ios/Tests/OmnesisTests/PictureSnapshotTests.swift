// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// Every place a document's picture stands in for its icon, image
/// descriptions, and fetching older pictures. Each renders light and dark.
extension PreviewSnapshotTests {
    /// Pictures for the documents a fixture names, leaving every third without
    /// one, as a real list has.
    private func pictures(_ ids: some Sequence<String>) -> DocumentPictures {
        let photos = [PreviewMocks.bicyclePhotoPreview, PreviewMocks.lakePhotoPreview, PreviewMocks.cakePhotoPreview]
        var previews: [String: DocumentPreview] = [:]
        for (index, id) in ids.enumerated() where index % 3 != 2 {
            previews[id] = photos[index % photos.count]
        }
        return DocumentPictures(previews: previews)
    }

    private func withPictures(_ view: some View, for ids: some Sequence<String>) -> some View {
        PreviewMocks.primeDocumentPreviewImages()
        return view
            .environment(\.documentPictures, pictures(ids))
            .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
            .environment(AppStore.preview(sourceLabelByType: ["photos": "Photos"]))
    }

    // MARK: - Rows

    func testDocumentIconStates() {
        snapshot(withPictures(DocumentIconGallery(), for: []), name: "picture-icons", size: CGSize(width: 393, height: 480))
        checkThatAPictureNeverChangesTheHeightOfItsRow()
    }

    /// A picture that arrives replaces the icon without moving the rows.
    private func checkThatAPictureNeverChangesTheHeightOfItsRow() {
        let store = AppStore.preview()
        func height(_ view: some View, _ previews: [String: DocumentPreview]) -> CGFloat {
            let shown = view.environment(store)
                .environment(\.documentPictures, DocumentPictures(previews: previews))
                .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
            return UIHostingController(rootView: shown)
                .sizeThatFits(in: CGSize(width: 393, height: CGFloat.greatestFiniteMagnitude)).height
        }
        let kept = ["a": PreviewMocks.lakePhotoPreview]
        for (size, picture) in [(11.0, 18.0), (14, 24), (20, 34)] {
            let row = HStack {
                DocumentIcon(documentId: "a", sourceId: "web", store: store, size: size, pictureSize: picture)
                Text(verbatim: "Lake")
            }
            XCTAssertEqual(height(row, [:]), height(row, kept))
        }
        let trailing = HStack {
            Text(verbatim: "Lake")
            TrailingDocumentPicture(documentId: "a")
        }
        XCTAssertEqual(height(trailing, [:]), height(trailing, kept))
    }

    func testSearchFactsShowPictures() {
        let provenance = PreviewMocks.searchProvenanceOutline
        let view = NavigationStack {
            SearchBreadcrumbsView(provenance: provenance, documentId: "sample-root", store: AppStore.preview()).padding()
        }
        let size = CGSize(width: 393, height: 380)
        snapshot(withPictures(view, for: []), name: "picture-search-facts-none", size: size)
        snapshot(
            withPictures(view, for: ["sample-logo-1", "sample-logo-2", "", "sample-sheet", "sample-reply"]),
            name: "picture-search-facts",
            size: size
        )
    }

    func testLinkedDocumentsShowPictures() {
        PreviewMocks.primeDocumentPreviewImages()
        var outbound = PreviewMocks.documentRefs.outbound
        var inbound = PreviewMocks.documentRefs.inbound
        for index in outbound.indices where outbound[index].targetDocId != nil {
            outbound[index].preview = PreviewMocks.lakePhotoPreview
        }
        inbound[0].preview = PreviewMocks.cakePhotoPreview
        var similar = PreviewMocks.documentNearDupes.edges
        similar[0].preview = PreviewMocks.bicyclePhotoPreview
        let view = DocumentInspectorSheet(
            doc: PreviewMocks.documentDetail,
            people: PreviewMocks.documentPeople,
            refs: DocumentRefs(outbound: outbound, inbound: inbound),
            attachments: PreviewMocks.documentAttachments,
            nearDupes: DocumentNearDupes(edges: similar),
            initialTab: .graph
        )
        snapshot(withPictures(view, for: []), name: "picture-linked-documents", size: CGSize(width: 393, height: 1300))
    }

    func testTasksShowPictures() {
        let tasks = PreviewMocks.tasksMonth + [PreviewMocks.taskProposal]
        let ids = tasks.flatMap { $0.documents.map(\.id) }
        let page = TaskJournalPage(
            model: .fixture(selected: .month, tasks: tasks, counts: PreviewMocks.tasksTodayCounts, now: PreviewMocks.tasksNow),
            view: .month
        )
        snapshot(withPictures(page, for: ids), name: "picture-tasks", size: CGSize(width: 393, height: 1200))
        let editor = TaskEditorSheet(
            task: PreviewMocks.taskProposal,
            today: "2026-10-14",
            model: .fixture(tasks: [PreviewMocks.taskProposal])
        ) { _ in true }
        snapshot(
            withPictures(editor, for: PreviewMocks.taskProposal.documents.map(\.id)),
            name: "picture-task-editor",
            size: CGSize(width: 393, height: 1100)
        )
    }

    func testBriefShowsPictures() {
        let page = PreviewMocks.dailyBriefReferences
        let view = DailyBriefFooter(day: "2026-10-14", state: .loaded(page), isOpen: true, onToggle: {}, onRetry: {}).padding()
        snapshot(
            withPictures(view, for: page.references.map(\.id)),
            name: "picture-brief",
            size: CGSize(width: 393, height: 350)
        )
    }

    func testWatchDocumentsShowPictures() {
        let ids = PreviewMocks.watchFiringRowDelivered.caught?.documents.map(\.id) ?? []
        let view = NavigationStack {
            WatchFiringContent(
                row: PreviewMocks.watchFiringRowDelivered,
                page: PreviewMocks.watchPage(),
                detail: PreviewMocks.watchFiringDetail
            )
        }
        snapshot(withPictures(view, for: ids), name: "picture-watch-firing")
        let samples = ["Photo · Harbour Lane", "Receipt from Stellar Sound", "A sample without a picture"].enumerated().map {
            PrivacyWatchFiringEstimate.Sample(seq: Int64($0.offset), docId: "sample-\($0.offset)", title: $0.element)
        }
        snapshot(
            withPictures(WatchSamplesSection(samples: samples).padding(), for: samples.compactMap(\.docId)),
            name: "picture-watch-samples",
            size: CGSize(width: 393, height: 200)
        )
    }

    /// The owner sees pictures of what was shared; a document or title the
    /// check withheld keeps its icon even when a picture is known.
    func testAuditCitationsShowPictures() {
        let ids = PreviewMocks.privacyCitationLists.flatMap { $0.rows.map(\.id) }
        let photo = PreviewMocks.lakePhotoPreview
        let every = DocumentPictures(previews: Dictionary(ids.map { ($0, photo) }) { first, _ in first })
        snapshot(
            withPictures(PrivacyCitationListGallery().environment(\.documentPictures, every), for: []),
            name: "picture-audit-citations",
            size: CGSize(width: 393, height: 2300)
        )
        let card = PreviewMocks.directSearchCard
        snapshot(
            withPictures(
                DirectToolCardView(tool: "search_many", content: card, timeText: "9:41 AM", rawPayload: nil).padding(),
                for: card.documentIds
            ),
            name: "picture-direct-card",
            size: CGSize(width: 393, height: 520)
        )
    }

    // MARK: - Image descriptions

    func testImageDescriptionNote() {
        let long = DocumentCaption(
            text: """
            Eine Geburtstagstorte mit vier brennenden Kerzen auf einem langen Holztisch, daneben bunte \
            Papiergirlanden, zusammengefaltete Servietten und eine handgeschriebene Glückwunschkarte. Im Hintergrund \
            unterhalten sich mehrere Personen in einem hell erleuchteten Veranstaltungsraum.
            """,
            model: "studio-northstar/vision-chat-2-instruct-extended-context"
        )
        snapshot(
            VStack(alignment: .leading, spacing: 28) {
                FlatSection(PictureCopy.descriptionTitle) { ImageDescriptionNote(caption: PreviewMocks.bicycleCaption) }
                FlatSection(PictureCopy.descriptionTitle) { ImageDescriptionNote(caption: long) }
                ImageDescriptionNote(caption: long, compact: true)
            }
            .padding(),
            name: "picture-description-note",
            size: CGSize(width: 393, height: 620)
        )
        // Whether a compact note is cut is known once it is on screen.
        for (scheme, suffix) in [(ColorScheme.dark, ""), (.light, "-light")] {
            renderInWindow(
                VStack(alignment: .leading, spacing: 28) {
                    ImageDescriptionNote(caption: long, compact: true)
                    ImageDescriptionNote(caption: PreviewMocks.bicycleCaption, compact: true)
                }
                .padding()
                .frame(maxHeight: .infinity, alignment: .top)
                .background(Theme.bgPrimary),
                name: "picture-description-compact" + suffix,
                scheme: scheme,
                size: CGSize(width: 393, height: 360)
            )
        }
    }

    // MARK: - Models

    func testPictureScreens() throws {
        let overview = ModelsPreviewData.overview()
        let store = AppStore.preview(sourceLabelByType: ["gmail": "Gmail"])
        let describer = try XCTUnwrap(overview.capabilities.first { $0.role == PictureModelSections.describerRole })
        snapshot(
            Form {
                Section {
                    ForEach(Array(PictureWorkPreview.descriptionStates.enumerated()), id: \.offset) { _, status in
                        ImageDescriptionProgressRows(status: status) {}
                    }
                }
                .groupedRows()
            }
            .groupedPage(),
            name: "picture-description-states",
            size: CGSize(width: 393, height: 1000)
        )
        snapshot(
            ModelPickerSheet(
                cap: describer,
                overview: overview,
                pictureWork: PictureWorkPreview.work(),
                currentlyConfigured: true
            )
            .environment(store),
            name: "picture-describer-page",
            size: CGSize(width: 393, height: 2500),
            ignoresSafeArea: true
        )
        for (status, name) in [
            (PictureWorkPreview.ready, "ready"),
            (ImageCaptionsStatus(state: .off, images: 3410), "off"),
        ] {
            snapshot(
                ModelPickerSheet(
                    cap: describer,
                    overview: overview,
                    pictureWork: PictureWorkPreview.work(status),
                    currentlyConfigured: status.state != .off
                )
                .environment(store),
                name: "picture-describer-page-\(name)",
                size: CGSize(width: 393, height: 1000),
                ignoresSafeArea: true
            )
        }
        snapshot(
            Form { OlderPicturesSection(older: PictureWorkPreview.older, work: PictureWorkPreview.work()) }
                .groupedPage()
                .environment(store),
            name: "picture-older",
            size: CGSize(width: 393, height: 1850)
        )
    }

    func testPictureQuestions() {
        for recipient in ["api.northstar.example", nil] {
            snapshot(
                DescribePicturesSheet(
                    option: ModelManagement.PickerOption(
                        id: "northstar/vision-chat-2",
                        providerId: "northstar",
                        label: "vision-chat-2",
                        detail: "",
                        apply: .assign(value: "northstar/vision-chat-2")
                    ),
                    recipient: recipient,
                    existing: 3410,
                    onConfirm: { _ in }
                ),
                name: "picture-before-describing-\(recipient == nil ? "local" : "remote")",
                size: CGSize(width: 375, height: 667),
                ignoresSafeArea: true
            )
        }
        let contents = [
            ResyncContentOffer(content: .pictures, narrow: true, note: .mayMissInline),
            ResyncContentOffer(content: .pdfs, narrow: false),
        ]
        for picked in [nil, ResyncContent.pictures, .pdfs] {
            snapshot(
                SourceResyncSheet(
                    sourceName: "Gmail",
                    modes: SourceResyncMode.allCases,
                    brainNote: false,
                    contents: contents,
                    initialContent: picked,
                    onConfirm: { _ in }
                ),
                name: "picture-resync-\(picked?.rawValue ?? "everything")",
                size: CGSize(width: 393, height: 820),
                ignoresSafeArea: true
            )
        }
    }

    func testSourceContentPasses() {
        snapshot(SourceContentPassPreview.page, name: "picture-source-content-passes", size: CGSize(width: 393, height: 700))
    }

    func testPictureModelPages() throws {
        let overview = ModelsPreviewData.overview()
        snapshot(
            NavigationStack {
                ModelsContent(
                    overview: overview,
                    imageSearch: PhotoCopiesPreview.indexing,
                    imageDescriptions: PictureWorkPreview.describing
                )
                .background(Theme.bgPrimary.ignoresSafeArea())
                .navigationTitle("Models")
                .navigationBarTitleDisplayMode(.inline)
            }
            .environment(AppStore.preview()),
            name: "picture-models-list"
        )
        let imageSearch = try XCTUnwrap(overview.capabilities.first { $0.role == ImageSearchProgressRows.role })
        for (older, name) in [(PictureWorkPreview.older, "listed"), ([], "nothing-to-fetch"), (nil, "older-gateway")] {
            snapshot(
                ModelPickerSheet(
                    cap: imageSearch,
                    overview: overview,
                    imageSearch: PhotoCopiesPreview.ready,
                    pictureWork: PictureWork(older: older),
                    currentlyConfigured: true
                )
                .environment(AppStore.preview()),
                name: "picture-search-page-\(name)",
                size: CGSize(width: 393, height: older?.isEmpty == false ? 2500 : 1100),
                ignoresSafeArea: true
            )
        }
    }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

private struct PictureProbe: View {
    @Environment(\.documentPictures) private var pictures
    let handed: (Int) -> Void

    var body: some View {
        handed(pictures.previews.count)
        return Color.clear
    }
}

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
            .environment(AppStore.preview(
                statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding,
                sourceLabelByType: ["photos": "Photos"]
            ))
    }

    // MARK: - Without Image Understanding

    /// Pictures the app already knows of are not handed to the rows, and a
    /// document's own preview is shown as every preview was.
    func testWithoutImageUnderstandingNothingShowsAPicture() {
        PreviewMocks.primeDocumentPreviewImages()
        let on = PreviewMocks.statusSnapshotImageUnderstanding
        var optedOut = on
        optedOut.lab = LabFlags()
        let states: [(status: StatusSnapshot?, pictures: Int)] = [(on, 1), (optedOut, 0), (PreviewMocks.statusSnapshot, 0), (nil, 0)]
        for (status, expected) in states {
            var handed: Int?
            let probe = PictureProbe { handed = $0 }
                .documentPictures(for: [String]())
                .environment(\.documentPictures, DocumentPictures(previews: ["a": PreviewMocks.lakePhotoPreview]))
                .environment(AppStore.preview(statusSnapshot: status))
            let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 100))
            window.rootViewController = UIHostingController(rootView: probe)
            window.makeKeyAndVisible()
            window.layoutIfNeeded()
            window.isHidden = true
            XCTAssertEqual(handed, expected)
        }

        let store = AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshot)
        let inspector = DocumentInspectorSheet(
            doc: PreviewMocks.documentDetail,
            people: PreviewMocks.documentPeople,
            refs: PreviewMocks.documentRefs,
            attachments: PreviewMocks.documentAttachments,
            nearDupes: PreviewMocks.documentNearDupes,
            initialTab: .graph
        )
        snapshot(inspector.environment(store), name: "pictures-off-linked-documents", size: CGSize(width: 393, height: 1300))
        let firing = NavigationStack {
            WatchFiringContent(
                row: PreviewMocks.watchFiringRowDelivered,
                page: PreviewMocks.watchPage(),
                detail: PreviewMocks.watchFiringDetail
            )
        }
        snapshot(firing.environment(store), name: "pictures-off-watch-firing")
        snapshot(
            VStack(alignment: .leading, spacing: 24) {
                DocumentPreviewBanner(preview: PreviewMocks.cakePhotoPreview, title: "Cake")
                DocumentPreviewThumbnail(preview: PreviewMocks.cakePhotoPreview)
            }
            .padding()
            .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
            .environment(store),
            name: "pictures-off-preview",
            size: CGSize(width: 393, height: 620)
        )
    }

    func testAnImageSharedToAGatewayThatKeepsSmallCopies() {
        for (keeps, suffix) in [(false, "off"), (true, "on")] {
            let draft = PreviewMocks.shareDraft(files: true)
            draft.keepsSmallCopies = keeps
            snapshot(ShareComposer(draft: draft), name: "picture-share-\(suffix)")
        }
    }

    // MARK: - Rows

    func testDocumentIconStates() {
        snapshot(withPictures(DocumentIconGallery(), for: []), name: "picture-icons", size: CGSize(width: 393, height: 480))
        checkThatAPictureNeverChangesTheHeightOfItsRow()
    }

    /// A picture that arrives replaces the icon without moving the rows.
    private func checkThatAPictureNeverChangesTheHeightOfItsRow() {
        let store = AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)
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
        let store = AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)
        let view = NavigationStack {
            SearchBreadcrumbsView(provenance: provenance, documentId: "sample-root", store: store).padding()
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

    /// The bar of a quote takes any height it is offered, and must not take
    /// the lines of the description above it.
    func testADescriptionKeepsItsLinesInATimelineEntryWithAQuote() {
        func height(expanded: Bool, offered: CGFloat) -> CGFloat {
            UIHostingController(rootView: ImageDescriptionNote(
                caption: PreviewMocks.longCaption, compact: true, expanded: expanded
            ))
            .sizeThatFits(in: CGSize(width: 320, height: offered)).height
        }
        XCTAssertEqual(height(expanded: true, offered: 40), height(expanded: true, offered: 2000), accuracy: 1)
        XCTAssertGreaterThan(height(expanded: true, offered: 40), height(expanded: false, offered: 40) + 10)

        PreviewMocks.primeDocumentPreviewImages()
        for (scheme, suffix) in [(ColorScheme.dark, ""), (.light, "-light")] {
            renderInWindow(
                CitationsDrawer(trailAnnotations: PreviewMocks.quotedPhotoAnnotations, isOpen: .constant(true))
                    .environment(\.documentPictures, PreviewMocks.quotedPhotoPictures)
                    .environment(\.documentPreviewSource, PreviewMocks.documentPreviewSource)
                    .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)),
                name: "picture-description-with-quote" + suffix,
                scheme: scheme
            )
        }
        snapshot(
            ImageDescriptionNote(caption: PreviewMocks.longCaption, compact: true, expanded: true).padding(),
            name: "picture-description-expanded",
            size: CGSize(width: 393, height: 260)
        )
    }

    // MARK: - Models

    func testPictureScreens() throws {
        let overview = ModelsPreviewData.overview()
        let store = AppStore.preview(
            statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding,
            sourceLabelByType: ["gmail": "Gmail"]
        )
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
            size: CGSize(width: 393, height: 2700),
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
            Form {
                OlderPicturesSection(
                    older: PictureWorkPreview.older, work: PictureWorkPreview.work(), imageSearch: PhotoCopiesPreview.remote
                )
            }
            .groupedPage()
            .environment(store),
            name: "picture-older",
            size: CGSize(width: 393, height: 2250)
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
                    sources: ["gmail:maya.reeves@example.org", "whatsapp-messages:example", "gmail:example"],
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

    func testSourcesSayHowFarPicturesAre() {
        for (status, name) in [
            (PreviewMocks.statusSnapshot(imageSearch: PhotoCopiesPreview.indexing), "reading"),
            (
                PreviewMocks.statusSnapshot(imageSearch: PhotoCopiesPreview.ready, imageCaptions: PictureWorkPreview.describing),
                "describing"
            ),
            (PreviewMocks.statusSnapshot(imageSearch: PhotoCopiesPreview.ready, imageCaptions: PictureWorkPreview.ready), "done"),
        ] {
            snapshot(
                SourcesView(menuOpen: .constant(false)).environment(AppStore.preview(
                    sources: PreviewMocks.sources,
                    statusesBySource: PreviewMocks.syncStatuses,
                    deviceNames: PreviewMocks.deviceNames,
                    statusSnapshot: status,
                    indexStats: PreviewMocks.indexStatsComplete
                )),
                name: "picture-sources-\(name)"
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
            .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)),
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
                .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding)),
                name: "picture-search-page-\(name)",
                size: CGSize(width: 393, height: older?.isEmpty == false ? 2700 : 1100),
                ignoresSafeArea: true
            )
        }
    }

    func testImageSearchCopies() throws {
        let overview = ModelsPreviewData.overview()
        let imageSearch = try XCTUnwrap(overview.capabilities.first { $0.role == ImageSearchProgressRows.role })
        let failed = PictureWorkPreview.searching(
            failures: ["whatsapp:example": "The gateway could not be reached."],
            readingAgainFailure: "The gateway could not be reached."
        )
        for (status, work, name) in [
            (PhotoCopiesPreview.noModel, PictureWorkPreview.searching(), "steps"),
            (PhotoCopiesPreview.indexing, PictureWorkPreview.searching(), "copies"),
            (PhotoCopiesPreview.remote, failed, "failed"),
        ] {
            snapshot(
                ModelPickerSheet(
                    cap: imageSearch,
                    overview: overview,
                    imageSearch: status,
                    pictureWork: work,
                    currentlyConfigured: status.state != .off
                )
                .environment(AppStore.preview(
                    statusSnapshot: PreviewMocks.statusSnapshotImageUnderstanding,
                    sourceLabelByType: ["gmail": "Gmail", "whatsapp": "WhatsApp"]
                )),
                name: "picture-search-page-\(name)",
                size: CGSize(width: 393, height: 1700),
                ignoresSafeArea: true
            )
        }
    }
}

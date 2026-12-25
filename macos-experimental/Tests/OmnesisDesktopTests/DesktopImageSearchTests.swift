// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Foundation
import Omnesis
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Finding pictures by what they show: its page in Settings › AI, the pictures and the mark on search results,
/// and the pictures beside an answer. The library is a fixture on this Mac; every name in it is invented.
@MainActor
final class DesktopImageSearchTests: XCTestCase {
    private static let role = "image-embedder"
    private static let drive = "example-drive:maya@example.com"

    // MARK: State

    func testEachStateReadsAsOneLine() throws {
        XCTAssertNil(try state(#"{"state":"off"}"#).progress)
        XCTAssertNil(try state(#"{"state":"unavailable","reason":"The model server is not answering."}"#).progress)
        XCTAssertEqual(try state(#"{"state":"ready","images":1,"embedded":1}"#).progress, "1 image searchable")
        let indexing = try state(#"{"state":"indexing","images":1240,"embedded":310,"servingPrevious":true,"failed":2}"#)
        XCTAssertEqual(indexing.progress, "Preparing for the new model: \(310.formatted()) of \(1240.formatted()) images")
        XCTAssertEqual(
            indexing.notes,
            "Search keeps using the previous model until then. The model could not read 2 images. They can still be found by their text."
        )
        let remote =
            try state(
                #"{"state":"ready","images":3,"embedded":2,"failed":1,"remote":true,"recipient":"ai.example.com","model":"picture-embed"}"#
            )
        XCTAssertEqual(
            remote.notes,
            "The model could not read 1 image. It can still be found by its text. "
                + "Your library sends the small copies to ai.example.com, which runs picture-embed."
        )
        XCTAssertNil(try state(#"{"state":"ready","images":3,"embedded":3}"#).notes)
    }

    // MARK: Settings

    func testTheAITabListsImageSearchWithItsProgress() async throws {
        for (name, search) in Self.states {
            let library = try library(search: search)
                let page = try DesktopModelsView(
                initialOverview: Self.overview(assigned: name != "off"), context: library.context
            )
            try await draw(page, library.store, "models-list-" + name, height: 620) { view in
                (try? DesktopAccessibilityDriver.element("model-capability-" + Self.role, in: view)) != nil
                    && (name != "ready" || (try? DesktopAccessibilityDriver.contains("1,238 images searchable", in: view)) == true)
            }
        }
    }

    func testThePageSaysWhatEachStateMeans() async throws {
        let expected = [
            "off": "It needs a server running a model that understands both pictures and words",
            "indexing": "310 of 1,240 images searchable",
            "previous": "Search keeps using the previous model until then.",
            "ready": "The model could not read 2 images.",
            "unavailable": "The model server at 127.0.0.1:9001 is not answering.",
        ]
        for (name, search) in Self.states {
            let library = try library(search: search)
                let model = try await loaded(library, assigned: name != "off")
            let page = DesktopModelCapabilityPage(role: Self.role, model: model)
            try await draw(page, library.store, "models-page-" + name) { view in
                try DesktopAccessibilityDriver.contains(XCTUnwrap(expected[name]), in: view)
                    && (name != "off" || (try? DesktopAccessibilityDriver.element("model-current-" + Self.role, in: view)) == nil)
                    && ((try? DesktopAccessibilityDriver.element("image-search-reembed", in: view)) != nil) ==
                    !["off", "unavailable"].contains(name)
            }
        }
    }

    func testDeletingCopiesAndReadingAgainAskFirst() async throws {
        let library = try library(search: Self.ready)
        let model = try await loaded(library, assigned: true)
        let page = DesktopModelCapabilityPage(role: Self.role, model: model)
        try await confirm(
            page, library.store, "models-delete-confirm", press: "image-copies-delete-" + Self.drive,
            says: "Their text stays searchable. New pictures still get copies while “Keep small image copies” is on."
        )
        try await confirm(
            page, library.store, "models-delete-device-confirm", press: "image-copies-delete-example-photos:phone",
            says: "New copies are controlled on the device that sends them"
        )
        try await confirm(
            page, library.store, "models-reembed-confirm", press: "image-search-reembed", says: "Text search is unaffected."
        )
        XCTAssertFalse(
            library.fixture.requests.contains { ["DELETE", "POST"].contains($0.httpMethod) },
            "Nothing is sent before the person agrees"
        )

        try await model.deleteImageCopies(sourceId: Self.drive)
        try await model.readImagesAgain()
        let sent = library.fixture.requests.filter { ["DELETE", "POST"].contains($0.httpMethod) }
        XCTAssertEqual(sent.map { $0.url?.path }, ["/documents/previews", "/admin/image-search/reembed"])
        XCTAssertEqual(sent.first?.url?.query, "sourceId=example-drive%3Amaya%40example.com")
    }

    func testAModelOutsideTheLibrarysComputerIsConfirmedAsSendingPictures() async throws {
        let library = try library(search: Self.off)
        let model = try DesktopAISettingsModel(context: library.context, overview: Self.overview(assigned: false, only: "studio"))
        try await confirm(
            DesktopModelCapabilityPage(role: Self.role, model: model), library.store, "models-remote-confirm",
            press: "model-choice-\(Self.role)-studio/fictional-vision-embed",
            says: "models.example.com will receive the small copy of every image Omnesis keeps, including phone photos"
        )
        XCTAssertFalse(library.fixture.requests.contains { $0.httpMethod == "PATCH" })
    }

    func testOnlyTheServicesMadeForItAreOffered() async throws {
        let library = try library(search: Self.off, extraPresets: true)
        let model = DesktopAISettingsModel(context: library.context)
        await model.load()
        let offered = try DesktopAIProviderCatalog.servers(XCTUnwrap(model.roleProviders[Self.role]), overview: XCTUnwrap(model.overview))
        XCTAssertEqual(offered.map(\.name), ["Your own server (vLLM)", "Jina", "Other server"])
        let page = DesktopModelCapabilityPage(role: Self.role, model: model)
        try await draw(page, library.store, "models-services", height: 1000) { view in
            try DesktopAccessibilityDriver.contains("Your own server (vLLM)", in: view)
                && !DesktopAccessibilityDriver.contains("Example Chat Service", in: view)
                && (try? DesktopAccessibilityDriver.element("model-group-\(Self.role)-home", in: view)) != nil
        }
        let own = DesktopAIServerPage(provider: offered[0], preset: model.roleProviders[Self.role]?.first, model: model)
        try await draw(own, library.store, "models-own-server", height: 520) { view in
            (try? DesktopAccessibilityDriver.element("server-address", in: view)) != nil
        }
    }

    func testAServersNameAndAddressAreChecked() throws {
        let overview = try Self.overview(assigned: true)
        func problem(_ name: String, _ address: String) -> String? {
            DesktopAIServerPage.problem(name: name, address: address, overview: overview)
        }
        XCTAssertNil(problem("vllm", "http://localhost:8004"))
        XCTAssertNotNil(problem("home", "http://localhost:8004"))
        XCTAssertNotNil(problem("two words", "http://localhost:8004"))
        XCTAssertNotNil(problem("vllm", "localhost:8004"))
    }

    // MARK: Pictures

    func testThePicturesTheTopLeavesOutAreOffered() throws {
        let answer = try JSONDecoder().decode(DesktopSearchAnswer.self, from: Data("""
        {"imageMatches":18,"results":[
          {"documentId":"a","sourceId":"example-photos:phone","documentType":"photo","title":"IMG_2041.HEIC","sourceCreatedAt":"2026-11-14T18:42:00Z",
           "chunkText":"Photo IMG_2041.HEIC","score":0.9,"imageMatch":true},
          {"documentId":"b","sourceId":"example-photos:phone","documentType":"photo","title":"IMG_2042.HEIC","sourceCreatedAt":"2026-11-14T18:42:00Z",
           "chunkText":"Photo IMG_2042.HEIC in Lisbon","score":0.8}]}
        """.utf8))
        let results = answer.response.results
        XCTAssertEqual(results.map(DesktopSearchResultRow.repeatsTitle), [true, false])
        func line(_ matches: Int?, only: Bool = false) -> String? {
            DesktopSearchView.pictureLine(matches: matches, results: results, only: only)
        }
        XCTAssertEqual(line(answer.imageMatches), "18 pictures match")
        XCTAssertEqual(line(18, only: true), "Showing only pictures")
        XCTAssertNil(line(1))
        XCTAssertNil(line(0))
        XCTAssertNil(line(nil))
    }

    func testSearchResultsShowTheirPictureAndSayWhenItWasTheMatch() async throws {
        let library = try library(search: Self.ready)
        let response = try JSONDecoder().decode(SearchResponse.self, from: Data("""
        {"results":[
          {"documentId":"harbour","sourceId":"\(Self
            .drive)","documentType":"file","title":"IMG_2041.jpg","sourceCreatedAt":"2026-11-14T18:42:00Z",
           "chunkText":"Three boats at anchor under a red evening sky.","score":0.9,"imageMatch":true,"preview":\(Self.preview("harbour"))},
          {"documentId":"lake","sourceId":"\(Self
            .drive)","documentType":"file","title":"Campsite by the lake.jpg","sourceCreatedAt":"2026-11-16T08:05:00Z",
           "chunkText":"Orange tent on the shore, two boats on the water.","score":0.8,"preview":\(Self.preview("lake"))},
          {"documentId":"list","sourceId":"example-notes:maya","documentType":"note","title":"Coast trip packing list",
           "sourceCreatedAt":"2026-11-10T09:00:00Z","chunkText":"Life jackets for the boats.","score":0.6}],
         "timing":{"totalMs":41},"stages":{"image":{"status":"ok","candidates":12}}}
        """.utf8))
        XCTAssertEqual(response.results.map(\.imageMatch), [true, false, false])
        XCTAssertTrue(DesktopSearchView.report(response).contains("12 image matches"))
        let page = DesktopSearchView(
            initialQuery: "boats",
            initialCompletedQuery: "boats",
            initialResults: response.results,
            initialImageMatches: 12,
            context: library.context
        )
        try await draw(page, library.store, "search", height: 480) { view in
            @MainActor func spoken(_ id: String) throws -> String {
                try DesktopAccessibilityDriver.element("search-document-" + id, in: view).accessibilityTextValue() ?? ""
            }
            return try DesktopAccessibilityDriver.contains("12 pictures match", in: view)
                && spoken("harbour").contains("Matched by image") && !spoken("lake").contains("Matched by image")
                && Self.askedForPictures(library, 2)
        }
    }

    func testAPersonsDocumentsShowTheirPicture() async throws {
        let library = try library(search: Self.ready)
        let model = DesktopPersonModel()
        await model.load(id: "maya", context: library.context)
        XCTAssertEqual(model.documents.map { $0.preview?.url }, ["/documents/harbour/preview", "/documents/lake/preview", nil])
        let person = try XCTUnwrap(model.person)
        let page = DesktopPersonDocumentsSection(
            person: person, documents: model.documents, loaded: true, hasMore: false, open: { _ in }, openPerson: { _, _ in }, loadMore: {}
        ).padding()
        try await draw(page, library.store, "person-documents", height: 360) { view in
            try DesktopAccessibilityDriver.contains("Documents (3)", in: view) && Self.askedForPictures(library, 2)
        }
    }

    func testSourcesOfAnAnswerShowTheKeptPictures() async throws {
        let library = try library(search: Self.ready)
        let ref = """
        {"documentId":"harbour","sourceType":"example-drive","sourceId":"\(Self
            .drive)","documentType":"file","title":"IMG_2041.jpg","ts":1794681720000}
        """
        let lake = """
        {"documentId":"lake","sourceType":"example-drive","sourceId":"\(Self
            .drive)","documentType":"file","title":"Campsite by the lake.jpg","ts":1794816300000}
        """
        let list = """
        {"documentId":"list","sourceType":"example-notes","sourceId":"example-notes:maya","documentType":"note","title":"Coast trip packing list","ts":1794301200000}
        """
        let messages = try JSONDecoder().decode([ChatMessage].self, from: Data("""
        [{"role":"user","parts":[{"kind":"text","text":"When did we photograph the boats?"}]},
         {"role":"assistant","parts":[
           {"kind":"tool_use","toolCallId":"c1","tool":"annotate","args":{"documentId":"harbour"}},
           {"kind":"tool_use","toolCallId":"c2","tool":"annotate","args":{"documentId":"lake"}},
           {"kind":"tool_use","toolCallId":"c3","tool":"annotate","args":{"documentId":"list"}}]},
         {"role":"user","parts":[
           {"kind":"tool_result","toolCallId":"c1","result":{"kind":"annotate.recorded","documentId":"harbour","ref":\(
               ref
           ),"quote":"Three boats at anchor."}},
           {"kind":"tool_result","toolCallId":"c2","result":{"kind":"annotate.recorded","documentId":"lake","ref":\(
               lake
           ),"quote":"Orange tent on the shore."}},
           {"kind":"tool_result","toolCallId":"c3","result":{"kind":"annotate.recorded","documentId":"list","ref":\(
               list
           ),"quote":"Life jackets."}}]},
         {"role":"assistant","parts":[{"kind":"text","text":"You photographed the boats on **14 November**, at dusk in the harbour."}]}]
        """.utf8))
        let chat = DesktopChat()
        chat.attach(library.context.api, context: library.context)
        defer { chat.detach() }
        chat.sessionId = "fixture-session"
        await chat.engine.applyHostedSession(CreateSessionResponse(
            sessionId: "fixture-session", model: "fictional-model", backend: "fixture", title: "Boats", messages: messages
        ))
        let page = DesktopAskView(initialChat: chat).environment(\.askActivityFrozen, true)
        try await draw(page, library.store, "ask-sources", width: 1080, height: 740) { view in
            try DesktopAccessibilityDriver.contains("Preview of IMG_2041.jpg", in: view)
                && DesktopAccessibilityDriver.contains("Preview of Campsite by the lake.jpg", in: view)
                && !DesktopAccessibilityDriver.contains("Preview of Coast trip packing list", in: view)
                && Self.askedForPictures(library, 2)
        }
        XCTAssertEqual(library.fixture.requests.filter { $0.url?.path == "/documents/bulk" }.count, 2, "Once for each appearance drawn")
    }

    // MARK: Fixture

    private struct Library {
        let fixture: PortalFixture
        let store: DesktopStore
        let context: DesktopAPIContext
    }

    private static let copies = """
    "sources":[{"sourceId":"\(drive)","images":1186,"bytes":91400000},{"sourceId":"example-photos:phone","images":54,"bytes":3900000}]
    """
    private static let off = #"{"state":"off","sources":[]}"#
    private static let ready = """
    {"state":"ready","model":"fictional-vision-embed","images":1240,"embedded":1238,"failed":2,"bytes":95300000,\(copies)}
    """
    private static let states = [
        ("off", off),
        ("indexing", #"{"state":"indexing","images":1240,"embedded":310,"bytes":95300000,"# + copies + "}"),
        ("previous", #"{"state":"indexing","images":1240,"embedded":310,"servingPrevious":true,"bytes":95300000,"# + copies + "}"),
        ("ready", ready),
        (
            "unavailable",
            #"{"state":"unavailable","reason":"The model server at 127.0.0.1:9001 is not answering.","images":1240,"bytes":95300000,"# +
                copies + "}"
        ),
    ]

    private static func preview(_ id: String) -> String {
        """
        {"url":"/documents/\(id)/preview","contentType":"image/png","width":480,"height":320,"capturedAt":"2026-11-20T10:00:00Z"}
        """
    }

    private func state(_ json: String) throws -> DesktopImageSearch {
        try JSONDecoder().decode(DesktopImageSearch.self, from: Data(json.utf8))
    }

    private static func overviewJSON(assigned: Bool, only: String? = nil, extraPresets: Bool = false) -> String {
        let backends = [
            "home": #""home":{"type":"http","status":"ok","url":"http://127.0.0.1:9001/v1","models":["fictional-vision-embed"],"modelRoles":{"fictional-vision-embed":["image-embedder"]}}"#,
            "studio": #""studio":{"type":"http","status":"ok","url":"https://models.example.com/v1","models":["fictional-vision-embed"],"modelRoles":{"fictional-vision-embed":["image-embedder"]}}"#,
        ].filter { only == nil || $0.key == only }.sorted { $0.key < $1.key }.map(\.value).joined(separator: ",")
        let chat = #","chat":{"type":"http","status":"ok","preset":"example-chat","url":"https://chat.example.com","models":["fictional-chat"],"modelRoles":{"fictional-chat":["agent"]}}"#
        let offered = #","providers":[{"id":"vllm","name":"vLLM","kind":"local","defaultUrl":"http://localhost:8004"},{"id":"jina","name":"Jina","kind":"cloud","defaultUrl":"https://api.jina.ai"}]"#
        let presets = #","presets":[{"id":"example-chat","name":"Example Chat Service","kind":"cloud","defaultUrl":"https://chat.example.com"}]"#
        let display = #""image-embedder":{"providerId":"home","providerLabel":"home","modelName":"fictional-vision-embed","available":true,"configured":true}"#
        let used = #""image-embedder":{"kind":"http","available":true,"backendKey":"home","model":"fictional-vision-embed"}"#
        return """
        {"assignmentDisplays":{\(assigned ? display : "")},
         "capabilities":[{"role":"agent","title":"Agent","description":"Answers questions.","icon":"chat"},
           {"role":"embedder","title":"Embedder","description":"Finds related information.","icon":"search"},
           {"role":"image-embedder","title":"Image search","description":"Finds pictures by what they show.","icon":"image"\(extraPresets ?
            offered : "")},
           {"role":"ocr","title":"OCR","description":"Reads images.","icon":"scan"}],
         "inference":{"backends":{\(backends)\(extraPresets ? chat : "")},"assignments":{\(assigned ? used :
            "")}},"catalog":[],"installed":[]\(extraPresets ? presets : "")}
        """
    }

    private static func overview(assigned: Bool, only: String? = nil) throws -> ModelsOverview {
        try JSONDecoder().decode(ModelsOverview.self, from: Data(overviewJSON(assigned: assigned, only: only).utf8))
    }

    /// A library that answers what these pages read, and gives the pictures drawn for it. Its session is never
    /// invalidated: a page may still be asking when its test ends, and a request on an invalidated session ends the
    /// whole test process.
    private func library(search: String, extraPresets: Bool = false) throws -> Library {
        let pictures = ["harbour": DrawnPicture.harbour.png, "lake": DrawnPicture.lake.png]
        let models = Self.overviewJSON(assigned: search != Self.off, extraPresets: extraPresets)
        let previews = "{\"docs\":{\"harbour\":{\"preview\":\(Self.preview("harbour"))},\"lake\":{\"preview\":\(Self.preview("lake"))},\"list\":{}}}"
        let fixture = try PortalFixture { request in
            let path = request.url?.path ?? ""
            if let picture = pictures.first(where: { path == "/documents/\($0.key)/preview" }) { return .picture(picture.value) }
            switch path {
            case "/admin/models": return .json(models)
            case "/admin/model-credentials": return .json(#"{"items":[],"pageInfo":{"hasMore":false,"limit":50}}"#)
            case "/agent/model":
                return .json(#"{"providerId":"home","providerLabel":"home","modelName":"fictional-chat","available":true,"configured":true}"#)
            case "/admin/image-search": return .json(search)
            case "/admin/image-search/reembed": return .json(#"{"started":true}"#)
            case "/documents/previews": return .json(#"{"deleted":1186}"#)
            case "/documents/bulk": return .json(previews)
            case "/people/maya": return .json(#"{"id":"maya","canonicalName":"Maya Reeves","source":"auto","isSelf":false,"aliases":[]}"#)
            case "/people/maya/documents":
                return .json(#"{"items":[{"id":"harbour","roles":["author"]},{"id":"lake","roles":["author"]},{"id":"list","roles":["mentioned"]}],"pageInfo":{"hasMore":false,"limit":30}}"#)
            default: return .status(404)
            }
        }
        let store = DesktopStore.preview()
        store.api = fixture.api
        store.sources = try JSONDecoder().decode([DesktopSource].self, from: Data("""
        [{"id":"\(Self.drive)","type":"example-drive","accountId":"maya@example.com","enabled":true,"deviceId":"d1"},
         {"id":"example-photos:phone","type":"example-photos","accountId":"local","enabled":true,"deviceId":"d2","pushBased":true}]
        """.utf8))
        store.descriptors = try JSONDecoder().decode([DesktopDescriptor].self, from: Data("""
        [\(Self.descriptor("example-drive", "Example Drive", "#297D62")),\(Self.descriptor("example-photos", "Example Photos", "#3467C5")),
         \(Self.descriptor("example-notes", "Example Notes", "#B8860B"))]
        """.utf8))
        return try Library(fixture: fixture, store: store, context: XCTUnwrap(store.apiContext))
    }

    private func loaded(_ library: Library, assigned: Bool) async throws -> DesktopAISettingsModel {
        let model = try DesktopAISettingsModel(context: library.context, overview: Self.overview(assigned: assigned))
        await model.load()
        XCTAssertNotNil(model.imageSearch)
        return model
    }

    private static func askedForPictures(_ library: Library, _ count: Int) -> Bool {
        Set(library.fixture.requests.compactMap { $0.url?.path }.filter { $0.hasSuffix("/preview") }).count == count
    }

    // MARK: Drawing

    /// Draws a page once it says what it should, in light and dark.
    private func draw(
        _ page: some View, _ store: DesktopStore, _ name: String, width: CGFloat = 860, height: CGFloat = 820,
        until ready: @MainActor (NSView) throws -> Bool
    ) async throws {
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let window = open(page, store, appearance, CGSize(width: width, height: height))
            defer { close(window) }
            let view = try XCTUnwrap(window.contentView)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait(name) { try ready(view) }
            // The last picture is decoded after it was asked for.
            try await Task.sleep(for: .milliseconds(300))
            try write(view, name, appearance)
        }
    }

    /// Presses a button that asks first, checks what the question says, and dismisses it.
    private func confirm(
        _ page: some View, _ store: DesktopStore, _ name: String, press button: String, says text: String
    ) async throws {
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let window = open(page, store, appearance, CGSize(width: 860, height: 820))
            defer { close(window) }
            let view = try XCTUnwrap(window.contentView)
            try await DesktopAccessibilityDriver.materializeOwnedApplication()
            try await wait(name) { (try? DesktopAccessibilityDriver.element(button, in: view)) != nil }
            try DesktopAccessibilityDriver.press(button, in: view)
            try await wait(name + " question") { window.attachedSheet != nil }
            let sheet = try XCTUnwrap(window.attachedSheet)
            let question = try XCTUnwrap(sheet.contentView)
            try await wait(name + " text") { Self.words(question).contains(text) }
            try await Task.sleep(for: .milliseconds(300))
            try write(question, name, appearance)
            window.endSheet(sheet, returnCode: .cancel)
        }
    }

    private static func words(_ view: NSView) -> String {
        (((view as? NSTextField).map { [$0.stringValue] } ?? []) + view.subviews.map(words)).joined(separator: " ")
    }

    private func open(_ page: some View, _ store: DesktopStore, _ appearance: NSAppearance.Name, _ size: CGSize) -> NSWindow {
        let hosting = NSHostingView(rootView: NavigationStack { page }.environment(store)
            .frame(maxWidth: .infinity, maxHeight: .infinity).omnesisTheme()
            .environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark).background(DesktopTheme.canvas))
        hosting.sizingOptions = []
        hosting.frame = NSRect(origin: .zero, size: size)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: appearance)
        window.contentView = hosting
        window.makeKeyAndOrderFront(nil)
        return window
    }

    /// Takes the page off its window, which ends the requests it repeats.
    private func close(_ window: NSWindow) {
        window.contentView = nil
        window.close()
    }

    private func wait(_ what: String, _ ready: @MainActor () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while try !ready() {
            guard ContinuousClock.now < deadline else { return XCTFail("\(what) did not appear") }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    private func write(_ view: NSView, _ name: String, _ appearance: NSAppearance.Name) throws {
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        view.layoutSubtreeIfNeeded()
        let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent("image-search-\(name)-\(appearance.rawValue).png"))
    }

    private static func descriptor(_ id: String, _ name: String, _ color: String) -> String {
        let svg = """
        <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><rect width="24" height="24" rx="6" fill="\(
            color
        )"/>\
        <path d="M7 8h10v8H7z" fill="none" stroke="#FFF" stroke-width="1.6"/></svg>
        """
        let image = "data:image/svg+xml;base64," + Data(svg.utf8).base64EncodedString()
        return """
        {"id":"\(id)","name":"\(name)","description":"Invented","hasAuthFlow":false,"hasDiscover":false,
         "icon":{"imageDataUri":"\(image)","color":"\(color)"}}
        """
    }
}

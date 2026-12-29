// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import Foundation
import Observation
@testable import OmnesisDesktop
import SwiftUI
import XCTest

/// Stops the test process with a readable reason when the main thread stops answering, so a page
/// that loops in layout fails the test instead of hanging the whole run.
final class MainThreadWatchdog: @unchecked Sendable {
    private let lock = NSLock()
    private var beat = ContinuousClock.now
    private var stage = "starting"
    private var running = true
    private var timer: Timer?

    @MainActor init(limit: Duration = .seconds(10)) {
        timer = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in self?.touch() }
        RunLoop.main.add(timer!, forMode: .common)
        let thread = Thread { [self] in
            while true {
                Thread.sleep(forTimeInterval: 0.25)
                lock.lock()
                let (alive, last, current) = (running, beat, stage)
                lock.unlock()
                guard alive else { return }
                if ContinuousClock.now - last > limit {
                    fatalError("The main thread stopped responding for \(limit) while \(current)")
                }
            }
        }
        thread.start()
    }

    private func touch() {
        lock.lock()
        beat = .now
        lock.unlock()
    }

    func enter(_ stage: String) {
        lock.lock()
        self.stage = stage
        beat = .now
        lock.unlock()
    }

    @MainActor func stop() {
        timer?.invalidate()
        lock.lock()
        running = false
        lock.unlock()
    }
}

/// The library's own window, with a scripted gateway serving three invented people and their
/// calendar documents linked in a ring.
@MainActor
final class DesktopLibraryNavigationTests: XCTestCase {
    struct Mounted {
        let fixture: ScriptedAgentFixture
        let store: DesktopStore
        let window: NSWindow
        let hosting: NSView
    }

    func mount(_ destination: DesktopStore.Destination) async throws -> Mounted {
        let fixture = try await ScriptedAgentFixture.start()
        let connection = try JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ]))
        DesktopActionRouter.shared.pending = nil
        let store = DesktopStore(startRuntime: false)
        store.state = try JSONDecoder().decode(DesktopState.self, from: JSONSerialization.data(withJSONObject: [
            "phase": "ready", "mode": "home", "encrypted": true,
            "connection": ["url": fixture.url.absoluteString, "token": "gui-fixture-token"],
        ]))
        store.api = try DesktopAPI(connection: connection)
        store.destination = destination
        let hosting = NSHostingView(rootView: DesktopRootView().environment(store))
        hosting.frame = NSRect(x: 0, y: 0, width: 1080, height: 740)
        let window = NSWindow(
            contentRect: hosting.frame,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: .aqua)
        window.contentView = hosting
        watched = window
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        return Mounted(fixture: fixture, store: store, window: window, hosting: hosting)
    }

    /// The window whose state a timeout describes.
    var watched: NSWindow?

    func wait(_ what: String, _ condition: () throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(8)
        while ContinuousClock.now < deadline {
            if (try? condition()) == true { return }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTFail("Timed out waiting for \(what); \(describe(watched))")
        throw URLError(.timedOut)
    }

    /// The window's title and the identifiers it shows, so a timeout says which page was in front.
    private func describe(_ window: NSWindow?) -> String {
        guard let window, let content = window.contentView else { return "no window" }
        let identifiers = ((try? DesktopAccessibilityDriver.elements(in: content)) ?? [])
            .compactMap { $0.accessibilityIdentifier() }.filter { !$0.isEmpty && !$0.hasPrefix("_") }
        return "window “\(window.title)” shows [\(Set(identifiers).sorted().joined(separator: ", "))]"
    }

    func has(_ identifier: String, _ mounted: Mounted) -> Bool {
        (try? DesktopAccessibilityDriver.element(identifier, in: mounted.hosting)) != nil
    }

    /// Evidence only: a locked build host refuses screen capture, which is not this test's subject.
    func capture(_ mounted: Mounted, _ name: String) async {
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try? FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        try? await DesktopSnapshotRenderer.captureOwnedWindow(mounted.window, output: output, name: name, appearance: .aqua)
    }

    // MARK: - Navigator

    func testNavigatorGoesBackOnlyFromTheFrontPageAndAMergeReturnsToItsPerson() {
        let maya = DesktopPersonSelection(id: "person-maya", name: "Maya Reeves")
        let review = DesktopDocumentSelection(id: "doc-review", title: "Draft review with Jamie", originalURL: nil)
        let navigator = DesktopLibraryNavigator()
        navigator.open(.person(maya))
        navigator.open(.document(review))
        navigator.open(.person(maya))
        navigator.open(.merge(maya))
        XCTAssertEqual(navigator.path.count, 4, "The same person can be open twice, at different depths")
        navigator.back(from: .document(review))
        XCTAssertEqual(navigator.path.count, 4, "A page under the front page never closes the pages over it")
        navigator.close(.merge(maya))
        XCTAssertEqual(navigator.path, [.person(maya), .document(review), .person(maya)], "A saved merge goes back to the person it merged")
        navigator.close(.person(maya))
        XCTAssertEqual(navigator.path, [.person(maya), .document(review)], "Closing a page closes the pages over it and nothing under it")
        navigator.back(from: .document(review))
        XCTAssertEqual(navigator.path, [.person(maya)])
    }

    func testRepeatedLayoutDoesNotRepublishTheFrontPage() throws {
        let navigator = DesktopLibraryNavigator()
        let editor = UUID(), page = UUID()
        let shown = Binding<Bool>.constant(true)
        navigator.present(id: editor, binding: shown) { AnyView(Text("Editor")) }
        navigator.present(id: page, binding: shown) { AnyView(Text("Review")) }
        let front = try XCTUnwrap(navigator.path.last)
        let inFront = withObservationTracking {
            navigator.isInFront(front)
        } onChange: {
            XCTFail("An unchanged front page must not invalidate layout")
        }
        XCTAssertTrue(inFront)
        navigator.present(id: editor, binding: shown) { XCTFail("The editor should be preserved"); return AnyView(EmptyView()) }
        navigator.present(id: page, binding: shown) { XCTFail("The review should be preserved"); return AnyView(EmptyView()) }
        navigator.present(id: UUID(), binding: .constant(false)) { AnyView(EmptyView()) }
        XCTAssertEqual(navigator.path.count, 2)
    }

    func testAPageAndTheOneThatOpenedItCloseTogether() {
        let navigator = DesktopLibraryNavigator()
        let shown = Binding<Bool>.constant(true)
        let under = DesktopLibraryRoute.place(DesktopPlacePage(id: "a-source") { AnyView(EmptyView()) })
        navigator.present(id: "setup", binding: shown) { AnyView(EmptyView()) }
        XCTAssertFalse(navigator.closeWithOpener(id: "setup"), "Nothing on the path opened it")
        navigator.path = [under]
        navigator.present(id: "catalog", binding: shown) { AnyView(EmptyView()) }
        navigator.present(id: "setup", binding: shown) { AnyView(EmptyView()) }
        XCTAssertFalse(navigator.closeWithOpener(id: "another"))
        XCTAssertEqual(navigator.path.count, 3)
        XCTAssertTrue(navigator.closeWithOpener(id: "setup"))
        XCTAssertEqual(navigator.path, [under])
    }

    private struct Remade: View {
        @Bindable var selection: DesktopSourceCatalogSelection
        let navigator: DesktopLibraryNavigator
        var generation = 0

        var body: some View {
            DesktopLibraryStack(navigator: navigator) {
                Text("Sources").desktopPage(item: $selection.chosen, key: selection.setupPage) { Text($0.descriptor.name) }
                    .id(generation)
            }
        }
    }

    func testAPageThatIsDrawnAnewDoesNotOpenItsPageTwice() async throws {
        let selection = DesktopSourceCatalogSelection()
        let navigator = DesktopLibraryNavigator()
        let store = DesktopStore.preview()
        let host = NSHostingView(rootView: Remade(selection: selection, navigator: navigator).environment(store))
        host.frame = NSRect(x: 0, y: 0, width: 900, height: 700)
        let window = NSWindow(contentRect: host.frame, styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = host
        watched = window
        window.makeKeyAndOrderFront(nil)
        defer {
            window.contentView = nil
            window.close()
        }
        let all = try JSONDecoder().decode([DesktopDescriptor].self, from: Data(SourceRenderFixtures.descriptorsJSON().utf8))
        selection.chosen = try .init(descriptor: XCTUnwrap(all.first), added: [])
        try await wait("the page") { navigator.path.count == 1 }
        host.rootView = Remade(selection: selection, navigator: navigator, generation: 1).environment(store)
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(navigator.path.count, 1)
        XCTAssertNotNil(selection.chosen)
        selection.chosen = nil
        try await wait("the page to close") { navigator.path.isEmpty }
    }

    func testBoundPagesAndDocumentsShareThePathAndRestoreBindingsOnBack() throws {
        let source = DesktopLibraryRoute.place(DesktopPlacePage(id: "a-source") { AnyView(EmptyView()) })
        let review = DesktopLibraryRoute.document(DesktopDocumentSelection(id: "doc-review", title: "Draft review with Jamie", originalURL: nil))
        let navigator = DesktopLibraryNavigator()
        var moving = true
        var confirming = true
        var closed: [String] = []
        let move = UUID()
        let movingBinding = Binding(get: { moving }, set: { moving = $0; closed.append("move") })
        let confirmingBinding = Binding(get: { confirming }, set: { confirming = $0; closed.append("confirm") })
        navigator.open(source)
        navigator.present(id: move, binding: movingBinding) { AnyView(Text("Move")) }
        let movePage = try XCTUnwrap(navigator.path.last)
        XCTAssertFalse(navigator.isInFront(source))
        navigator.open(review)
        let beforeBack = navigator.path
        navigator.back(from: review)
        navigator.reconcilePoppedPages(from: beforeBack)
        XCTAssertTrue(navigator.isInFront(movePage))
        XCTAssertTrue(moving)
        navigator.present(id: UUID(), binding: confirmingBinding) { AnyView(Text("Confirm")) }
        let beforeClose = navigator.path
        navigator.close(movePage)
        navigator.reconcilePoppedPages(from: beforeClose)
        XCTAssertTrue(navigator.isInFront(source))
        XCTAssertFalse(moving)
        XCTAssertFalse(confirming)
        XCTAssertEqual(closed, ["confirm", "move"])
        moving = true
        navigator.present(id: move, binding: movingBinding) { AnyView(Text("Move again")) }
        XCTAssertEqual(navigator.path.count, 2)
        moving = false
        navigator.present(id: move, binding: movingBinding) { AnyView(EmptyView()) }
        XCTAssertEqual(navigator.path, [source])
    }

    // MARK: - Person ↔ document

    /// People → a person → their document → a person on it → … six pages deep, then back again.
    /// Each page must open, show its own content and leave the main thread free.
    func testPeopleAndDocumentsOpenEachOtherToAnyDepthAndGoBack() async throws {
        let watchdog = MainThreadWatchdog()
        defer { watchdog.stop() }
        let mounted = try await mount(.people)
        defer { mounted.window.close()
            mounted.fixture.stop()
        }

        let chain: [(press: String, title: String, ready: String)] = [
            ("person-person-maya", "Maya Reeves", "person-document-doc-review"),
            ("person-document-doc-review", "Draft review with Jamie", "document-person-person-jamie"),
            ("document-person-person-jamie", "Jamie Lopez", "person-document-doc-planning"),
            ("person-document-doc-planning", "Planning call with Sarah", "document-person-person-sarah"),
            ("document-person-person-sarah", "Sarah Mendez", "person-document-doc-retro"),
            ("person-document-doc-retro", "Retrospective with Maya", "document-person-person-maya"),
        ]
        watchdog.enter("loading People")
        try await wait("the People list") { has("person-person-maya", mounted) }
        for (depth, step) in chain.enumerated() {
            watchdog.enter("opening page \(depth + 1): \(step.title)")
            try DesktopAccessibilityDriver.press(step.press, in: mounted.hosting)
            try await wait("“\(step.title)” as the page in front") { mounted.window.title == step.title }
            try await wait("the content of “\(step.title)”") { has(step.ready, mounted) }
        }
        await capture(mounted, "library-navigation-depth-6")
        let reads = try await mounted.fixture.status().documentReads
        XCTAssertEqual(reads, 3, "Each document page reads its own document once")

        for expected in ["Sarah Mendez", "Planning call with Sarah", "Jamie Lopez"] {
            watchdog.enter("going back to \(expected)")
            try goBack(in: mounted.window)
            try await wait("going back to “\(expected)”") { mounted.window.title == expected }
        }
        watchdog.enter("opening a document again from a page reached by going back")
        try DesktopAccessibilityDriver.press("person-document-doc-planning", in: mounted.hosting)
        try await wait("“Planning call with Sarah” again") { mounted.window.title == "Planning call with Sarah" }
    }

    /// A person on a document opens from its pill, and the person's page can open the next document.
    func testDocumentPersonPillOpensThePerson() async throws {
        let watchdog = MainThreadWatchdog()
        defer { watchdog.stop() }
        let mounted = try await mount(.people)
        defer { mounted.window.close()
            mounted.fixture.stop()
        }
        watchdog.enter("opening a person and their document")
        try await wait("the People list") { has("person-person-sarah", mounted) }
        try DesktopAccessibilityDriver.press("person-person-sarah", in: mounted.hosting)
        try await wait("Sarah’s documents") { has("person-document-doc-retro", mounted) }
        try DesktopAccessibilityDriver.press("person-document-doc-retro", in: mounted.hosting)
        try await wait("the people on the document") { has("document-person-person-maya", mounted) }
        watchdog.enter("opening the person pill")
        try DesktopAccessibilityDriver.press("document-person-person-maya", in: mounted.hosting)
        try await wait("Maya’s page") { mounted.window.title == "Maya Reeves" }
        try await wait("Maya’s documents") { has("person-document-doc-review", mounted) }
        await capture(mounted, "library-navigation-person-pill")
    }

    /// A place's own page (as Sources opens a source's page) opens by value; a document it opens
    /// stacks above it, and a page it pushes by a flag stacks above it too. Back unwinds each in turn.
    func testPagesAboveAPlacePageGoBackOneAtATime() async throws {
        try await openAbovePlacePage(backByKey: true)
    }

    /// The same, closing the document through the navigator rather than the Back keys.
    func testClosingADocumentReturnsToThePlacePage() async throws {
        try await openAbovePlacePage(backByKey: false)
    }

    private func openAbovePlacePage(backByKey: Bool) async throws {
        let watchdog = MainThreadWatchdog()
        defer { watchdog.stop() }
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let store = DesktopStore(startRuntime: false)
        store.api = try DesktopAPI(connection: JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ])))
        let navigator = DesktopLibraryNavigator()
        let hosting = NSHostingView(rootView: DesktopLibraryStack(navigator: navigator) { PlaceOpeningItsPage() }
            .environment(store).omnesisTheme())
        hosting.frame = NSRect(x: 0, y: 0, width: 900, height: 640)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        watched = window
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        let mounted = Mounted(fixture: fixture, store: store, window: window, hosting: hosting)
        try await DesktopAccessibilityDriver.materializeOwnedApplication()

        watchdog.enter("opening the place's page")
        try await wait("the place") { has("open-source", mounted) }
        try DesktopAccessibilityDriver.press("open-source", in: hosting)
        try await wait("the place's page") { window.title == "A source" && has("open-review", mounted) }

        watchdog.enter("opening a document from the place's page")
        try DesktopAccessibilityDriver.press("open-review", in: hosting)
        try await wait("the document in front") { window.title == "Draft review with Jamie" }
        try await wait("the document's people") { has("document-person-person-jamie", mounted) }
        watchdog.enter("going back to the place's page")
        let review = DesktopLibraryRoute.document(DesktopDocumentSelection(id: "doc-review", title: "Draft review with Jamie", originalURL: nil))
        if backByKey { try goBack(in: window) } else { navigator.close(review) }
        try await wait("the place's page again (path \(navigator.path.count))") { window.title == "A source" }
        guard backByKey else { return }

        watchdog.enter("pushing a page from the place's page")
        try DesktopAccessibilityDriver.press("open-move", in: hosting)
        try await wait("the pushed page") { window.title == "Move" }
        XCTAssertFalse(navigator.isInFront(navigator.path[0]), "The place's page is covered by the page it pushed")
        try goBack(in: window)
        try await wait("the place's page from the pushed page") { window.title == "A source" }
        try goBack(in: window)
        try await wait("the place (path \(navigator.path.count))") { window.title == "A place" }
    }

    /// The stack alone, in the split view's detail column as the library window has it, pushes a
    /// person and then that person's document by value.
    func testStackInTheSplitViewPushesPageAfterPage() async throws {
        try await pushTwoPagesByValue(inSplitView: true)
    }

    /// The same two pages pushed by a stack on its own.
    func testStackOnItsOwnPushesPageAfterPage() async throws {
        try await pushTwoPagesByValue(inSplitView: false)
    }

    private func pushTwoPagesByValue(inSplitView: Bool) async throws {
        let watchdog = MainThreadWatchdog()
        defer { watchdog.stop() }
        let fixture = try await ScriptedAgentFixture.start()
        defer { fixture.stop() }
        let store = DesktopStore(startRuntime: false)
        store.api = try DesktopAPI(connection: JSONDecoder().decode(DesktopConnection.self, from: JSONSerialization.data(withJSONObject: [
            "url": fixture.url.absoluteString, "token": "gui-fixture-token",
        ])))
        let navigator = DesktopLibraryNavigator()
        let stack = DesktopLibraryStack(navigator: navigator) { Text("Library").navigationTitle("Library") }
        let root: AnyView = inSplitView
            ? AnyView(NavigationSplitView { Text("Places") } detail: { stack })
            : AnyView(stack)
        let hosting = NSHostingView(rootView: root.environment(store).omnesisTheme())
        hosting.frame = NSRect(x: 0, y: 0, width: 1080, height: 740)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        watched = window
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        let mounted = Mounted(fixture: fixture, store: store, window: window, hosting: hosting)
        try await DesktopAccessibilityDriver.materializeOwnedApplication()

        watchdog.enter("pushing a person")
        navigator.open(.person(DesktopPersonSelection(id: "person-maya", name: "Maya Reeves")))
        try await wait("the person in front") { window.title == "Maya Reeves" }
        try await wait("the person's documents") { has("person-document-doc-review", mounted) }
        watchdog.enter("pushing the person's document")
        navigator.open(.document(DesktopDocumentSelection(id: "doc-review", title: "Draft review with Jamie", originalURL: nil)))
        try await wait("the document in front (path \(navigator.path.count))") { window.title == "Draft review with Jamie" }
        try await wait("the document's people") { has("document-person-person-jamie", mounted) }
        watchdog.enter("opening the next person from the document")
        try DesktopAccessibilityDriver.press("document-person-person-jamie", in: hosting)
        try await wait("Jamie in front (path \(navigator.path.count))") { window.title == "Jamie Lopez" }
        XCTAssertEqual(navigator.path.count, 3, "The document's pill opens through the stack's own navigator")
    }

    // MARK: - Sidebar

    /// Choosing Search in the sidebar from any place, with or without pages pushed over it, shows
    /// the sidebar and the Search page, and closes the pushed pages.
    func testSidebarSearchFromEveryPlaceKeepsTheWholeWindow() async throws {
        let watchdog = MainThreadWatchdog()
        defer { watchdog.stop() }
        let mounted = try await mount(.people)
        defer { mounted.window.close()
            mounted.fixture.stop()
        }

        func chooseSearch(from place: String) async throws {
            watchdog.enter("choosing Search from \(place)")
            mounted.store.destination = .search
            try await wait("the Search page from \(place)") { mounted.window.title == "Search" }
            try await wait("the search field from \(place)") { has("library-search-input", mounted) }
            XCTAssertTrue(has("library-brand-title", mounted), "The sidebar stays after choosing Search from \(place)")
            XCTAssertTrue(has("sidebar-place-sources", mounted), "The sidebar stays after choosing Search from \(place)")
            XCTAssertFalse(has("person-document-doc-review", mounted), "Pages pushed over \(place) close")
            XCTAssertNotNil(mounted.window.contentView?.window, "The window keeps its content")
            await capture(mounted, "library-search-from-\(place.replacingOccurrences(of: " ", with: "-"))")
        }

        // From a person's document, two pages deep.
        try await wait("the People list") { has("person-person-maya", mounted) }
        try DesktopAccessibilityDriver.press("person-person-maya", in: mounted.hosting)
        try await wait("Maya’s documents") { has("person-document-doc-review", mounted) }
        try DesktopAccessibilityDriver.press("person-document-doc-review", in: mounted.hosting)
        try await wait("the document") { mounted.window.title == "Draft review with Jamie" }
        try await chooseSearch(from: "a document")

        // From a page that Sources pushes itself.
        mounted.store.destination = .sources
        // A store without the background runtime loads the library's sources only when asked.
        await mounted.store.refresh()
        try await wait("Sources") { has("add-source-empty", mounted) }
        try DesktopAccessibilityDriver.press("add-source-empty", in: mounted.hosting)
        try await wait("Add a source") { has("add-source-search", mounted) || has("add-source-loading", mounted) }
        try await chooseSearch(from: "add a source")

        // From each place at its root.
        for place in [DesktopStore.Destination.ask, .people, .notes, .devices, .assistants, .audit, .settings, .sources] {
            mounted.store.destination = place
            try await wait("\(place.rawValue) in front") { mounted.window.title != "Search" }
            try await chooseSearch(from: place.rawValue)
        }
    }
}

/// A place that opens its own page by value, as Sources opens a source's page.
private struct PlaceOpeningItsPage: View {
    @Environment(\.desktopLibraryNavigator) private var navigator

    var body: some View {
        Button("Open the source") {
            navigator?.open(.place(DesktopPlacePage(id: "a-source") { AnyView(PlacePage()) }))
        }.accessibilityIdentifier("open-source").navigationTitle("A place")
    }
}

/// The place's page: it opens a document by value and a page of its own by a flag.
private struct PlacePage: View {
    @Environment(\.desktopLibraryNavigator) private var navigator
    @State private var moving = false

    var body: some View {
        DesktopPage(title: "A source") {
            Button("Open the review") {
                navigator?.open(.document(DesktopDocumentSelection(id: "doc-review", title: "Draft review with Jamie", originalURL: nil)))
            }.accessibilityIdentifier("open-review")
            Button("Move") { moving = true }.accessibilityIdentifier("open-move")
        }
        .desktopPage(isPresented: $moving) { DesktopPage(title: "Move") { Text("Where to") } }
    }
}

/// Open the editor first, then push from inside a live split-view destination.
/// Rendering either page on its own misses layout loops when the second page is presented.
private struct DesktopNestedPageFixture<Editor: View>: View {
    @State private var opened = false
    let editor: Editor

    var body: some View {
        DesktopLibrarySplit(place: "fixture") {
            Text("Library")
        } detail: {
            Button("Open editor") { opened = true }
                .accessibilityIdentifier("open-editor")
                .desktopPage(isPresented: $opened) { editor }
        }
    }
}

@MainActor
extension XCTestCase {
    func checkDesktopNestedPage(
        _ editor: some View,
        store: DesktopStore,
        action: String,
        destination: String,
        childPages: [(control: String, content: String)] = []
    ) async throws {
        let watchdog = MainThreadWatchdog()
        defer { watchdog.stop() }
        let hosting = NSHostingView(rootView: DesktopNestedPageFixture(editor: editor).environment(store).omnesisTheme())
        hosting.frame = NSRect(x: 0, y: 0, width: 1180, height: 900)
        let window = NSWindow(contentRect: hosting.frame, styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = hosting
        NSApp.activate()
        window.makeKeyAndOrderFront(nil)
        defer { window.close() }
        try await DesktopAccessibilityDriver.materializeOwnedApplication()

        @MainActor func wait(for description: String, _ ready: () throws -> Bool) async throws {
            watchdog.enter(description)
            let deadline = ContinuousClock.now + .seconds(8)
            while ContinuousClock.now < deadline {
                if (try? ready()) == true { return }
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTFail("Timed out waiting for \(description)")
            throw URLError(.timedOut)
        }

        @MainActor func enabled(_ id: String) throws -> Bool {
            try DesktopAccessibilityDriver.elements(in: hosting).contains {
                $0.accessibilityIdentifier() == id && $0.isAccessibilityEnabled()
            }
        }
        try await wait(for: "editor launcher") { try enabled("open-editor") }
        try DesktopAccessibilityDriver.press("open-editor", in: hosting)
        try await wait(for: action) { try enabled(action) }
        watchdog.enter("opening \(action)")
        try DesktopAccessibilityDriver.press(action, in: hosting)
        try await wait(for: destination) { try DesktopAccessibilityDriver.contains(destination, in: hosting) }
        for child in childPages {
            try await wait(for: child.control) { try enabled(child.control) }
            try DesktopAccessibilityDriver.press(child.control, in: hosting)
            try await wait(for: child.content) { try DesktopAccessibilityDriver.contains(child.content, in: hosting) }
            try goBack(in: window)
            try await wait(for: "Back to \(destination)") {
                try enabled(child.control) && !DesktopAccessibilityDriver.contains(child.content, in: hosting)
            }
        }
        try goBack(in: window)
        try await wait(for: "Back to \(action)") { try enabled(action) && !DesktopAccessibilityDriver.contains(destination, in: hosting) }
    }

    fileprivate func goBack(in window: NSWindow) throws {
        let event = try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: .command, timestamp: ProcessInfo.processInfo.systemUptime,
            windowNumber: window.windowNumber, context: nil, characters: "[", charactersIgnoringModifiers: "[",
            isARepeat: false, keyCode: 33
        ))
        XCTAssertTrue(window.performKeyEquivalent(with: event) || NSApp.mainMenu?.performKeyEquivalent(with: event) == true)
    }
}

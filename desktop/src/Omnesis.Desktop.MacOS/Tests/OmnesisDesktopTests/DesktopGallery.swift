// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
@testable import OmnesisDesktop
import ScreenCaptureKit
import SwiftUI
import XCTest

/// Photographs the whole window of the app in a given state: the real root view, so the sidebar, the toolbar, the
/// setup page with its logo and title, and every strip above a page are the app's own. Each picture is taken in light
/// and dark, at the size a new window opens with, and saved as
/// `/tmp/omnesis-macos-snapshots/<name>-NSAppearanceName{Aqua,DarkAqua}.png`.
///
///     try await DesktopGallery.photograph("gallery-library-search-start") {
///         let library = try await DesktopGalleryLibrary()
///         library.store.destination = .search
///         return library.scene
///     } prepare: { page in
///         try await page.shows(id: "library-search-input")
///     }
@MainActor
enum DesktopGallery {
    /// The window with its title bar: the content of a new one is 1080 by 740.
    static let size = CGSize(width: 1080, height: 772)

    /// What one photograph starts from. A new one is made for each appearance, so what a test types or presses in the
    /// first cannot show in the second.
    struct Scene {
        let store: DesktopStore
        /// Runs once the window is closed.
        var end: @MainActor () async -> Void = {}
    }

    /// Opens the window on a state, lets `prepare` bring it to what the picture shows, and photographs it.
    ///
    /// `helpDelay` is how long a wait stays quiet before it explains itself: `.zero` photographs the explanation.
    /// `size` is for a page that looks different in a window made smaller, and `activityHeld` stops what an answer's
    /// tools find on its first line, which otherwise rolls past.
    static func photograph(
        _ name: String,
        size: CGSize = DesktopGallery.size,
        helpDelay: Duration = .seconds(30),
        activityHeld: Bool = false,
        open: @MainActor () async throws -> Scene,
        prepare: @MainActor (DesktopGalleryPage) async throws -> Void
    ) async throws {
        try await DesktopAccessibilityDriver.materializeOwnedApplication()
        let scrollers = OverlayScrollers()
        defer { scrollers.end() }
        for appearance in [NSAppearance.Name.aqua, .darkAqua] {
            let scene = try await open()
            let suite = "dev.omnesis.gallery." + UUID().uuidString
            let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
            let page = DesktopGalleryPage(
                name: name, store: scene.store, size: size, appearance: appearance, helpDelay: helpDelay,
                activityHeld: activityHeld, defaults: defaults
            )
            do {
                try await page.settle()
                try await prepare(page)
            } catch { XCTFail(page.explain(error)) }
            // The picture of a state that did not come is the best explanation of why.
            do { try await page.photograph() } catch { XCTFail(page.explain(error)) }
            page.close()
            await scene.end()
            defaults.removePersistentDomain(forName: suite)
        }
    }

    /// The same for a state the store alone describes, once the window says `text`.
    static func photograph(
        _ name: String, says text: String, helpDelay: Duration = .seconds(30), store: @MainActor () throws -> DesktopStore
    ) async throws {
        try await photograph(name, helpDelay: helpDelay) { try Scene(store: store()) } prepare: { try await $0.shows(text) }
    }
}

/// Scroll bars over the page, shown only while scrolling, as on a Mac with a trackpad. A Mac without one, such as a
/// build machine, keeps them beside the page, which moves the page's right edge.
@MainActor
private struct OverlayScrollers {
    private let method = class_getClassMethod(NSScroller.self, #selector(getter: NSScroller.preferredScrollerStyle))
    private let original: IMP?

    init() {
        let overlay: @convention(block) (AnyObject) -> Int = { _ in NSScroller.Style.overlay.rawValue }
        original = method.map { method_setImplementation($0, imp_implementationWithBlock(overlay)) }
        NotificationCenter.default.post(name: NSScroller.preferredScrollerStyleDidChangeNotification, object: nil)
    }

    func end() {
        if let method, let original { method_setImplementation(method, original) }
        NotificationCenter.default.post(name: NSScroller.preferredScrollerStyleDidChangeNotification, object: nil)
    }
}

/// The window being photographed, and what a person can do in it.
@MainActor
final class DesktopGalleryPage {
    let store: DesktopStore
    let window: NSWindow
    private let name: String
    private let frame: NSRect
    private let appearance: NSAppearance.Name

    fileprivate init(
        name: String, store: DesktopStore, size: CGSize, appearance: NSAppearance.Name, helpDelay: Duration, activityHeld: Bool,
        defaults: UserDefaults
    ) {
        self.name = name
        self.store = store
        self.appearance = appearance
        let root = GalleryRoot(store: store)
            .frame(minWidth: 860, maxWidth: .infinity, minHeight: 600, maxHeight: .infinity)
            .omnesisTheme()
            .defaultAppStorage(defaults)
            .environment(\.desktopHelpDelay, helpDelay)
            .environment(\.askActivityFrozen, activityHeld)
            // A hosted runner has Reduce Transparency on, and most Macs do not.
            .environment(\.desktopReduceTransparency, false)
            .environment(\.desktopAppearanceOverride, appearance == .aqua ? .light : .dark)
        let hosting = NSHostingView(rootView: root)
        hosting.sizingOptions = []
        hosting.autoresizingMask = [.width, .height]
        hosting.frame = NSRect(origin: .zero, size: size)
        window = GalleryWindow(
            contentRect: hosting.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
            backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.title = "Omnesis"
        window.appearance = NSAppearance(named: appearance)
        window.contentView = hosting
        // Below the top of the screen, where a resting pointer would light the window's buttons.
        frame = NSRect(origin: NSPoint(x: 0, y: -80), size: size)
        window.setFrame(frame, display: true)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate()
    }

    // MARK: What the window shows

    /// Waits until the window, or a question or popover over it, says a text.
    func shows(_ text: String) async throws {
        try await wait("“\(text)”") {
            $0.contains { ($0.accessibilityLabel() ?? "").contains(text) || ($0.accessibilityTextValue() ?? "").contains(text) }
        }
    }

    /// Waits until one control says a text, where another part of the window says it too.
    func shows(_ text: String, in id: String) async throws {
        try await wait("“\(text)” in \(id)") {
            $0.contains { $0.accessibilityIdentifier() == id && ($0.accessibilityTextValue() ?? "").contains(text) }
        }
    }

    func shows(id: String) async throws {
        try await wait(id) { $0.contains { $0.accessibilityIdentifier() == id } }
    }

    func hides(_ text: String) async throws {
        try await wait("no “\(text)”") {
            !$0.contains { ($0.accessibilityLabel() ?? "").contains(text) || ($0.accessibilityTextValue() ?? "").contains(text) }
        }
    }

    /// Waits for anything else the picture needs, such as a request the page sends.
    func waits(for what: String, _ ready: @MainActor () throws -> Bool) async throws {
        try await wait(what) { _ in try ready() }
    }

    func enabled(_ id: String) throws -> Bool {
        try elements().contains { $0.accessibilityIdentifier() == id && $0.isAccessibilityEnabled() }
    }

    // MARK: What a person does

    func press(_ id: String) async throws {
        try await wait(id + " to press") { $0.contains { $0.accessibilityIdentifier() == id && $0.isAccessibilityEnabled() } }
        let control = try XCTUnwrap(elements().first { $0.accessibilityIdentifier() == id && $0.isAccessibilityEnabled() })
        XCTAssertTrue(control.accessibilityPerformPress(), "\(id) could not be pressed")
        try await settle()
    }

    /// Presses a control by its words, such as a segment or an answer of a question.
    func press(titled title: String) async throws {
        let matches: (DesktopAccessibilityDriver.Element) -> Bool = {
            [.button, .radioButton, .checkBox, .disclosureTriangle].contains($0.accessibilityRole()) && $0.isAccessibilityEnabled()
                && $0.hasAccessibleName(title)
        }
        try await wait("“\(title)” to press") { $0.contains(where: matches) }
        let control = try XCTUnwrap(elements().first(where: matches))
        XCTAssertTrue(control.accessibilityPerformPress(), "“\(title)” could not be pressed")
        try await settle()
    }

    /// Opens a button's menu and chooses an entry of it or of a menu inside it. An open menu holds the main thread, so the entry is chosen
    /// from within the menu's own loop, and a menu without it closes again. A button without an identifier is found by
    /// its label.
    /// A menu can open before the page has read everything it offers, so it is opened again until it has the item.
    func choose(_ title: String, from id: String) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while let missing = try await open(id, choosing: title) {
            guard ContinuousClock.now < deadline else {
                throw DesktopAccessibilityDriver.Failure("\(id) did not offer “\(title)”: \(missing)")
            }
        }
    }

    /// Opens a menu and chooses an item, or returns what the menu held instead.
    private func open(_ id: String, choosing title: String) async throws -> String? {
        let opens: (DesktopAccessibilityDriver.Element) -> Bool = {
            $0.accessibilityIdentifier() == id || $0.accessibilityLabel() == id
        }
        try await wait(id) { $0.contains(where: opens) }
        let button = try XCTUnwrap(elements().first(where: opens))
        let chosen = Locked<Bool?>(nil)
        let offered = Locked<[String]>([])
        let opening = NotificationCenter.default.addObserver(
            forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil
        ) { notification in
            guard let menu = notification.object as? NSMenu else { return }
            RunLoop.main.perform(inModes: [.eventTracking, .common]) {
                MainActor.assumeIsolated {
                    let menus = [menu] + menu.items.compactMap(\.submenu)
                    menus.forEach { $0.update() }
                    let holder = menus.first { $0.items.contains { $0.title == title } }
                    offered.withLock { $0 = menus.flatMap(\.items).map(\.title) }
                    chosen.withLock { $0 = holder != nil }
                    menu.cancelTrackingWithoutAnimation()
                    if let holder { holder.performActionForItem(at: holder.indexOfItem(withTitle: title)) }
                }
            }
        }
        defer { NotificationCenter.default.removeObserver(opening) }
        _ = button.accessibilityPerformPress()
        try await settle()
        if chosen.withLock({ $0 }) == true { return nil }
        return chosen.withLock { $0 } == nil ? "no menu opened" : offered.withLock { $0.joined(separator: ", ") }
    }

    func type(_ text: String, into id: String) async throws {
        try await shows(id: id)
        for root in roots where (try? DesktopAccessibilityDriver.element(id, in: root)) != nil {
            try DesktopAccessibilityDriver.type(text, into: id, in: root)
            return try await settle()
        }
    }

    /// Scrolls the page until the element is in the middle of the window, or as near to it as the page goes.
    func reveal(_ id: String) async throws {
        try await shows(id: id)
        try await reveal(XCTUnwrap(elements().first { $0.accessibilityIdentifier() == id }))
    }

    func reveal(text: String) async throws {
        try await shows(text)
        try await reveal(XCTUnwrap(elements().first {
            ($0.accessibilityLabel() ?? "").contains(text) || ($0.accessibilityTextValue() ?? "").contains(text)
        }))
    }

    private func reveal(_ element: DesktopAccessibilityDriver.Element) async throws {
        func scrollViews(_ view: NSView) -> [NSScrollView] {
            ((view as? NSScrollView).map { [$0] } ?? []) + view.subviews.flatMap(scrollViews)
        }
        let target = window.convertFromScreen(element.accessibilityFrame())
        // The page scrolls beside the sidebar: the one over whose width the element stands, and the widest of those.
        let scroll = try scrollViews(XCTUnwrap(window.contentView))
            .filter { ($0.documentView?.frame.height ?? 0) > $0.contentView.bounds.height }
            .filter { $0.convert($0.bounds, to: nil).minX <= target.midX && $0.convert($0.bounds, to: nil).maxX >= target.midX }
            .max { $0.bounds.width < $1.bounds.width }
        guard let scroll, let document = scroll.documentView else { return }
        let place = document.convert(target, from: nil)
        let height = scroll.contentView.bounds.height
        let y = min(max(place.midY - height / 2, 0), document.frame.height - height)
        scroll.contentView.scroll(to: NSPoint(x: scroll.contentView.bounds.minX, y: y))
        scroll.reflectScrolledClipView(scroll.contentView)
        try await settle()
    }

    /// Lets a change reach the screen.
    func settle() async throws {
        for _ in 0 ..< 2 {
            try await Task.sleep(for: .milliseconds(150))
            window.contentView?.layoutSubtreeIfNeeded()
            window.displayIfNeeded()
        }
    }

    // MARK: Reading

    /// The page, and whatever is open over it.
    private var roots: [NSView] {
        var windows = [window]
        var index = 0
        while index < windows.count {
            windows += (windows[index].sheets + (windows[index].childWindows ?? [])).filter { !windows.contains($0) }
            index += 1
        }
        return windows.reversed().compactMap(\.contentView)
    }

    private func elements() throws -> [DesktopAccessibilityDriver.Element] {
        try roots.flatMap { try DesktopAccessibilityDriver.elements(in: $0) }
    }

    private func wait(_ what: String, _ ready: ([DesktopAccessibilityDriver.Element]) throws -> Bool) async throws {
        let deadline = ContinuousClock.now + .seconds(10)
        while try !ready(elements()) {
            guard ContinuousClock.now < deadline else {
                throw DesktopAccessibilityDriver.Failure("The window did not show \(what)")
            }
            try await Task.sleep(for: .milliseconds(100))
        }
    }

    fileprivate func explain(_ error: Error) -> String {
        let reason = (error as? DesktopAccessibilityDriver.Failure)?.message ?? String(describing: error)
        return "\(name) (\(appearance.rawValue)): \(reason)"
    }

    // MARK: The picture

    /// Takes the page off its window, which ends the requests it repeats.
    fileprivate func close() {
        for sheet in window.sheets {
            window.endSheet(sheet)
        }
        window.contentView = nil
        window.close()
    }

    fileprivate func photograph() async throws {
        // A page that brings its own title bar can leave a hosted window at the smallest size it allows.
        if window.frame.size != frame.size { window.setFrame(frame, display: true) }
        // Pictures are decoded, and transitions end, after the page has what it needs.
        try await Task.sleep(for: .milliseconds(400))
        try await settle()
        let output = URL(fileURLWithPath: "/tmp/omnesis-macos-snapshots", isDirectory: true)
        try FileManager.default.createDirectory(at: output, withIntermediateDirectories: true)
        let bitmap: NSBitmapImageRep
        do {
            bitmap = try await capture()
        } catch where DesktopSnapshotRenderer.isCaptureUnavailable(error) {
            // A locked screen gives no pixels. The content alone still shows the page, without the title bar.
            bitmap = try raster()
            try Data("The screen gave no pixels; the picture has no title bar.".utf8)
                .write(to: output.appendingPathComponent("\(name)-capture-unavailable-\(appearance.rawValue).txt"))
        }
        XCTAssertEqual(window.contentView?.bounds.width, frame.size.width, "\(name) changed the width of the window")
        let png = try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
        try png.write(to: output.appendingPathComponent("\(name)-\(appearance.rawValue).png"))
    }

    /// The window, and on it the questions and popovers over it. Each is captured by itself: a capture of them together
    /// stops at the edge of the display.
    private func capture() async throws -> NSBitmapImageRep {
        guard #available(macOS 14.4, *) else { return try raster() }
        // This lists only this process's windows, which needs no permission to record the screen.
        let owned = try await SCShareableContent.currentProcess.windows
        let number = CGWindowID(window.windowNumber)
        let base = try XCTUnwrap(owned.first { $0.windowID == number }, "The window is not on screen")
        let list = CGWindowListCopyWindowInfo([.optionOnScreenAboveWindow], number) as? [[CFString: Any]] ?? []
        // Front to back, with the menu bar and its items left out.
        let over = list.reversed().compactMap { info -> SCWindow? in
            guard let layer = info[kCGWindowLayer] as? Int, layer < NSWindow.Level.mainMenu.rawValue,
                  let id = info[kCGWindowNumber] as? CGWindowID else { return nil }
            return owned.first { $0.windowID == id && $0.frame.intersects(base.frame) }
        }
        let picture = try await capture(base)
        guard !over.isEmpty else { return NSBitmapImageRep(cgImage: picture) }
        let scale = CGFloat(picture.width) / base.frame.width
        let canvas = try XCTUnwrap(CGContext(
            data: nil, width: picture.width, height: picture.height, bitsPerComponent: 8, bytesPerRow: 0,
            space: XCTUnwrap(CGColorSpace(name: CGColorSpace.sRGB)), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        canvas.scaleBy(x: scale, y: scale)
        canvas.draw(picture, in: CGRect(origin: .zero, size: base.frame.size))
        for window in over {
            // Windows are placed from the top of the screen, and the canvas is drawn from its bottom.
            try await canvas.draw(capture(window), in: CGRect(
                x: window.frame.minX - base.frame.minX, y: base.frame.maxY - window.frame.maxY,
                width: window.frame.width, height: window.frame.height
            ))
        }
        return try NSBitmapImageRep(cgImage: XCTUnwrap(canvas.makeImage()))
    }

    @available(macOS 14.4, *)
    private func capture(_ window: SCWindow) async throws -> CGImage {
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let configuration = SCStreamConfiguration()
        configuration.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
        configuration.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
        configuration.colorSpaceName = CGColorSpace.sRGB
        configuration.showsCursor = false
        configuration.ignoreShadowsSingleWindow = true
        configuration.includeChildWindows = false
        return try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
    }

    private func raster() throws -> NSBitmapImageRep {
        let view = try XCTUnwrap(window.contentView)
        let bitmap = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: bitmap)
        DesktopSnapshotRenderer.drawListRows(of: view, into: bitmap)
        return bitmap
    }
}

/// The root of the app's window, which starts afresh with every connection to a library as it does in the app.
private struct GalleryRoot: View {
    let store: DesktopStore
    var body: some View {
        DesktopRootView().environment(store).id(store.apiContextEpoch)
    }
}

/// Keeps its size on a display smaller than the window, as a hosted runner's is.
private final class GalleryWindow: NSWindow {
    override func constrainFrameRect(_ frameRect: NSRect, to _: NSScreen?) -> NSRect {
        frameRect
    }
}

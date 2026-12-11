// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

struct DesktopChatScrollGeometry: Equatable, Sendable {
    var contentEnd: CGFloat?
    var viewportHeight: CGFloat?
    var contentHeight: CGFloat?

    /// Same viewport and content size, so any difference is the scroll position alone.
    func sameSize(as other: Self) -> Bool {
        viewportHeight == other.viewportHeight && contentHeight == other.contentHeight
    }

    /// How far above the end the transcript can rest and still count as showing the latest message.
    static let latestTolerance: CGFloat = 44

    var nearLatest: Bool? {
        guard let contentEnd, let viewportHeight else { return nil }
        return contentEnd <= viewportHeight + Self.latestTolerance
    }

    func normalized(displayScale: CGFloat) -> Self? {
        guard let contentEnd, contentEnd.isFinite, let viewportHeight, viewportHeight.isFinite, viewportHeight > 0,
              displayScale.isFinite, displayScale > 0 else { return nil }
        let endPixels = contentEnd * displayScale, heightPixels = viewportHeight * displayScale
        guard endPixels.isFinite, heightPixels.isFinite else { return nil }
        let end = endPixels.rounded() / displayScale, height = heightPixels.rounded() / displayScale
        guard end.isFinite, height.isFinite, height > 0 else { return nil }
        let content = contentHeight.flatMap { $0.isFinite ? ($0 * displayScale).rounded() / displayScale : nil }
        return Self(contentEnd: end, viewportHeight: height, contentHeight: content)
    }
}

/// Tells the transcript when the reader starts and stops scrolling it by hand: a trackpad or Magic Mouse gesture, or
/// dragging the scroller. Placed inside the scroll view's content so it finds that scroll view and no other.
///
/// It also keeps the end of the transcript in view while it grows. The transcript's document can reach its new height after SwiftUI has
/// measured the content and scrolled to the
/// end, and SwiftUI then reports nothing further, which leaves the newest text below the window. So while the reader
/// follows the latest message, every change in the document's height scrolls the scroll view itself to its end.
struct AskLiveScroll: NSViewRepresentable {
    let scroller: AskTranscriptScroller
    let followsEnd: () -> Bool
    let isPinning: () -> Bool
    let changed: (Bool) -> Void

    func makeNSView(context _: Context) -> AskLiveScrollView {
        let view = AskLiveScrollView()
        view.followsEnd = followsEnd
        view.isPinning = isPinning
        view.changed = changed
        scroller.view = view
        return view
    }

    func updateNSView(_ view: AskLiveScrollView, context _: Context) {
        view.followsEnd = followsEnd
        view.isPinning = isPinning
        view.changed = changed
        scroller.view = view
    }
}

/// Reaches the transcript's scroll view from the page, to move it to the end of its document.
@MainActor
final class AskTranscriptScroller {
    weak var view: AskLiveScrollView?

    var geometry: DesktopChatScrollGeometry? {
        view?.geometry
    }

    /// False when the transcript's scroll view is not there yet.
    func scrollToEnd() -> Bool {
        guard let view else { return false }
        view.scrollToDocumentEnd()
        return true
    }
}

final class AskLiveScrollView: NSView {
    var followsEnd: (() -> Bool)?
    var isPinning: (() -> Bool)?
    var changed: ((Bool) -> Void)?
    private var observers: [NSObjectProtocol] = []
    private var documentBounds: CGRect?

    var geometry: DesktopChatScrollGeometry? {
        guard let scroll = enclosingScrollView, let document = scroll.documentView else { return nil }
        let clip = scroll.contentView.bounds
        let gap = document.isFlipped ? document.bounds.maxY - clip.maxY : clip.minY - document.bounds.minY
        return DesktopChatScrollGeometry(
            contentEnd: gap + clip.height, viewportHeight: clip.height, contentHeight: document.bounds.height
        )
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        documentBounds = nil
        guard window != nil, let scroll = enclosingScrollView else { return }
        observers = [(NSScrollView.willStartLiveScrollNotification, true), (NSScrollView.didEndLiveScrollNotification, false)]
            .map { name, live in
                NotificationCenter.default.addObserver(forName: name, object: scroll, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.changed?(live) }
                }
            }
        guard let document = scroll.documentView else { return }
        document.postsFrameChangedNotifications = true
        documentBounds = document.bounds
        observers.append(NotificationCenter.default.addObserver(
            forName: NSView.frameDidChangeNotification, object: document, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.documentResized() }
        })
    }

    private func documentResized() {
        guard let scroll = enclosingScrollView, let document = scroll.documentView else { return }
        let bounds = document.bounds
        guard let previous = documentBounds, bounds != previous else {
            documentBounds = bounds
            return
        }
        documentBounds = bounds
        // Preserve an existing end position or finish an explicit move to the end through late row measurements.
        // A reader scrolling away cancels pinning and must not be pulled back by the resulting layout changes.
        let clip = scroll.contentView.bounds
        let gapBefore = document.isFlipped ? previous.maxY - clip.maxY : clip.minY - previous.minY
        guard isPinning?() == true || gapBefore <= DesktopChatScrollGeometry.latestTolerance else { return }
        scrollToDocumentEnd()
        // SwiftUI can still place the content within the same update that resized the document; look again once
        // it has finished.
        DispatchQueue.main.async { [weak self] in self?.scrollToDocumentEnd() }
    }

    /// Moves the scroll view to the end of its document while the reader follows the latest message.
    func scrollToDocumentEnd() {
        guard followsEnd?() == true, let scroll = enclosingScrollView, let document = scroll.documentView else { return }
        let clip = scroll.contentView
        let end = document.isFlipped ? max(document.bounds.minY, document.bounds.maxY - clip.bounds.height) : document.bounds.minY
        guard abs(clip.bounds.origin.y - end) > 0.5 else { return }
        clip.scroll(to: NSPoint(x: clip.bounds.origin.x, y: end))
        scroll.reflectScrolledClipView(clip)
    }

    override func hitTest(_: NSPoint) -> NSView? {
        nil
    }

    deinit {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
    }
}

struct DesktopChatScrollObservation: Sendable {
    enum Kind: String,
        Sendable { case geometry, footerEvaluation, streamEvaluation, conversationReset, apiReset, bindingWriteback, streamRequest,
                    jumpRequest
    }

    enum Target: String, Sendable {
        case none, bottom, row
        init(_ id: String?) {
            self = id == nil ? .none : id == "chat-bottom" ? .bottom : .row
        }
    }

    enum Decision: String, Sendable { case invalid, unchanged, assignmentRequested }
    let kind: Kind
    var raw: DesktopChatScrollGeometry?
    var prior: DesktopChatScrollGeometry?
    var candidate: DesktopChatScrollGeometry?
    var decision: Decision?
    var displayScale: CGFloat?
    var followsLatest: Bool?
    var target: Target?
    var requestedTarget: Target?
}

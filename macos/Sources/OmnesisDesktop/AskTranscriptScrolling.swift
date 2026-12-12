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

struct AskTranscriptSnapshot: Equatable, Sendable {
    var geometry: DesktopChatScrollGeometry?
    var following = true
    var liveScrolling = false
    var pinning = false

    var followsLatest: Bool {
        (following && !liveScrolling) || (geometry?.nearLatest ?? true)
    }
}

/// Owns native scroll policy synchronously; SwiftUI receives a read-only projection after layout completes.
@MainActor
final class AskTranscriptScroller {
    private(set) weak var view: AskLiveScrollView?
    private(set) var snapshot = AskTranscriptSnapshot()
    private var displayScale: CGFloat = 1
    private var snapshotChanged: ((AskTranscriptSnapshot) -> Void)?
    private let observation: (@Sendable (DesktopChatScrollObservation) -> Void)?
    private var publicationQueued = false
    private var publishedSnapshot: AskTranscriptSnapshot?
    private var prepend: Prepend?
    private var movingPrepend = false
    @MainActor private final class Prepend {
        let id = UUID()
        let anchor: AskTranscriptAnchor
        let rows: AskTranscriptRows
        var restoring = false
        var correctionQueued = false
        var corrected = false
        var renderingReady = false
        var expectedTextParts: [String: Int] = [:]
        weak var source: AskLiveScrollView?
        weak var window: NSWindow?
        weak var scroll: NSScrollView?
        weak var document: NSView?
        weak var clip: NSClipView?
        let isCurrent: @MainActor () -> Bool

        init(anchor: AskTranscriptAnchor, rows: AskTranscriptRows, source: AskLiveScrollView, isCurrent: @escaping @MainActor () -> Bool) {
            self.anchor = anchor
            self.rows = rows
            self.source = source
            window = source.window
            scroll = source.enclosingScrollView
            document = scroll?.documentView
            clip = scroll?.contentView
            self.isCurrent = isCurrent
        }

        func matches(_ controller: AskTranscriptScroller) -> Bool {
            guard let source, let window, let scroll, let document, let clip else { return false }
            return isCurrent() && controller.view === source && source.controller === controller
                && source.window === window && source.enclosingScrollView === scroll
                && scroll.documentView === document && scroll.contentView === clip
        }
    }

    /// Captured immediately before the model inserts the page, so movement during HTTP waiting is respected.
    func capturePrepend(rows: AskTranscriptRows, isCurrent: @escaping @MainActor () -> Bool) -> UUID? {
        guard isCurrent(), !snapshot.liveScrolling, !snapshot.followsLatest,
              let source = view, source.controller === self, source.window != nil,
              let anchor = rows.capture(in: source) else {
            print("HISTORY_TRACE capture-refused t=\(ProcessInfo.processInfo.systemUptime) current=\(isCurrent()) live=\(snapshot.liveScrolling) follows=\(snapshot.followsLatest)")
            return nil
        }
        let operation = Prepend(anchor: anchor, rows: rows, source: source, isCurrent: isCurrent)
        prepend = operation
        print("HISTORY_TRACE captured t=\(ProcessInfo.processInfo.systemUptime) origin=\(operation.clip?.bounds.minY ?? -1) height=\(operation.document?.bounds.height ?? -1) offset=\(anchor.viewportOffset)")
        snapshot.following = false
        snapshot.pinning = false
        return operation.id
    }

    func preparePrepend(_ id: UUID, expecting textParts: [String: Int]) {
        guard let operation = prepend, operation.id == id else { return }
        operation.expectedTextParts = textParts
        print("HISTORY_TRACE prepared rows=\(textParts.count) parts=\(textParts.values.reduce(0, +))")
    }

    func restorePrepend(_ id: UUID) {
        guard let operation = prepend, operation.id == id, operation.matches(self) else {
            cancelPrepend(id)
            return
        }
        operation.restoring = true
        print("HISTORY_TRACE restoring t=\(ProcessInfo.processInfo.systemUptime)")
        // Collect registrations after the eager prefix has entered its presentation pass.
        DispatchQueue.main.async { [weak self] in
            Task { @MainActor [weak self] in
                guard let self else { return }
                guard self.prepend === operation, operation.matches(self) else {
                    print("HISTORY_TRACE settle-not-entered same=\(self.prepend === operation) matches=\(operation.matches(self))")
                    return
                }
                let ready = await operation.rows.settle(operation.expectedTextParts)
                print("HISTORY_TRACE settled t=\(ProcessInfo.processInfo.systemUptime) ready=\(ready) same=\(self.prepend === operation) matches=\(operation.matches(self))")
                guard self.prepend === operation, operation.matches(self), ready else {
                    self.cancelPrepend(id)
                    return
                }
                operation.renderingReady = true
                self.queuePrependCorrection()
            }
        }
    }

    func cancelPrepend(_ id: UUID? = nil) {
        if let operation = prepend, id == nil || operation.id == id { print("HISTORY_TRACE cancel t=\(ProcessInfo.processInfo.systemUptime) ready=\(operation.renderingReady) corrected=\(operation.corrected) origin=\(operation.clip?.bounds.minY ?? -1)") }
        if id == nil || prepend?.id == id { prepend = nil }
    }

    private func queuePrependCorrection() {
        guard let operation = prepend, operation.restoring, operation.renderingReady, !operation.correctionQueued else { return }
        operation.correctionQueued = true
        DispatchQueue.main.async { [weak self] in
            operation.correctionQueued = false
            guard let self, self.prepend === operation, operation.restoring else { return }
            guard operation.matches(self),
                  let source = operation.source, let scroll = operation.scroll, let document = operation.document,
                  let clip = operation.clip else { self.prepend = nil
                print("HISTORY_TRACE correction-refused retired-binding")
                return
            }
            source.window?.contentView?.layoutSubtreeIfNeeded()
            document.layoutSubtreeIfNeeded()
            guard self.prepend === operation, operation.matches(self) else { return }
            guard let delta = operation.rows.originDelta(for: operation.anchor, in: source) else { self.prepend = nil
                print("HISTORY_TRACE correction-refused missing-delta")
                return
            }
            print("HISTORY_TRACE correcting t=\(ProcessInfo.processInfo.systemUptime) delta=\(delta) corrected=\(operation.corrected) origin=\(clip.bounds.minY) height=\(document.bounds.height)")
            if abs(delta) <= 0.5 || operation.corrected { self.prepend = nil
                return
            }
            let origin = clip.bounds.origin
            let y = min(max(document.bounds.minY, origin.y + delta), max(document.bounds.minY, document.bounds.maxY - clip.bounds.height))
            guard abs(y - origin.y) > 0.5 else { self.prepend = nil
                return
            }
            operation.corrected = true
            self.movingPrepend = true
            clip.scroll(to: NSPoint(x: origin.x, y: y))
            scroll.reflectScrolledClipView(clip)
            self.movingPrepend = false
            self.queuePrependCorrection()
        }
    }

    init(observation: (@Sendable (DesktopChatScrollObservation) -> Void)? = nil) {
        self.observation = observation
    }

    var followsEnd: Bool {
        snapshot.following && !snapshot.liveScrolling
    }

    func attach(_ source: AskLiveScrollView, displayScale: CGFloat, snapshotChanged: @escaping (AskTranscriptSnapshot) -> Void) {
        if let previous = view, previous !== source { attachmentEnded(previous) }
        if view !== source { publishedSnapshot = nil }
        view = source
        self.displayScale = displayScale
        self.snapshotChanged = snapshotChanged
    }

    @discardableResult
    func observe(_ raw: DesktopChatScrollGeometry, from source: AskLiveScrollView, restoringAttachment: Bool = false) -> Bool {
        guard view === source, source.controller === self else { return false }
        let scale = source.window?.backingScaleFactor ?? displayScale
        let prior = snapshot.geometry
        let candidate = raw.normalized(displayScale: scale)
        observation?(DesktopChatScrollObservation(
            kind: .geometry, raw: raw, prior: prior, candidate: candidate,
            decision: candidate == nil ? .invalid : candidate == prior ? .unchanged : .assignmentRequested,
            displayScale: scale, target: .some(.none)
        ))
        guard let candidate else { return false }
        if prepend != nil {
            if !movingPrepend, let prior, candidate.sameSize(as: prior), candidate.contentEnd != prior.contentEnd {
                print("HISTORY_TRACE observe-cancel t=\(ProcessInfo.processInfo.systemUptime) priorEnd=\(prior.contentEnd ?? -1) newEnd=\(candidate.contentEnd ?? -1) priorHeight=\(prior.viewportHeight ?? -1) newHeight=\(candidate.viewportHeight ?? -1)")
                cancelPrepend()
            } else {
                queuePrependCorrection()
            }
        }
        snapshot.geometry = candidate
        if !snapshot.liveScrolling {
            let atEnd = candidate.nearLatest ?? true
            if restoringAttachment {
                // Covering and restoring this Ask page must preserve the reader's earlier follow choice.
                if snapshot.following { snapshot.pinning = !atEnd
                    requestEnd()
                }
            } else if let prior, candidate.sameSize(as: prior),
                      let end = candidate.contentEnd, let previousEnd = prior.contentEnd, end > previousEnd, !atEnd {
                snapshot.following = false
                snapshot.pinning = false
            } else if snapshot.pinning {
                if atEnd { snapshot.pinning = false } else { requestEnd() }
            } else if let prior, candidate.sameSize(as: prior) {
                if candidate.contentEnd != prior.contentEnd { snapshot.following = atEnd }
            } else if snapshot.following {
                snapshot.pinning = !atEnd
                requestEnd()
            }
        }
        publishSnapshot()
        return true
    }

    func liveScrollChanged(_ live: Bool, from source: AskLiveScrollView) {
        guard view === source, source.controller === self else { return }
        if live { cancelPrepend() }
        snapshot.liveScrolling = live
        if live { snapshot.pinning = false }
        if !live {
            let scale = source.window?.backingScaleFactor ?? displayScale
            if let geometry = source.geometry?.normalized(displayScale: scale) { snapshot.geometry = geometry }
            snapshot.following = snapshot.geometry?.nearLatest ?? snapshot.following
        }
        publishSnapshot()
    }

    func followsLatest(_ kind: DesktopChatScrollObservation.Kind, using projection: AskTranscriptSnapshot? = nil) -> Bool {
        let selected = projection ?? snapshot
        observation?(DesktopChatScrollObservation(
            kind: kind, prior: selected.geometry, followsLatest: selected.followsLatest, target: .some(.none)
        ))
        return selected.followsLatest
    }

    func transcriptChanged() {
        guard !snapshot.liveScrolling, followsLatest(.streamEvaluation) else { return }
        snapshot.following = true
        observation?(DesktopChatScrollObservation(kind: .streamRequest, target: .some(.none), requestedTarget: .bottom))
        requestEnd()
        publishSnapshot()
    }

    func jumpToLatest() {
        cancelPrepend()
        observation?(DesktopChatScrollObservation(kind: .jumpRequest, target: .some(.none), requestedTarget: .bottom))
        snapshot.following = true
        snapshot.pinning = true
        requestEnd()
        publishSnapshot()
    }

    func beginReadingEarlier() {
        cancelPrepend()
        snapshot.following = false
        snapshot.pinning = false
        publishSnapshot()
    }

    func resetConversation() {
        cancelPrepend()
        let live = snapshot.liveScrolling
        snapshot = AskTranscriptSnapshot()
        snapshot.liveScrolling = live
        // An end move can be a no-op; retain a physical prior for the next reader input.
        if let source = view, source.controller === self, let window = source.window {
            snapshot.geometry = source.geometry?.normalized(displayScale: window.backingScaleFactor)
        }
        observation?(DesktopChatScrollObservation(kind: .conversationReset))
        requestEnd()
        publishSnapshot()
    }

    func resetGeometry() {
        cancelPrepend()
        snapshot.geometry = nil
        observation?(DesktopChatScrollObservation(kind: .apiReset))
        publishSnapshot()
    }

    func attachmentEnded(_ source: AskLiveScrollView) {
        guard view === source else { return }
        cancelPrepend()
        guard snapshot.liveScrolling else { return }
        snapshot.following = snapshot.geometry?.nearLatest ?? snapshot.following
        snapshot.liveScrolling = false
        snapshot.pinning = false
        publishSnapshot()
    }

    func detach(_ source: AskLiveScrollView) {
        guard view === source else { return }
        attachmentEnded(source)
        view = nil
        snapshotChanged = nil
        publishedSnapshot = nil
    }

    private func requestEnd() {
        guard followsEnd, let source = view, let window = source.window,
              let scroll = source.enclosingScrollView, let document = scroll.documentView else { return }
        let clip = scroll.contentView
        DispatchQueue.main.async { [weak self, weak source, weak window, weak scroll, weak document, weak clip] in
            guard let self, let source, let window, let scroll, let document, let clip,
                  self.view === source, source.controller === self, source.window === window,
                  source.enclosingScrollView === scroll, scroll.documentView === document,
                  scroll.contentView === clip, self.followsEnd else { return }
            source.scrollToDocumentEnd()
        }
    }

    private func publishSnapshot() {
        guard !publicationQueued else { return }
        publicationQueued = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.publicationQueued = false
            let projection = self.snapshot
            guard let receive = self.snapshotChanged, projection != self.publishedSnapshot else { return }
            self.publishedSnapshot = projection
            receive(projection)
        }
    }
}

/// Reports geometry only from this transcript's own native scroll view.
struct AskLiveScroll: NSViewRepresentable {
    let scroller: AskTranscriptScroller
    let displayScale: CGFloat
    let snapshotChanged: (AskTranscriptSnapshot) -> Void

    func makeNSView(context _: Context) -> AskLiveScrollView {
        let view = AskLiveScrollView()
        configure(view)
        return view
    }

    func updateNSView(_ view: AskLiveScrollView, context _: Context) {
        configure(view)
    }

    private func configure(_ view: AskLiveScrollView) {
        let replacingController = view.controller !== scroller
        if replacingController { view.controller?.detach(view) }
        view.controller = scroller
        scroller.attach(view, displayScale: displayScale, snapshotChanged: snapshotChanged)
        view.refreshObservation(forcePrime: replacingController)
    }

    static func dismantleNSView(_ view: AskLiveScrollView, coordinator _: ()) {
        view.controller?.detach(view)
        view.controller = nil
    }
}

final class AskLiveScrollView: NSView {
    weak var controller: AskTranscriptScroller?
    private var observers: [NSObjectProtocol] = []
    private weak var observedWindow: NSWindow?
    private weak var observedScroll: NSScrollView?
    private weak var observedDocument: NSView?
    private weak var observedClip: NSClipView?
    private var needsAttachmentPrime = true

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
        refreshObservation()
    }

    override func viewDidMoveToSuperview() {
        super.viewDidMoveToSuperview()
        refreshObservation()
    }

    func refreshObservation(forcePrime: Bool = false) {
        guard let window, let scroll = enclosingScrollView, let document = scroll.documentView else {
            endObservation()
            return
        }
        let clip = scroll.contentView
        if observedWindow === window, observedScroll === scroll, observedDocument === document, observedClip === clip {
            if forcePrime { needsAttachmentPrime = true
                publishGeometry()
            }
            return
        }
        endObservation()
        observedWindow = window
        observedScroll = scroll
        observedDocument = document
        observedClip = clip
        observers = [(NSScrollView.willStartLiveScrollNotification, true), (NSScrollView.didEndLiveScrollNotification, false)]
            .map { name, live in
                NotificationCenter.default.addObserver(forName: name, object: scroll, queue: .main) {
                    [weak self, weak window, weak scroll, weak document, weak clip] _ in
                    MainActor.assumeIsolated {
                        guard let self, self.matches(window: window, scroll: scroll, document: document, clip: clip) else { return }
                        self.controller?.liveScrollChanged(live, from: self)
                    }
                }
            }
        clip.postsBoundsChangedNotifications = true
        clip.postsFrameChangedNotifications = true
        for name in [NSView.boundsDidChangeNotification, NSView.frameDidChangeNotification] {
            observers.append(NotificationCenter.default.addObserver(
                forName: name, object: clip, queue: .main
            ) { [weak self, weak window, weak scroll, weak document, weak clip] _ in
                MainActor.assumeIsolated {
                    guard let self, self.matches(window: window, scroll: scroll, document: document, clip: clip) else { return }
                    self.publishGeometry()
                }
            })
        }
        document.postsFrameChangedNotifications = true
        observers.append(NotificationCenter.default.addObserver(
            forName: NSView.frameDidChangeNotification, object: document, queue: .main
        ) { [weak self, weak window, weak scroll, weak document, weak clip] _ in
            MainActor.assumeIsolated {
                guard let self, self.matches(window: window, scroll: scroll, document: document, clip: clip) else { return }
                self.publishGeometry()
            }
        })
        // Establish a prior physical position before any reader input or queued end move can occur.
        publishGeometry()
    }

    private func matches(window: NSWindow?, scroll: NSScrollView?, document: NSView?, clip: NSClipView?) -> Bool {
        guard let window, let scroll, let document, let clip else { return false }
        return self.window === window && enclosingScrollView === scroll && scroll.documentView === document && scroll.contentView === clip
    }

    private func endObservation() {
        observers.forEach { NotificationCenter.default.removeObserver($0) }
        observers = []
        observedWindow = nil
        observedScroll = nil
        observedDocument = nil
        observedClip = nil
        needsAttachmentPrime = true
        controller?.attachmentEnded(self)
    }

    func publishGeometry() {
        guard window != nil, let geometry else { return }
        if controller?.observe(geometry, from: self, restoringAttachment: needsAttachmentPrime) == true {
            needsAttachmentPrime = false
        }
    }

    func scrollToDocumentEnd() {
        guard let controller, controller.view === self, controller.followsEnd,
              let scroll = enclosingScrollView, let document = scroll.documentView else { return }
        let clip = scroll.contentView
        let end = document.isFlipped ? max(document.bounds.minY, document.bounds.maxY - clip.bounds.height) : document.bounds.minY
        guard abs(clip.bounds.origin.y - end) > 0.5 else { return }
        clip.scroll(to: NSPoint(x: clip.bounds.origin.x, y: end))
        scroll.reflectScrolledClipView(clip)
    }

    override func hitTest(_: NSPoint) -> NSView? {
        nil
    }

    deinit { observers.forEach { NotificationCenter.default.removeObserver($0) } }
}

struct DesktopChatScrollObservation: Sendable {
    enum Kind: String,
        Sendable { case geometry, footerEvaluation, streamEvaluation, conversationReset, apiReset, streamRequest,
                    jumpRequest
    }

    enum Target: String, Sendable { case none, bottom }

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

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

/// A single history insertion's visible turn and its signed distance from the viewport's top.
struct AskTranscriptAnchor {
    let id: String
    let viewportOffset: CGFloat
}

struct AskTranscriptTextRegistration {
    let rowID: String
    let rows: AskTranscriptRows
}

private struct AskTranscriptTextRegistrationKey: EnvironmentKey {
    static let defaultValue: AskTranscriptTextRegistration? = nil
}

extension EnvironmentValues {
    var askTranscriptTextRegistration: AskTranscriptTextRegistration? {
        get { self[AskTranscriptTextRegistrationKey.self] }
        set { self[AskTranscriptTextRegistrationKey.self] = newValue }
    }
}

/// Weak markers identify the loaded transcript turns without retaining their native views.
@MainActor
final class AskTranscriptRows {
    private final class Marker {
        weak var view: AskTranscriptRowMarkerView?
        init(_ view: AskTranscriptRowMarkerView) {
            self.view = view
        }
    }

    private final class Parser {
        weak var value: DesktopAnswerParse?
        let text: String
        init(_ value: DesktopAnswerParse, text: String) {
            self.value = value
            self.text = text
        }
    }

    private var markers: [String: Marker] = [:]
    private var parsers: [String: [ObjectIdentifier: Parser]] = [:]

    func register(_ parser: DesktopAnswerParse, text: String, for rowID: String) {
        parsers[rowID, default: [:]][ObjectIdentifier(parser)] = Parser(parser, text: text)
    }

    /// Every expected text part must have started its real parser before readiness can be established.
    func settle(_ expected: [String: Int]) async -> Bool {
        print("HISTORY_TRACE settle-start t=\(ProcessInfo.processInfo.systemUptime) rows=\(expected.count) parts=\(expected.values.reduce(0, +))")
        guard !expected.isEmpty else { return false }
        var pending: [(row: String, parser: DesktopAnswerParse, text: String)] = []
        for (row, count) in expected {
            guard markers[row]?.view != nil else {
                print("HISTORY_TRACE settle-refused missing-marker expected=\(expected.count) registeredMarkers=\(markers.count)")
                return false
            }
            let registered = parsers[row, default: [:]].values.compactMap { entry -> (DesktopAnswerParse, String)? in
                entry.value.map { ($0, entry.text) }
            }
            guard registered.count == count else {
                print("HISTORY_TRACE settle-refused parser-count expectedParts=\(count) actualParts=\(registered.count)")
                return false
            }
            pending.append(contentsOf: registered.map { (row, $0.0, $0.1) })
        }
        for entry in pending {
            await entry.parser.settled()
            guard entry.parser.parsed == entry.text,
                  parsers[entry.row]?[ObjectIdentifier(entry.parser)]?.text == entry.text,
                  markers[entry.row]?.view != nil else {
                print("HISTORY_TRACE settle-refused after-parser t=\(ProcessInfo.processInfo.systemUptime)")
                return false
            }
        }
        print("HISTORY_TRACE settle-ready t=\(ProcessInfo.processInfo.systemUptime) parsers=\(pending.count)")
        return true
    }

    fileprivate func register(_ view: AskTranscriptRowMarkerView, id: String) {
        markers[id] = Marker(view)
    }

    fileprivate func unregister(_ view: AskTranscriptRowMarkerView, id: String) {
        if markers[id]?.view === view {
            markers.removeValue(forKey: id)
            parsers.removeValue(forKey: id)
        }
    }

    func capture(in source: AskLiveScrollView) -> AskTranscriptAnchor? {
        guard let scroll = source.enclosingScrollView, let document = scroll.documentView,
              source.window != nil else { return nil }
        let clip = scroll.contentView.bounds
        guard clip.height.isFinite, clip.height > 0 else { return nil }
        var visible: [(anchor: AskTranscriptAnchor, fullyVisible: Bool)] = []
        for (id, marker) in markers {
            guard let view = marker.view, let frame = frame(of: view, in: source, document: document),
                  frame.intersects(clip) else { continue }
            let offset = document.isFlipped ? frame.minY - clip.minY : clip.maxY - frame.maxY
            guard offset.isFinite else { continue }
            visible.append((AskTranscriptAnchor(id: id, viewportOffset: offset), clip.contains(frame)))
        }
        return visible.sorted {
            if $0.fullyVisible != $1.fullyVisible { return $0.fullyVisible }
            return $0.anchor.viewportOffset < $1.anchor.viewportOffset
        }.first?.anchor
    }

    /// The native owner adds this delta to its clip origin after the inserted text is rendered.
    func originDelta(for anchor: AskTranscriptAnchor, in source: AskLiveScrollView) -> CGFloat? {
        guard let scroll = source.enclosingScrollView, let document = scroll.documentView,
              let view = markers[anchor.id]?.view, let frame = frame(of: view, in: source, document: document) else { return nil }
        let clip = scroll.contentView.bounds
        let offset = document.isFlipped ? frame.minY - clip.minY : clip.maxY - frame.maxY
        let delta = document.isFlipped ? offset - anchor.viewportOffset : anchor.viewportOffset - offset
        return delta.isFinite ? delta : nil
    }

    private func frame(of marker: AskTranscriptRowMarkerView, in source: AskLiveScrollView, document: NSView) -> CGRect? {
        guard let window = source.window, marker.window === window,
              marker.enclosingScrollView === source.enclosingScrollView,
              marker.isDescendant(of: document) else { return nil }
        let frame = marker.convert(marker.bounds, to: document)
        guard frame.minX.isFinite, frame.minY.isFinite, frame.width.isFinite, frame.height.isFinite,
              frame.width > 0, frame.height > 0 else { return nil }
        return frame
    }
}

struct AskTranscriptRowMarker: NSViewRepresentable {
    let id: String
    let rows: AskTranscriptRows

    func makeNSView(context _: Context) -> AskTranscriptRowMarkerView {
        let view = AskTranscriptRowMarkerView()
        view.configure(id: id, rows: rows)
        return view
    }

    func updateNSView(_ view: AskTranscriptRowMarkerView, context _: Context) {
        view.configure(id: id, rows: rows)
    }

    static func dismantleNSView(_ view: AskTranscriptRowMarkerView, coordinator _: ()) {
        view.clear()
    }
}

final class AskTranscriptRowMarkerView: NSView {
    private weak var rows: AskTranscriptRows?
    private var id: String?

    func configure(id: String, rows: AskTranscriptRows) {
        if self.rows === rows, self.id == id { return }
        clear()
        self.rows = rows
        self.id = id
        rows.register(self, id: id)
    }

    func clear() {
        if let id { rows?.unregister(self, id: id) }
        rows = nil
        id = nil
    }

    override func hitTest(_: NSPoint) -> NSView? {
        nil
    }
}

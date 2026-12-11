// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

/// A single history insertion's visible turn and its signed distance from the viewport's top.
struct AskTranscriptAnchor {
    let id: String
    let viewportOffset: CGFloat
    let rowHeight: CGFloat
}

/// Weak markers exist only for turns the lazy transcript has materialized.
@MainActor
final class AskTranscriptRows {
    private final class Marker {
        weak var view: AskTranscriptRowMarkerView?
        init(_ view: AskTranscriptRowMarkerView) {
            self.view = view
        }
    }

    private var markers: [String: Marker] = [:]

    fileprivate func register(_ view: AskTranscriptRowMarkerView, id: String) {
        markers[id] = Marker(view)
    }

    fileprivate func unregister(_ view: AskTranscriptRowMarkerView, id: String) {
        if markers[id]?.view === view { markers.removeValue(forKey: id) }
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
            visible.append((AskTranscriptAnchor(id: id, viewportOffset: offset, rowHeight: frame.height), clip.contains(frame)))
        }
        return visible.sorted {
            if $0.fullyVisible != $1.fullyVisible { return $0.fullyVisible }
            return $0.anchor.viewportOffset < $1.anchor.viewportOffset
        }.first?.anchor
    }

    /// The native owner adds this delta to its clip origin after materializing the captured turn.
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

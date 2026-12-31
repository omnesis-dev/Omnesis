// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import UIKit
import XCTest

/// The names of quoted people in the timeline's chat bubbles.
extension PreviewSnapshotTests {
    private func assertReadableOnLightBubblesWithDarkColorsKept() {
        let card = channels(Theme.bgSecondary, .light)
        let accent = channels(Theme.accent, .light)
        let own = zip(accent, card).map { $0 * 0.18 + $1 * 0.82 }
        for author in TrailTimelineView.quoteAuthorColors {
            for bubble in [own, channels(Theme.bgTertiary, .light)] {
                XCTAssertGreaterThanOrEqual(contrast(channels(author, .light), bubble), 4.5)
            }
        }
        let dark = channels(TrailTimelineView.quoteAuthorColors[0], .dark).map { Int(($0 * 255).rounded()) }
        XCTAssertEqual(dark, [0x7A, 0xAF, 0xCB])
    }

    func testTrailTimelineQuotedAuthors() {
        assertReadableOnLightBubblesWithDarkColorsKept()
        let authors = [
            "Maya Reeves", "You", "Jamie Lopez", "David Lin", "Sarah Mendez", "Noor Haddad", "Theo Marsh", "Ines Costa",
        ]
        var annotations = AgentTrailAnnotations()
        for author in authors {
            annotations.applyDocAnnotation(
                documentId: "doc-convo",
                ref: nil,
                quote: "The dates still work for me.",
                note: nil,
                quoteAuthor: author,
                quoteIsSelf: author == "You"
            )
        }
        let conversation = AgentTrailEvent(
            eventId: "evt-convo",
            at: "2026-04-20T10:08:00.000Z",
            kind: "seed",
            doc: AgentTrailEventDoc(
                documentId: "doc-convo",
                title: "Trip planning thread",
                sourceId: "whatsapp:demo",
                sourceUrl: nil,
                appUrl: nil,
                documentType: "conversation",
                mimeType: nil
            ),
            attachments: [],
            people: [],
            related: []
        )
        snapshot(
            ScrollView {
                TrailTimelineView(events: [conversation], annotations: annotations).padding()
            }
            .background(Theme.bgPrimary)
            .environment(AppStore.preview()),
            name: "trail-timeline-quoted-authors"
        )
    }

    private func channels(_ color: Color, _ style: UIUserInterfaceStyle) -> [CGFloat] {
        let resolved = UIColor(color).resolvedColor(with: UITraitCollection(userInterfaceStyle: style))
        var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0
        resolved.getRed(&red, green: &green, blue: &blue, alpha: nil)
        return [red, green, blue]
    }

    private func contrast(_ one: [CGFloat], _ other: [CGFloat]) -> CGFloat {
        func luminance(_ color: [CGFloat]) -> CGFloat {
            let linear = color.map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
        }
        let first = luminance(one), second = luminance(other)
        return (max(first, second) + 0.05) / (min(first, second) + 0.05)
    }
}

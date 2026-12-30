// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The results of one search, and how to ask for more of them.
struct DesktopSearchPaging {
    enum More { case idle, loading, failed }

    static let page = 30
    static let most = 210

    /// The whole request, so more of the same results can be asked for.
    let text: String
    let imagesOnly: Bool
    /// The library had no more than it returned.
    private(set) var complete: Bool
    var more = More.idle

    init(text: String, imagesOnly: Bool, found: Int) {
        self.text = text
        self.imagesOnly = imagesOnly
        complete = found < Self.page
    }

    /// The library ranks a longer list each time; what is already on the page keeps its place.
    mutating func adding(_ answer: [SearchResultItem], to results: [SearchResultItem], limit: Int) -> [SearchResultItem] {
        let known = Set(results.map(\.documentId))
        let added = answer.filter { !known.contains($0.documentId) }
        complete = added.isEmpty || answer.count < limit || limit >= Self.most
        more = .idle
        return results + added
    }

    /// "First 30 results" while there may be more.
    static func title(count: Int, complete: Bool) -> String {
        let results = count == 1 ? "1 result" : "\(count.formatted()) results"
        return complete ? results : "First " + results
    }
}

/// The end of a list of results the library may have more of. Scrolling to it asks for them.
struct DesktopSearchMore: View {
    typealias FooterPosition = DesktopPersonDocumentsSection.FooterPosition

    let more: DesktopSearchPaging.More
    let load: () -> Void
    @State private var footer = FooterPosition.unknown

    var body: some View {
        Group {
            switch more {
            case .loading:
                DesktopLoadingRows(count: 3)
            case .failed:
                DesktopStatusCard(kind: .failed, title: "More results could not be loaded.") {
                    Button("Try Again", action: load).buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("search-more-retry")
                }
                .accessibilityIdentifier("search-more-failed")
            case .idle:
                Button("Load More Results", action: load).buttonStyle(DesktopButtonStyle())
            }
        }
        .onGeometryChange(for: FooterPosition.self) { geometry in
            guard let viewport = geometry.bounds(of: .scrollView), viewport.height > 0 else { return .unknown }
            return viewport.maxY < 0 ? .below : .visible
        } action: { position in
            if FooterPosition.reachedBottom(from: footer, to: position), more == .idle { load() }
            footer = position
        }
    }
}

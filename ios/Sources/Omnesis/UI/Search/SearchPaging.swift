// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// The results of one search, and how to ask for more of them.
struct SearchPaging: Equatable {
    enum More { case idle, loading, failed }

    static let page = 30
    static let most = 210

    /// Tells this search from the ones before and after it.
    let round: Int
    /// The whole request, so more of the same results can be asked for.
    let text: String
    let imagesOnly: Bool
    /// The gateway had no more than it returned.
    private(set) var complete: Bool
    var more = More.idle

    /// `found` results came from asking for `limit`.
    init(round: Int, text: String, imagesOnly: Bool, found: Int, limit: Int) {
        self.round = round
        self.text = text
        self.imagesOnly = imagesOnly
        complete = found < limit
    }

    /// How many results the first request of a search asks for.
    static func firstLimit(imagesOnly: Bool) -> Int {
        imagesOnly ? SearchClient.mostImageMatches : page
    }

    /// The gateway ranks a longer list each time; what is already on the page keeps its place.
    mutating func adding(_ answer: [SearchResultItem], to results: [SearchResultItem], limit: Int) -> [SearchResultItem] {
        let known = Set(results.map(\.documentId))
        let added = answer.filter { !known.contains($0.documentId) }
        complete = added.isEmpty || answer.count < limit || limit >= Self.most
        more = .idle
        return results + added
    }

    /// "First 30 results" while there may be more.
    static func title(count: Int, complete: Bool) -> String {
        guard complete else { return String(localized: "First \(count.formatted()) results") }
        return count == 1 ? String(localized: "1 result") : String(localized: "\(count.formatted()) results")
    }
}

#if DEBUG
extension SearchPaging {
    /// A search with more results than it shows.
    static func preview(more: More) -> SearchPaging {
        var paging = SearchPaging(round: 1, text: "invoice", imagesOnly: false, found: page, limit: page)
        paging.more = more
        return paging
    }
}
#endif

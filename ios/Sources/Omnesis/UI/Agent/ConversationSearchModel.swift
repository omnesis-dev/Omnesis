// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// The search over past conversations: what was typed, and what it found. Kept
/// apart from the ordinary list, which the app also reads to resume a chat.
@available(iOS 17.0, macOS 14.0, *)
@MainActor
@Observable
final class ConversationSearchModel {
    typealias Fetch = @Sendable (String) async throws -> [ConversationSummary]

    /// The gateway refuses a longer query.
    static let maxQueryLength = 200

    private(set) var query = ""
    private(set) var searching = false
    /// Best match first.
    private(set) var results: [ConversationSummary] = []
    private(set) var error: Error?
    private var task: Task<Void, Never>?
    private let debounce: Duration

    init(query: String = "", results: [ConversationSummary] = [], debounce: Duration = .milliseconds(250)) {
        self.query = query
        self.results = results
        self.debounce = debounce
    }

    var isActive: Bool {
        query.nilIfBlank != nil
    }

    /// Search for `text` once typing pauses. `loaded` is what the list already
    /// holds, which stands in on a gateway that does not search.
    @discardableResult
    func search(
        _ text: String,
        loaded: @escaping @MainActor () -> [ConversationSummary],
        fetch: @escaping Fetch
    )
        -> Task<Void, Never>? {
        task?.cancel()
        query = String(text.prefix(Self.maxQueryLength))
        error = nil
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !term.isEmpty else {
            results = []
            searching = false
            return nil
        }
        searching = true
        let run = Task {
            do {
                try await Task.sleep(for: debounce)
                let answered = try await fetch(term)
                guard !Task.isCancelled else { return }
                results = conversationMatches(query: term, answered: answered, loaded: loaded())
            } catch {
                guard !Task.isCancelled else { return }
                results = []
                self.error = error
            }
            searching = false
        }
        task = run
        return run
    }

    func clear() {
        task?.cancel()
        query = ""
        results = []
        searching = false
        error = nil
    }

    // MARK: Changes made from a result

    func removed(id: String) {
        results.removeAll { $0.sessionId == id }
    }

    func pinned(id: String, _ pinned: Bool) {
        results = results.map { $0.sessionId == id ? $0.withPinned(pinned) : $0 }
    }
}

/// The conversations to show for `query`, given what the gateway `answered` and
/// what is already `loaded`.
///
/// A gateway that searches marks the passages it matched. When nothing is
/// marked, the answer is either matches on titles alone or, from a gateway that
/// ignores the query, the ordinary list; the two look alike, so only titles that
/// hold every word are kept, wherever they were read from.
func conversationMatches(
    query: String,
    answered: [ConversationSummary],
    loaded: [ConversationSummary]
)
    -> [ConversationSummary] {
    if answered.contains(where: { $0.matchSnippet != nil }) { return answered }
    let edges = CharacterSet(charactersIn: "\"'(),.!?;:")
    let words = folded(query).split(whereSeparator: \.isWhitespace)
        .map { $0.trimmingCharacters(in: edges) }
        .filter { !$0.isEmpty }
    guard !words.isEmpty else { return [] }
    var seen = Set<String>()
    return (answered + loaded).filter { conversation in
        let title = folded(conversation.title)
        return words.allSatisfy(title.contains) && seen.insert(conversation.sessionId).inserted
    }
}

/// Lower case without diacritics, as the gateway compares titles.
private func folded(_ text: String) -> String {
    text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil)
}

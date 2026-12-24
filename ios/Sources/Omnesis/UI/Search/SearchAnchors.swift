// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What the search help's examples are built from: the user's own busiest
/// person and source. A part that is nil drops the examples that need it, so
/// the help never names anybody or any source the corpus does not hold.
struct SearchAnchors: Equatable {
    var personName: String?
    var personEmail: String?
    /// The account-bearing source with the most documents, `<type>:<account>`.
    var sourceId: String?
    var sourceLabel: String?
    /// The provider serving several of the user's source types, and its name.
    var providerId: String?
    var providerName: String?

    /// A name fragment is enough: `from:` matches part of a name.
    var firstName: String? {
        personName?.split(whereSeparator: \.isWhitespace).first.map(String.init)
    }

    var sourceType: String? {
        sourceId.flatMap { sourceTypeOf($0).nilIfBlank }
    }

    /// A contact known only by a number or an address has no name to show.
    mutating func setPerson(_ person: PersonDetail) {
        let name = person.canonicalName.trimmingCharacters(in: .whitespacesAndNewlines)
        personName = name.contains(where: \.isLetter) && !name.contains("@") ? name : nil
        personEmail = person.aliases.first { $0.aliasType == "email" }?.alias.nilIfBlank
    }

    /// The busiest account-bearing source, and its provider when that serves
    /// more than one of the user's types.
    mutating func setSource(
        among ids: [String],
        documentsBySource: [String: Int],
        label: (String) -> String,
        providers: [String: SerializedDescriptor.Provider]
    ) {
        let accounts = ids.filter { $0.contains(":") }
        // The first of equals, so the help does not change between visits.
        guard let top = accounts.max(by: {
            (documentsBySource[$0] ?? 0, $1) < (documentsBySource[$1] ?? 0, $0)
        }) else { return }
        let type = sourceTypeOf(top)
        sourceId = top
        sourceLabel = label(type)
        guard let provider = providers[type], provider.id != type, provider.name.nilIfBlank != nil,
              Set(ids.map(sourceTypeOf)).filter({ providers[$0]?.id == provider.id }).count > 1 else { return }
        providerId = provider.id
        providerName = provider.name
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
extension AppStore {
    /// The source half of the help's anchors, from what the app already holds;
    /// `person` is the half that has to be fetched.
    func searchAnchors(person: PersonDetail?) -> SearchAnchors {
        var anchors = SearchAnchors()
        if let person { anchors.setPerson(person) }
        anchors.setSource(
            among: sources.filter { !$0.archived }.map(\.id),
            documentsBySource: statusSnapshot?.documents.bySource ?? [:],
            label: { sourceDisplayName(forType: $0) },
            providers: adminCoord.sourceProviderByType
        )
        return anchors
    }
}

/// What the Search tab shows before a search: examples to tap, and the filters on demand.
@available(iOS 17.0, *)
struct SearchHelp: View {
    let anchors: SearchAnchors
    let onPick: (String) -> Void
    @State var showsSyntax = false

    var body: some View {
        Form {
            PageHeader(
                title: String(localized: "Find something in your data"),
                detail: String(localized: "Start with a few words, a person or a date.")
            )
            Section {
                example("after:\"last week\"", String(localized: "From last week"))
                if let name = anchors.firstName { example("from:\(name)", String(localized: "From \(name)")) }
                example("type:note", String(localized: "Your notes"))
            } header: {
                GroupHeading(String(localized: "Try a search"))
            }
            .groupedRows()
            Section {
                GroupedDisclosure(
                    title: String(localized: "Search filters"),
                    symbol: "line.3.horizontal.decrease",
                    identifier: "search.syntax",
                    isExpanded: $showsSyntax
                ) { EmptyView() }
            }
            .groupedRows()
            if showsSyntax { SearchFilterGuide(anchors: anchors) }
        }
        .groupedPage()
        .scrollDismissesKeyboard(.interactively)
    }

    private func example(_ query: String, _ label: String) -> some View {
        Button { onPick(query) } label: {
            GroupedRow(title: label, caption: query, symbol: "magnifyingglass")
                .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
                .contentShape(Rectangle())
        }
    }
}

/// Every filter, one group per thing it narrows by.
@available(iOS 17.0, *)
private struct SearchFilterGuide: View {
    let anchors: SearchAnchors

    /// The document types a gateway indexes, as `type:` values, after the one the example shows.
    private static let types = "note, event, conversation, file, attachment, task, contact, bookmark, "
        + "webpage, browsing-history, activity, document, reminder, project"
    private static let relativeDates = "today, yesterday, \"last month\", \"last year\""
    private static let dateFormat = "YYYY-MM-DD"
    private static let tagExample = "tag:work"
    private static let operators = "AND, OR, NOT"
    private static let selfWord = "me"

    var body: some View {
        people
        group(String(localized: "Dates")) {
            row("after:\"last week\"", String(localized: "Since last week. Also \(Self.relativeDates)."))
            row("before:2024-01-01", String(localized: "Before a day, written \(Self.dateFormat)."))
        }
        group(String(localized: "Document types")) {
            row("type:email", String(localized: "Only emails. Also \(Self.types)."))
        }
        sources
        group(String(localized: "Combining filters")) {
            row("from:alice to:bob", String(localized: "Sent by Alice to Bob"))
            row("from:alice from:bob", String(localized: "Sent by Alice or by Bob"))
            Text(String(localized: "\(Self.operators) do not work here. Put words in quotes to find them exactly as written."))
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
        }
    }

    private var people: some View {
        group(String(localized: "People")) {
            if let name = anchors.firstName {
                row("from:\(name)", String(localized: "Sent by someone whose name contains \(name)"))
            }
            if let email = anchors.personEmail {
                row(
                    "from:\(email)",
                    String(localized: "Sent from this address. A phone number works too, and \(Self.selfWord) stands for you.")
                )
            }
            row("to:me", String(localized: "Sent to you, or an event you were invited to"))
            if let name = anchors.personName {
                row(
                    "with:\"\(name)\"",
                    String(localized: "Involves \(name) in any way. Put a name with spaces in quotes.")
                )
            }
        }
    }

    private var sources: some View {
        group(String(localized: "Sources and tags")) {
            if let id = anchors.sourceId {
                row("source:\(id)", String(localized: "Only this account"))
            }
            if let type = anchors.sourceType {
                row("source:\(type)", String(localized: "Every \(anchors.sourceLabel ?? type) account"))
            }
            if let id = anchors.providerId, let name = anchors.providerName {
                row("source:\(id)", String(localized: "Everything from \(name)"))
            }
            row("#INBOX", String(localized: "Has this tag. \(Self.tagExample) does the same."))
        }
    }

    private func group(_ title: String, @ViewBuilder rows: () -> some View) -> some View {
        Section { rows() } header: { GroupHeading(title) }.groupedRows()
    }

    private func row(_ query: String, _ meaning: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(query)
                .font(.subheadline.monospaced())
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
            Text(meaning)
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
#endif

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

/// What the Search tab shows before a search: examples to tap, and the filter
/// syntax on demand.
@available(iOS 17.0, *)
struct SearchHelp: View {
    let anchors: SearchAnchors
    let onPick: (String) -> Void
    @State var showsSyntax = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: Theme.Spacing.md) {
                Text(String(localized: "Find something in your data"))
                    .font(.headline)
                    .foregroundStyle(Theme.textPrimary)
                Text(String(
                    localized: "Start with a few words, a person or a date. Use filters when you want to narrow it down."
                ))
                .font(.subheadline)
                .foregroundStyle(Theme.textSecondary)
                VStack(spacing: 0) {
                    example("after:\"last week\"", String(localized: "From last week"))
                    if let name = anchors.firstName { example("from:\(name)", String(localized: "From \(name)")) }
                    example("type:note", String(localized: "Your notes"))
                }
                Button { showsSyntax.toggle() } label: {
                    HStack {
                        Text(String(localized: "Search filters and syntax"))
                            .scaledFont(size: 15)
                        Spacer()
                        Image(systemName: showsSyntax ? "chevron.up" : "chevron.down")
                            .font(.system(size: 12, weight: .semibold))
                    }
                    .foregroundStyle(Theme.accent)
                    .frame(minHeight: Theme.tapTarget)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("search.syntax")
                if showsSyntax { SearchSyntaxList(anchors: anchors) }
            }
            .padding(Theme.Spacing.lg)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
    }

    private func example(_ query: String, _ label: String) -> some View {
        Button { onPick(query) } label: {
            HStack(spacing: Theme.Spacing.sm) {
                Image(systemName: "magnifyingglass").foregroundStyle(Theme.accent)
                Text(label)
                    .scaledFont(size: 15)
                    .foregroundStyle(Theme.textPrimary)
                Spacer(minLength: Theme.Spacing.sm)
                Text(query)
                    .scaledFont(size: 12, design: .monospaced)
                    .foregroundStyle(Theme.textMuted)
            }
            .frame(minHeight: Theme.tapTarget)
            .overlay(alignment: .bottom) { Rectangle().fill(Theme.borderLight).frame(height: 1) }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

@available(iOS 17.0, *)
private struct SearchSyntaxList: View {
    let anchors: SearchAnchors

    /// The document types a gateway indexes, as `type:` values.
    private static let types = "email, event, note, conversation, file, attachment, task, contact, bookmark, "
        + "webpage, browsing-history, activity, document, reminder, project"
    private static let phoneExample = "+15550100123"
    private static let selfWord = "me"
    private static let relativeDates = "today, yesterday, \"last month\", \"last year\""
    private static let dateFormat = "YYYY-MM-DD"
    private static let tagExample = "tag:work"
    private static let eitherExample = "from:alice from:bob"
    private static let operators = "AND/OR/NOT"

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.md) {
            people
            row("type:email", String(localized: "By document type — \(Self.types)"))
            sources
            row("after:\"last week\"", String(localized: "Relative date — also \(Self.relativeDates)"))
            row("before:2024-01-01", String(localized: "Upper bound (ISO \(Self.dateFormat) only — no time/timezone)"))
            row("#INBOX", String(localized: "Tag — case-insensitive; \(Self.tagExample) is the equivalent explicit form"))
            Text(
                String(
                    // swiftlint:disable:next line_length
                    localized: "Filters of the same intent OR (\(Self.eitherExample) → either). Different filters AND. Boolean operators (\(Self.operators)) aren't supported — quote a phrase to match it literally."
                )
            )
            .scaledFont(size: 13)
            .foregroundStyle(Theme.textSecondary)
        }
    }

    @ViewBuilder
    private var people: some View {
        if let name = anchors.firstName {
            row(
                "from:\(name)",
                String(localized: "By sender — name fragment (case-insensitive substring match against the people graph)")
            )
        }
        if let email = anchors.personEmail {
            row(
                "from:\(email)",
                String(localized: "By sender — exact email; phones (\(Self.phoneExample)) and the literal \(Self.selfWord) also resolve")
            )
        }
        row(
            "to:me",
            String(localized: "Where you were a recipient or an invited attendee (resolves to the gateway-detected self-person)")
        )
        if let name = anchors.personName {
            row(
                "with:\"\(name)\"",
                String(localized: "Any role — sender, recipient, attendee, participant, mention. Quote names with spaces.")
            )
        }
        row(
            "from:alice to:bob",
            String(localized: "AND across intents — Alice sent AND Bob received (not \"either one\")")
        )
    }

    @ViewBuilder
    private var sources: some View {
        if let id = anchors.sourceId {
            row("source:\(id)", String(localized: "Full source ID — exact match"))
        }
        if let type = anchors.sourceType {
            row("source:\(type)", String(localized: "Bare source type — every configured \(anchors.sourceLabel ?? type) account"))
        }
        if let id = anchors.providerId, let name = anchors.providerName {
            row("source:\(id)", String(localized: "Provider: every source from \(name)"))
        }
    }

    private func row(_ query: String, _ meaning: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(query)
                .scaledFont(size: 13, design: .monospaced)
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
            Text(meaning)
                .scaledFont(size: 13)
                .foregroundStyle(Theme.textSecondary)
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
#endif

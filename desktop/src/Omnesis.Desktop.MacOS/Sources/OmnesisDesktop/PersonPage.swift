// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import Omnesis
import SwiftUI

/// A merge saved from a person's "Merge with…" page: who was merged with whom.
struct DesktopPeopleMerge {
    let personId: String
    let otherId: String
}

extension Notification.Name {
    /// Posted with a ``DesktopPeopleMerge`` once a merge is saved, so the person's page can wait for it to show.
    static let desktopPeopleMerged = Notification.Name("OmnesisDesktopPeopleMerged")
}

/// One person: who they are in every source, who else was merged into them and the decisions behind
/// it, what Omnesis learned about them, how often you write to each other, and their documents.
struct DesktopPersonView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let selection: DesktopPersonSelection
    var context: DesktopAPIContext?
    @State private var model: DesktopPersonModel
    @State private var owner = DesktopOwnerQuestion()
    @State private var changingOwner = false
    @State private var flagging = false

    @MainActor init(selection: DesktopPersonSelection, context: DesktopAPIContext? = nil, model: DesktopPersonModel? = nil) {
        self.selection = selection
        self.context = context
        _model = State(initialValue: model ?? DesktopPersonModel())
    }

    var body: some View {
        DesktopPage(title: model.person?.canonicalName ?? selection.name) {
            header
            if let applying = model.applying {
                DesktopStatusCard(kind: .working, title: applying).accessibilityIdentifier("person-applying")
            }
            if let notice = model.notice {
                DesktopStatusCard(kind: .attention, title: notice).accessibilityIdentifier("person-notice")
            }
            if model.gone {
                DesktopPageUnavailable(message: "This person is no longer in your library. They may have been removed or merged. Look for them again in People.")
            } else if let failure = model.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                    context?.run { scope in await model.load(id: selection.id, context: scope) }
                }
            }
            if let person = model.person {
                sections(person)
            } else if !model.loaded {
                DesktopLoadingRows(count: 4, style: .people)
            }
        }
        .task(id: "\(selection.id):\(store.apiContextEpoch)") {
            if let context { await model.load(id: selection.id, context: context) }
        }
        .onReceive(NotificationCenter.default.publisher(for: .desktopPeopleMerged)) { note in
            guard let merge = note.object as? DesktopPeopleMerge, merge.personId == selection.id, let context else { return }
            context.run { scope in await model.mergeSaved(with: merge.otherId, id: selection.id, context: scope) }
        }
        .desktopPage(isPresented: $changingOwner) {
            DesktopOwnerChooserView(question: owner, current: selection.id, context: context) { personId, name in
                changingOwner = false
                if let context { context.run { scope in await model.load(id: selection.id, context: scope) } }
                if personId != selection.id {
                    navigator?.open(.person(DesktopPersonSelection(id: personId, name: name)))
                }
            }.environment(store)
        }
        .sheet(isPresented: $flagging) {
            DesktopDeveloperNoteSheet(subject: model.person?.canonicalName ?? selection.name) { note in
                guard let context else { return }
                let label = model.person?.canonicalName ?? selection.name
                try await context.perform { api in
                    try await DesktopDeveloperNote.file(targetType: "person", targetId: selection.id, label: label, note: note, api: api)
                }
            }
        }
    }

    @ViewBuilder private func sections(_ person: PersonDetail) -> some View {
        if person.mergedInto != nil {
            DesktopPersonMergedIntoCard(person: person) { id, name in
                navigator?.open(.person(DesktopPersonSelection(id: id, name: name)))
            }
            decisions("Why they were merged")
        }
        if !model.annotations.isEmpty {
            DesktopSection(title: person.isSelf ? "Profile" : "What Omnesis has learned about \(person.canonicalName)") {
                DesktopDocumentEnrichment(dates: [], annotations: model.annotations, more: model.annotationsPage?.nextCursor != nil) {
                    guard let context else { return }
                    try await model.loadMoreAnnotations(id: selection.id, context: context)
                }
                .padding(.horizontal, DesktopDesignTokens.Space.medium)
            }
            .accessibilityIdentifier("person-annotations")
        }
        identities(person)
        if let merged = person.mergedFrom, !merged.isEmpty {
            DesktopPersonMergedFromList(merged: merged) { id, name in
                navigator?.open(.person(DesktopPersonSelection(id: id, name: name)))
            }
        }
        if person.mergedInto == nil { decisions("Merge decisions") }
        DesktopPersonDocumentsSection(
            person: person, documents: model.documents, loaded: model.documentsLoaded, hasMore: model.hasMoreDocuments,
            loadingMore: model.loadingMore, failure: model.documentsFailure,
            open: { document in
                navigator?.open(.document(DesktopDocumentSelection(id: document.id, title: document.title, originalURL: nil)))
            },
            openPerson: { id, name in navigator?.open(.person(DesktopPersonSelection(id: id, name: name))) },
            loadMore: {
                if let context { context.run { scope in await model.loadMore(id: selection.id, context: scope) } }
            }
        )
    }

    @ViewBuilder private func decisions(_ title: String) -> some View {
        if !model.rules.isEmpty {
            DesktopSection(title: title, footnote: "Each says two identities are one person. Removing one splits them again.") {
                DesktopPersonRuleList(rules: model.rules, remove: removeRule)
                if model.rulesPage?.nextCursor != nil {
                    DesktopActionButton(title: "Load More Decisions", workingTitle: "Loading…") {
                        guard let context else { return }
                        try await model.loadMoreRules(id: selection.id, context: context)
                    }
                }
            }
            .accessibilityIdentifier("person-rules")
        }
    }

    private func removeRule(_ rule: MergeRule) async throws {
        guard let context else { return }
        do {
            try await model.removeRule(rule, id: selection.id, context: context)
        } catch {
            if DesktopPlainFailure.isCancellation(error) { throw error }
            throw DesktopAPIError.message(DesktopPlainFailure.message(error, fallback: "This merge could not be undone. Try again."))
        }
    }

    private var header: some View {
        HStack(alignment: .center, spacing: DesktopDesignTokens.Space.regular) {
            DesktopAvatar(name: model.person?.canonicalName ?? selection.name, size: 56, highlighted: model.person?.isSelf == true)
            VStack(alignment: .leading, spacing: 4) {
                if model.person?.isSelf == true {
                    DesktopYouTag()
                }
                if let line = seenLine {
                    Text(line).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
                if let origin = model.person.flatMap(DesktopPersonPage.origin) {
                    Text(origin).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.tertiary)
                        .accessibilityIdentifier("person-origin")
                }
            }
            Spacer()
            if model.person?.isSelf == true {
                Button("Change Who You Are…") { changingOwner = true }
                    .accessibilityIdentifier("person-change-owner")
            }
            if model.person != nil, model.person?.mergedInto == nil {
                Button("Merge With…") { navigator?.open(.merge(selection)) }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("person-merge")
            }
            if model.person != nil {
                Menu {
                    Button("Copy Person ID") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(selection.id, forType: .string)
                    }
                    if model.developer {
                        Button("Flag for the Developer…") { flagging = true }
                    }
                } label: {
                    DesktopMoreIcon()
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .help("More")
                .accessibilityLabel("More")
                .accessibilityIdentifier("person-more")
            }
        }
    }

    private var seenLine: String? {
        guard let person = model.person else { return nil }
        let first = DesktopFriendlyDate.parse(person.firstSeen).map { "First seen \($0.formatted(.dateTime.month(.wide).year()))" }
        let last = DesktopFriendlyDate.relative(DesktopFriendlyDate.parse(person.lastSeen)).map { "last seen \($0)" }
        let parts = [first, last].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    @ViewBuilder private func identities(_ person: PersonDetail) -> some View {
        let identities = DesktopPersonIdentities(person: person, documents: model.documents) { store.sourceIdentity($0) }
        if !identities.kinds.isEmpty || !identities.sources.isEmpty {
            DesktopSection(title: identities.aliases.isEmpty ? nil : "Aliases") {
                DesktopFlowLayout(spacing: 5) {
                    ForEach(identities.aliases) { alias in
                        HStack(spacing: 5) {
                            Image(systemName: alias.symbol).font(.system(size: 10)).accessibilityHidden(true)
                            Text(verbatim: alias.value).font(.system(size: 11, design: .monospaced))
                                .textSelection(.enabled)
                        }
                        .foregroundStyle(DesktopTheme.secondary)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .frame(maxWidth: 320).fixedSize(horizontal: false, vertical: true)
                        .overlay(RoundedRectangle(cornerRadius: 11).strokeBorder(DesktopTheme.border))
                        .help(alias.detail)
                        .accessibilityElement(children: .combine)
                        .accessibilityLabel(alias.value)
                        .accessibilityValue(alias.detail)
                        .accessibilityIdentifier("person-alias-" + alias.id)
                    }
                }
                if !identities.sources.isEmpty {
                    seenIn(identities.sources)
                }
            }
        }
    }

    /// Every source this person was seen in, as one row of marks with their names.
    private func seenIn(_ sources: [DesktopSourceIdentity]) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.medium) {
            Text("Seen in").font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            HStack(spacing: 6) {
                ForEach(sources.filter { $0.art.image != nil }, id: \.type) { source in
                    DesktopIdentityIcon(art: source.art, size: 20).help(source.name)
                }
            }
            Text(sources.map(\.name).joined(separator: ", "))
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary).lineLimit(2)
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("person-seen-in")
    }
}

enum DesktopPersonPage {
    /// Where the person record came from, in words. The library records "extracted" for someone read
    /// out of documents, "device" for the owner as a paired device names them, and "config" for the
    /// owner as chosen in the settings; anything else is not said.
    static func origin(_ person: PersonDetail) -> String? {
        switch person.source {
        case "extracted": "Found in your documents"
        case "device": "Named by one of your devices"
        case "config": "Chosen in your settings"
        default: nil
        }
    }
}

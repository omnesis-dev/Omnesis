// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import AppKit
import Omnesis
import SwiftUI

/// Everything the library knows about an open document, as the portal's side column shows it:
/// its details, the people on it, what Omnesis found in it, how it connects to other documents,
/// and its identifiers. Sections with nothing to show are left out.
struct DesktopDocumentInspector: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let content: DesktopDocumentContent
    var context: DesktopAPIContext?
    let loadMore: @MainActor (DesktopDocumentPagedList) async throws -> Void

    var body: some View {
        let facts = content.facts
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.large) {
            DesktopInspectorCard(title: "Details", identifier: "document-details") {
                details(facts)
                if let context {
                    DesktopDocumentAccessLink(context: context, document: content.document)
                        .id(content.document.id).id(context.id)
                }
            }
            let people = DesktopDocumentFacts.people(content.people)
            if !people.isEmpty || !facts.listedPeople.isEmpty {
                DesktopInspectorCard(title: "People", identifier: "document-people") {
                    DesktopDocumentPeopleList(people: people, listed: facts.listedPeople) { person in
                        navigator?.open(.person(DesktopPersonSelection(id: person.personId, name: person.displayName)))
                    }
                }
            }
            if !content.dates.isEmpty || !content.annotations.isEmpty || content.annotationsPage?.hasMore == true {
                DesktopInspectorCard(title: "Enriched by Omnesis", symbol: "sparkles", identifier: "document-enriched") {
                    DesktopDocumentEnrichment(dates: content.dates, annotations: content.annotations,
                                              more: content.annotationsPage?.hasMore == true) { try await loadMore(.annotations) }
                }
            }
            if DesktopDocumentConnections.hasEdges(content, attachmentInfos: facts.attachmentInfos) {
                DesktopInspectorCard(title: "Connections", identifier: "document-connections") {
                    DesktopDocumentConnections(content: content, attachmentInfos: facts.attachmentInfos, context: context, loadMore: loadMore)
                }
            }
            DesktopInspectorCard(title: "Identifiers", identifier: "document-identifiers", collapsed: true) {
                identifiers
            }
        }
    }

    // MARK: Details

    @ViewBuilder private func details(_ facts: DesktopDocumentFacts) -> some View {
        let document = content.document
        let source = store.sourceIdentity(document.sourceId)
        let account = store.sources.first { $0.id == document.sourceId }.flatMap {
            store.sourceAccount($0)
        }
        DesktopInspectorField(label: "Source") {
            HStack(spacing: 6) {
                DesktopIdentityIcon(art: source.art, size: 16)
                Text(source.name)
            }
        }
        if let account, !account.isEmpty, account != source.name {
            DesktopInspectorField(label: "Account", value: account)
        }
        if let device = content.deviceName ?? content.streamId {
            DesktopInspectorField(label: "Collected on", value: device)
        }
        if let type = Self.typeLabel(facts.documentType, title: document.title) {
            DesktopInspectorField(label: "Type", value: type)
        }
        if let created = Self.date(document.sourceCreatedAt) { DesktopInspectorField(label: "Created", value: created) }
        if let updated = Self.date(document.sourceUpdatedAt) { DesktopInspectorField(label: "Updated", value: updated) }
        if let ingested = Self.date(document.ingestedAt) { DesktopInspectorField(label: "Added to library", value: ingested) }
        if let address = facts.sourceURL, !address.isEmpty {
            DesktopInspectorField(label: "Address") {
                if let url = URL(string: address), DesktopAnswerBlock.allowsLink(url) {
                    Link(address, destination: url).lineLimit(2).truncationMode(.middle).help(address)
                } else {
                    Text(address).lineLimit(2).truncationMode(.middle).textSelection(.enabled).help(address)
                }
            }
        }
        if let relevance = facts.relevance {
            DesktopInspectorField(label: "Relevance", value: "\(Int((relevance * 100).rounded()))%")
        }
        if !facts.tags.isEmpty {
            DesktopInspectorField(label: "Tags") {
                DesktopFlowLayout(spacing: 4) {
                    ForEach(facts.tags, id: \.self) { tag in
                        Text(tag).font(DesktopDesignTokens.Typography.caption.weight(.medium))
                            .padding(.horizontal, 6).padding(.vertical, 2)
                            .background(DesktopTheme.accent.opacity(0.12), in: Capsule())
                            .foregroundStyle(DesktopTheme.accent)
                    }
                }
            }
        }
        ForEach(Array(facts.extras.enumerated()), id: \.offset) { _, extra in
            DesktopInspectorField(label: extra.key, value: extra.value)
        }
    }

    private var identifiers: some View {
        let document = content.document
        return VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            DesktopInspectorField(label: "Document", value: document.id, monospaced: true)
            DesktopInspectorField(label: "In its source", value: document.externalId, monospaced: true)
            if let parent = content.facts.parentExternalID {
                DesktopInspectorField(label: "Parent in its source", value: parent, monospaced: true)
            }
            DesktopInspectorField(label: "Source", value: document.sourceId, monospaced: true)
            DesktopInspectorField(label: "Provider", value: document.providerId, monospaced: true)
            if let stream = content.streamId { DesktopInspectorField(label: "Computer", value: stream, monospaced: true) }
            DesktopCopyButton(title: "Copy Document ID", value: document.id).buttonStyle(DesktopButtonStyle())
        }
    }

    // MARK: Formatting

    static func date(_ iso: String?) -> String? {
        DesktopFriendlyDate.parse(iso).map { $0.formatted(date: .abbreviated, time: .shortened) }
    }

    /// "Email", "Note", "PDF"…: the file type for a file or attachment, else the document type in words.
    static func typeLabel(_ type: String?, title: String) -> String? {
        guard let type, !type.isEmpty else { return nil }
        if type == "attachment" || type == "file" {
            let ext = (title as NSString).pathExtension
            if !ext.isEmpty, ext.count <= 5 { return ext.uppercased() }
        }
        let words = type.replacingOccurrences(of: "_", with: " ").replacingOccurrences(of: "-", with: " ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }
}

// MARK: - Inspector building blocks

/// One inspector section on its own surface, with a small heading; `collapsed` sections open on demand.
struct DesktopInspectorCard<Content: View>: View {
    let title: String
    var symbol: String?
    let identifier: String
    var collapsed = false
    @ViewBuilder let content: () -> Content
    @State private var expanded: Bool?

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            if collapsed {
                DisclosureGroup(isExpanded: Binding(get: { expanded ?? false }, set: { expanded = $0 })) {
                    content().padding(.top, DesktopDesignTokens.Space.small)
                } label: { heading }
            } else {
                heading
                content()
            }
        }
        .padding(DesktopDesignTokens.Space.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(identifier)
    }

    private var heading: some View {
        HStack(spacing: 6) {
            if let symbol { Image(systemName: symbol).foregroundStyle(DesktopTheme.accent) }
            Text(title).font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
        }
        .accessibilityAddTraits(.isHeader)
    }
}

/// A label above its value, as the inspector lists a document's details.
struct DesktopInspectorField<Value: View>: View {
    let label: String
    @ViewBuilder let value: () -> Value

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
            value().font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .combine)
    }
}

extension DesktopInspectorField where Value == AnyView {
    init(label: String, value: String, monospaced: Bool = false) {
        self.label = label
        self.value = {
            AnyView(Text(value).font(monospaced ? .system(size: 12, design: .monospaced) : DesktopDesignTokens.Typography.secondary)
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true))
        }
    }
}

/// The people on a document: everyone Omnesis matched, each with every role they have on it, and
/// the people exactly as the source lists them.
struct DesktopDocumentPeopleList: View {
    let people: [DesktopDocumentPerson]
    let listed: [(role: String, people: [DesktopListedPerson])]
    let open: (PersonMention) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            ForEach(people) { entry in
                Button { open(entry.person) } label: { row(entry) }
                    .buttonStyle(.plain).foregroundStyle(DesktopTheme.ink)
                    .help("Open \(entry.person.displayName)")
                    .accessibilityLabel(Self.accessibilityLabel(entry))
                    .accessibilityIdentifier("document-person-" + entry.person.personId)
            }
            if !listed.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Text("As the source lists them").font(DesktopDesignTokens.Typography.caption.weight(.semibold))
                        .foregroundStyle(DesktopTheme.secondary)
                    ForEach(Array(listed.enumerated()), id: \.offset) { _, group in
                        VStack(alignment: .leading, spacing: 1) {
                            Text(DesktopPersonRole.groupLabel(group.role)).font(DesktopDesignTokens.Typography.caption)
                                .foregroundStyle(DesktopTheme.secondary)
                            ForEach(Array(group.people.enumerated()), id: \.offset) { _, person in
                                Text(person.label).font(DesktopDesignTokens.Typography.metadata).textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                .padding(.top, people.isEmpty ? 0 : DesktopDesignTokens.Space.xSmall)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("document-listed-people")
            }
        }
    }

    private func row(_ entry: DesktopDocumentPerson) -> some View {
        HStack(spacing: DesktopDesignTokens.Space.small) {
            DesktopAvatar(name: entry.person.displayName, size: 26, highlighted: entry.person.isSelf)
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(entry.person.displayName).font(DesktopDesignTokens.Typography.secondary.weight(.medium)).lineLimit(1)
                    if entry.person.isSelf { DesktopYouTag() }
                }
                Text(Self.roles(entry)).font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                    .lineLimit(1)
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
    }

    static func roles(_ entry: DesktopDocumentPerson) -> String {
        entry.roles.map(DesktopPersonRole.label).joined(separator: " · ")
    }

    static func accessibilityLabel(_ entry: DesktopDocumentPerson) -> String {
        "\(entry.person.displayName)\(entry.person.isSelf ? ", you" : ""), \(roles(entry))"
    }
}

/// What Omnesis found in a document: the dates it mentions, resolved, and the agent's observations.
struct DesktopDocumentEnrichment: View {
    let dates: [DesktopExtractedDate]
    let annotations: [Annotation]
    let more: Bool
    let loadMore: @MainActor () async throws -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            ForEach(dates, id: \.self) { date in
                VStack(alignment: .leading, spacing: 1) {
                    Text(date.resolvedLabel).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                    Text("“\(date.text)”").font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                        .lineLimit(2)
                }
                .accessibilityElement(children: .combine)
            }
            ForEach(annotations) { annotation in
                VStack(alignment: .leading, spacing: 2) {
                    Text(annotation.claimText).font(DesktopDesignTokens.Typography.secondary)
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    if let quote = annotation.evidenceQuote, !quote.isEmpty {
                        Text("“\(quote)”").font(DesktopDesignTokens.Typography.caption).italic()
                            .foregroundStyle(DesktopTheme.secondary).lineLimit(3)
                    }
                    Text(Self.annotationDetail(annotation)).font(DesktopDesignTokens.Typography.caption)
                        .foregroundStyle(DesktopTheme.tertiary)
                }
                .accessibilityElement(children: .combine)
            }
            if more {
                DesktopActionButton(title: "Load More Observations", workingTitle: "Loading…", action: loadMore)
            }
        }
    }

    static func annotationDetail(_ annotation: Annotation) -> String {
        var parts = ["\(Int((annotation.confidence * 100).rounded()))% confident"]
        if let basis = annotation.claimBasis { parts.append(basis.prefix(1).uppercased() + basis.dropFirst()) }
        if annotation.verificationState == "verified" { parts.append("Checked against the source") }
        if annotation.verificationState == "failed" { parts.append("Not supported by the source") }
        if let date = DesktopFriendlyDate.short(DesktopFriendlyDate.parse(annotation.createdAt)) { parts.append(date) }
        return parts.joined(separator: " · ")
    }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// A connection a sign-in could be taking over.
struct DesktopReplaceableConnection: Identifiable, Equatable {
    let id: String
    let name: String
    let lastUsed: Date?
    let grant: AccessGrantSummary

    /// Those whose access has not ended.
    static func all(in overview: AccessOverview) -> [DesktopReplaceableConnection] {
        DesktopAssistantEntry.entries(overview).filter { $0.state != .ended }.compactMap { entry in
            overview.principals.first { $0.id == entry.principalId }?.grants.first { $0.id == entry.grantId }.map {
                DesktopReplaceableConnection(id: entry.principalId, name: entry.name, lastUsed: entry.lastUsed, grant: $0)
            }
        }
    }

    var use: String {
        lastUsed.flatMap { DesktopFriendlyDate.relative($0) }.map { "Last used \($0)" } ?? "Not used yet"
    }
}

/// Where the permissions of an assistant that asks to connect come from, in a library that lets the owner choose.
struct DesktopConnectionChoice: Equatable {
    enum Access: Hashable {
        /// Those of a connection it takes over.
        case replace
        /// Those of an access level, by its id.
        case level(String)
        /// Those of a new access level, chosen on the page.
        case new
    }

    var access = Access.new
    var replaced: String?
    var name = ""
    var levelName = ""

    init() {}

    /// Starts from what the library suggests, where the owner may choose it.
    init(_ proposal: AccessConnectionProposal, requiresAnswer: Bool, overview: AccessOverview) {
        name = proposal.defaultName
        levelName = proposal.defaultLevelName
        replaced = DesktopReplaceableConnection.all(in: overview).first { $0.id == proposal.match?.connectionId }?.id
        let level = overview.levels.first { $0.id == proposal.match?.levelId }
        switch proposal.recommended {
        case .replace where replaced != nil: access = .replace
        case .existingLevel: if let level, Self.fits(level.rules, requiresAnswer: requiresAnswer) { access = .level(level.id) }
        default: break
        }
    }

    static let needsAnswer = "This assistant needs “Ask questions”."

    static func fits(_ rules: [AccessGrantRule], requiresAnswer: Bool) -> Bool {
        !requiresAnswer || rules.contains { if case .answer = $0 { true } else { false } }
    }

    func connection(in overview: AccessOverview) -> DesktopReplaceableConnection? {
        DesktopReplaceableConnection.all(in: overview).first { $0.id == replaced }
    }

    func level(in overview: AccessOverview) -> AccessLevelSummary? {
        guard case .level(let id) = access else { return nil }
        return overview.levels.first { $0.id == id }
    }

    /// Why this choice cannot be allowed yet, or nil. What a new access level may do is checked with its permissions.
    func problem(requiresAnswer: Bool, overview: AccessOverview) -> String? {
        if access == .replace {
            guard let connection = connection(in: overview) else { return "Choose the connection it takes over." }
            return Self.fits(connection.grant.rules, requiresAnswer: requiresAnswer) ? nil : Self.needsAnswer
        }
        if trimmed(name).isEmpty { return "Enter a name for this connection." }
        guard access != .new else { return accessLevelNameProblem(levelName, id: "new", levels: overview.levels) }
        guard let level = level(in: overview) else { return "Choose an access level." }
        return Self.fits(level.rules, requiresAnswer: requiresAnswer) ? nil : Self.needsAnswer
    }

    /// What the library is asked to do. It names the revision of whatever the owner was shown, so a change refuses it.
    func selection(in overview: AccessOverview, newRules: () throws -> [AccessGrantRule]) throws -> AccessAuthorizationSelection {
        if access == .replace, let connection = connection(in: overview) {
            return .replaceConnection(connectionId: connection.id, expectedGrantRevision: connection.grant.revision)
        }
        if let level = level(in: overview) {
            return .newConnection(name: trimmed(name), level: .existing(levelId: level.id, expectedLevelRevision: level.revision))
        }
        return try .newConnection(name: trimmed(name), level: .new(name: trimmed(levelName), rules: newRules()))
    }

    private func trimmed(_ text: String) -> String {
        text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static let changed = "This request changed while you were reading it. Look at it again before you decide."

    /// Whether the library refused because what the owner was shown is no longer so.
    static func isStale(_ error: Error) -> Bool {
        ["stale-revision", "stale-level-revision", "stale-grant-revision", "inactive-grant", "not-found"].contains(code(error) ?? "")
    }

    /// The library's refusal in plain words, where it is about this choice.
    static func refusal(_ error: Error) -> String? {
        if isStale(error) { return changed }
        return code(error) == "level-name-taken" ? "An access level already uses this name. Choose another." : nil
    }

    private static func code(_ error: Error) -> String? {
        (error as? GatewayClient.Error).flatMap { $0.gatewayCode ?? $0.gatewayMessage }
    }
}

/// The choice of a connection, an access level or new permissions, and what the chosen one may do.
struct DesktopConnectionChoiceForm: View {
    @Binding var choice: DesktopConnectionChoice
    let requiresAnswer: Bool
    let overview: AccessOverview
    @Environment(DesktopStore.self) private var store
    @State private var openedPolicy: AccessPolicyFamilySummary?

    private var connections: [DesktopReplaceableConnection] {
        DesktopReplaceableConnection.all(in: overview)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopSection(title: "What may it do?") {
                DesktopRadioGroup(title: "What may it do?", selection: $choice.access, choices: choices)
                    .accessibilityIdentifier("connection-access")
            }
            if choice.access == .replace {
                DesktopRowGroup {
                    DesktopSettingsRow(title: "It takes over") {
                        Picker("It takes over", selection: $choice.replaced) {
                            if choice.connection(in: overview) == nil { Text("Choose a connection").tag(choice.replaced) }
                            ForEach(connections) { Text("\($0.name) · \($0.use)").tag(String?.some($0.id)) }
                        }
                        .labelsHidden().pickerStyle(.menu).buttonStyle(.borderless).lineLimit(1)
                        .frame(maxWidth: 320, alignment: .trailing)
                        .accessibilityIdentifier("connection-replace")
                    }
                }
                if let connection = choice.connection(in: overview) {
                    terms("It may do what that connection could", rules: connection.grant.rules)
                }
            } else {
                DesktopRowGroup {
                    field("Connection name", text: $choice.name, identifier: "connection-name")
                    if choice.access == .new {
                        DesktopRowSeparator()
                        field("Access level name", text: $choice.levelName, identifier: "connection-level-name")
                    }
                }
                if let level = choice.level(in: overview) { terms(level.name, rules: level.rules) }
            }
        }
        .desktopPage(item: $openedPolicy) { DesktopPrivacyPolicyView(familyId: $0.id, name: $0.name).environment(store) }
    }

    private var choices: [DesktopRadioChoice<DesktopConnectionChoice.Access>] {
        let replace = DesktopRadioChoice(
            value: DesktopConnectionChoice.Access.replace, title: "The same as a connection you already have",
            detail: "For an assistant that is signing in again."
        )
        let levels = overview.levels.sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }.map { level in
            let fits = DesktopConnectionChoice.fits(level.rules, requiresAnswer: requiresAnswer)
            return DesktopRadioChoice(
                value: DesktopConnectionChoice.Access.level(level.id), title: level.name,
                detail: fits ? "Access level · \(DesktopLevelEditor.usage(level))" : DesktopConnectionChoice.needsAnswer,
                available: fits
            )
        }
        let new = DesktopRadioChoice(
            value: DesktopConnectionChoice.Access.new, title: "A new access level", detail: "Choose its permissions here."
        )
        return (connections.isEmpty ? [] : [replace]) + levels + [new]
    }

    private func field(_ title: String, text: Binding<String>, identifier: String) -> some View {
        DesktopSettingsRow(title: title) {
            TextField(title, text: text).desktopField().frame(maxWidth: 280).accessibilityIdentifier(identifier)
        }
    }

    private func terms(_ title: String, rules: [AccessGrantRule]) -> some View {
        let draft = DesktopGrantDraft(rules: rules, fallbackPolicyFamilyId: overview.defaultPolicyFamilyId ?? "")
        let policy = overview.policyFamilies.first { draft.answer?.reviewed == true && $0.id == draft.answer?.policyFamilyId }
        return DesktopSection(title: title) {
            DesktopRowGroup {
                DesktopLevelTerms(draft: draft, overview: overview)
                if let policy {
                    DesktopRowSeparator()
                    Button("Read “\(policy.name)”") { openedPolicy = policy }
                        .buttonStyle(.link).foregroundStyle(DesktopTheme.accent)
                        .padding(DesktopDesignTokens.Space.medium)
                        .accessibilityIdentifier("connection-policy-open")
                }
            }
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("connection-terms")
    }
}

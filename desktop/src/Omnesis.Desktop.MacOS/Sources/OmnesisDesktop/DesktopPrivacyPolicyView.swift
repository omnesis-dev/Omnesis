// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// One privacy policy: who it reviews, its text to edit, and every earlier version, with renaming,
/// copying and deleting — the policy page of the web portal.
struct DesktopPrivacyPolicyView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var model: DesktopPrivacyPolicyModel
    @State private var reviewing = false
    @State private var openedVersion: DesktopPolicyVersion?
    @State private var openedRule: DesktopPolicyRuleOpening?
    @State private var openedSection: DesktopPolicySectionOpening?
    @State private var renaming = false
    @State private var newName = ""
    @State private var copying = false
    @State private var copyName = ""
    @State private var deleting = false
    @State private var readAttempt: UInt64 = 0
    @StateObject private var actions = DesktopActionRunner()

    @MainActor init(familyId: String, name: String, model: DesktopPrivacyPolicyModel? = nil) {
        _model = State(initialValue: model ?? DesktopPrivacyPolicyModel(familyId: familyId, name: name))
    }

    var body: some View {
        DesktopPage(title: model.name, subtitle: subtitle, width: DesktopDesignTokens.Layout.readingWidth) {
            if model.document != nil {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    if model.isDefault { DesktopPolicyDefaultTag() }
                    if actions.isWorking("policy") { DesktopActivityIndicator().controlSize(.small) }
                    DesktopRowMenu(label: "Actions for \(model.name)") { menu }
                        .disabled(actions.isWorking("policy")).accessibilityIdentifier("policy-actions")
                }
            }
        } content: {
            if case let .failed(message) = actions.phase("policy") { DesktopInlineFailure(message: message) }
            if let notice = model.notice { noticeCard(notice) }
            if let failure = model.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { readAttempt &+= 1 }
                    .disabled(store.apiContext == nil)
            } else if !model.loaded {
                DesktopLoadingRows(count: 4)
            } else {
                usedBy
                DesktopPolicyEditorSection(model: model, openRule: { openedRule = $0 }, openSection: { openedSection = $0 }) { reviewing = true }
                DesktopPolicyHistorySection(model: model) { openedVersion = $0 }
            }
        }
        .desktopPage(isPresented: $reviewing) { DesktopPolicyReviewView(model: model).environment(store) }
        .desktopPage(item: $openedRule) { rule in DesktopPolicyRulePage(model: model, label: rule.label).environment(store) }
        .desktopPage(item: $openedSection) { DesktopPolicySectionPage(model: model, opening: $0).environment(store) }
        .desktopPage(item: $openedVersion) { version in DesktopPolicyVersionView(model: model, version: version).environment(store) }
        .alert("Rename \(model.name)", isPresented: $renaming) {
            TextField("Name", text: $newName)
            Button("Save Name") { run { try await model.rename(to: newName, context: $0) } }
                .disabled(DesktopPolicyLimits.validName(newName) == nil || newName.trimmingCharacters(in: .whitespaces) == model.name)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("Renaming keeps this policy’s text, its history and every assistant that uses it.")
        }
        .alert("Make a copy of \(model.name)", isPresented: $copying) {
            TextField("Name", text: $copyName)
            Button("Make a Copy") { run { try await model.copy(as: copyName, context: $0) } }
                .disabled(DesktopPolicyLimits.validName(copyName) == nil)
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("The copy starts from the current version and changes independently. Nothing uses it until you choose it for an assistant.")
        }
        .confirmationDialog("Delete \(model.name)?", isPresented: $deleting, titleVisibility: .visible) {
            Button("Delete Policy", role: .destructive) {
                run {
                    try await model.delete(context: $0)
                    dismiss()
                }
            }
        } message: {
            Text("The policy leaves the library. Its version history and past audit records are kept.")
        }
        .task(id: [store.apiContextEpoch, readAttempt]) {
            guard let context = store.apiContext else { return }
            await model.loadIfNeeded(context: context)
            while !Task.isCancelled, context.isCurrent {
                do { try await Task.sleep(for: .seconds(30)) } catch { return }
                await model.refresh(context: context)
            }
        }
    }

    private var subtitle: String {
        var parts: [String] = []
        if let version = model.currentVersion { parts.append("Version \(version)") }
        if let updated = DesktopFriendlyDate.short(DesktopFriendlyDate.date(milliseconds: model.document?.updatedAt ?? model.family?.updatedAt)) {
            parts.append("saved \(updated)")
        }
        return parts.isEmpty ? "Privacy policy" : "Privacy policy · " + parts.joined(separator: " · ")
    }

    @ViewBuilder private var menu: some View {
        Button("Rename…") { newName = model.name
            renaming = true
        }
        Button("Make a Copy…") { copyName = "\(model.name) copy"
            copying = true
        }
        if model.deletionBlocked() == nil {
            Divider()
            Button("Delete…", role: .destructive) { deleting = true }
        }
    }

    private var usedBy: some View {
        DesktopSection(title: "Used by", footnote: usedByFootnote) {
            if let affected = model.affected() {
                DesktopPolicyAffectedList(affected: affected)
            } else if model.accessFailed {
                DesktopInlineFailure(message: "Omnesis couldn’t read which assistants use this policy.", retryTitle: "Try Again") {
                    store.apiContext?.run { await model.reloadUsage(context: $0) }
                }
            } else {
                DesktopLoadingRows(count: 1)
            }
        }
    }

    private var usedByFootnote: String? {
        guard let affected = model.affected() else { return nil }
        let reach = affected.isEmpty ? nil : "Saving a change applies to all of them at once."
        let deletion = model.deletionBlocked().map { "It can’t be deleted: \($0)" }
        return [reach, deletion].compactMap { $0 }.joined(separator: " ").nilIfEmpty
    }

    private func noticeCard(_ notice: DesktopPolicyNotice) -> some View {
        let kind: DesktopStatusKind = switch notice.kind {
        case .success: .ready
        case .warning: .attention
        case .failure: .failed
        }
        return DesktopStatusCard(kind: kind, title: notice.message).accessibilityIdentifier("policy-notice")
    }

    private func run(_ action: @escaping @MainActor (DesktopAPIContext) async throws -> Void) {
        guard let context = store.apiContext else { return }
        actions.run("policy") { try await action(context) }
    }
}

extension String {
    fileprivate var nilIfEmpty: String? { isEmpty ? nil : self }
}

/// The policy, edited a section at a time or as one text, with the character count and the way to save.
struct DesktopPolicyEditorSection: View {
    let model: DesktopPrivacyPolicyModel
    let openRule: (DesktopPolicyRuleOpening) -> Void
    let openSection: (DesktopPolicySectionOpening) -> Void
    let review: () -> Void
    @State private var asText = false

    var body: some View {
        let policy = PrivacyPolicySections(model.draft)
        let readable = policy.rows != nil
        if readable, !asText {
            DesktopPolicyParts(model: model, policy: policy, openRule: openRule, openSection: openSection)
            footer(readable: true)
        } else {
            DesktopSection(title: "Policy", footnote: "Written in Markdown. Before an answer leaves, the reviewer reads it against this text.") {
                if !readable {
                    Text("Omnesis can’t show this policy section by section, so it is edited as text.")
                        .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                }
                DesktopPolicyTextEditor(text: Binding(get: { model.draft }, set: { text in
                    // Stays on the text being typed, even once it reads as sections.
                    asText = true
                    model.edit(text)
                }), label: "Privacy policy text", identifier: "policy-editor")
                footer(readable: readable)
            }
        }
    }

    private func footer(readable: Bool) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
            Text("\(model.draft.count.formatted()) of \(DesktopPolicyLimits.maxPolicyCharacters.formatted()) characters")
                .font(DesktopDesignTokens.Typography.metadata)
                .foregroundStyle(model.draft.count > DesktopPolicyLimits.maxPolicyCharacters ? DesktopTheme.danger : DesktopTheme.secondary)
                .accessibilityIdentifier("policy-count")
            if let problem = model.draftProblem {
                Text(problem).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.danger)
            }
            Spacer()
            if readable {
                Button(asText ? "Edit by Section" : "Edit as Text") { asText.toggle() }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("policy-editing")
            }
            if model.dirty {
                Button("Discard Changes") { model.discard() }.buttonStyle(DesktopButtonStyle())
                    .accessibilityIdentifier("policy-discard")
                Button("Review and Save", action: review).buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(!model.canSave).accessibilityIdentifier("policy-review")
            }
        }
    }
}

/// Every version of the policy, newest first, each opening to its text and a way to restore it.
struct DesktopPolicyHistorySection: View {
    @Environment(DesktopStore.self) private var store
    let model: DesktopPrivacyPolicyModel
    let open: (DesktopPolicyVersion) -> Void

    var body: some View {
        DesktopSection(title: "Version history", footnote: "Restoring a version adds it as a new version; history is never rewritten.") {
            if let failure = model.historyFailure, model.versions.isEmpty {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") {
                    store.apiContext?.run { await model.reloadHistory(context: $0) }
                }
            } else if model.versions.isEmpty {
                Text("No versions yet.").font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
            } else {
                DesktopRowList(items: model.versions) { version in
                    let current = version.number == model.currentVersion
                    DesktopListRow(
                        title: "Version \(version.number)",
                        detail: Self.detail(version),
                        art: DesktopIdentityArt(symbol: current ? "checkmark.seal.fill" : "clock.arrow.circlepath"),
                        action: current ? nil : { open(version) }
                    ) {
                        if current { DesktopPolicyCurrentTag() }
                    }
                    .accessibilityIdentifier("policy-version-\(version.number)")
                }
                if model.historyNext != nil, let context = store.apiContext {
                    DesktopActionButton(title: "Load Older Versions", workingTitle: "Loading…") {
                        try await model.loadOlderVersions(context: context)
                    }
                    .accessibilityIdentifier("policy-older-versions")
                }
            }
        }
    }

    static func detail(_ version: DesktopPolicyVersion) -> String {
        let saved = DesktopFriendlyDate.short(DesktopFriendlyDate.date(milliseconds: version.createdAt))
        let restored = version.restoredFrom.map { "restored version \($0)" }
        return [version.changeLabel, saved, restored].compactMap { $0 }.joined(separator: " · ")
    }
}

struct DesktopPolicyCurrentTag: View {
    var body: some View {
        Text("Current").font(DesktopDesignTokens.Typography.caption.weight(.semibold))
            .foregroundStyle(DesktopTheme.Words.success)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .background(DesktopTheme.success.opacity(0.12), in: Capsule())
            .accessibilityLabel("Current version")
    }
}

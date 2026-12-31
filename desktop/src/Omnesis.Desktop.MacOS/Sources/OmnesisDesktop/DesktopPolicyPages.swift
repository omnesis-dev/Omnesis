// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import SwiftUI

/// The changes a save would make, line by line, and who they reach, before the policy is saved.
struct DesktopPolicyReviewView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let model: DesktopPrivacyPolicyModel
    @State private var usageRead = false

    var body: some View {
        DesktopPage(title: "Review changes", subtitle: model.name, width: DesktopDesignTokens.Layout.readingWidth) {
            Text("Check what assistants may share in answers. Lines marked + will be added. Lines marked − will be removed.")
                .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
            DesktopPolicyCredentialReview(model: model)
            DesktopPolicyDiffView(before: model.document?.policy ?? "", after: model.draft)
            DesktopSection(title: "Who this changes") {
                if !usageRead {
                    DesktopLoadingRows(count: 1)
                } else if let affected = model.affected(), !model.accessFailed {
                    if !affected.isEmpty {
                        Text("The updated policy applies to these assistants and access levels as soon as you save.")
                            .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                    }
                    DesktopPolicyAffectedList(affected: affected)
                } else {
                    DesktopInlineFailure(message: "Omnesis couldn’t read which assistants use this policy, so it can’t be saved yet.",
                                         retryTitle: "Try Again") { readUsage() }
                }
            }
            if usageRead, !model.accessFailed, model.canSave, let context = store.apiContext {
                HStack {
                    Spacer()
                    DesktopActionButton(title: "Save Policy", workingTitle: "Saving…", primary: true) {
                        try await model.save(context: context)
                        dismiss()
                    }
                    .accessibilityIdentifier("policy-save")
                }
            }
        }
        .task(id: store.apiContextEpoch) {
            guard let context = store.apiContext else { return }
            await model.reloadUsage(context: context)
            usageRead = true
        }
    }

    private func readUsage() {
        guard let context = store.apiContext else { return }
        usageRead = false
        Task {
            await model.reloadUsage(context: context)
            usageRead = true
        }
    }
}

/// One earlier version: its text, what restoring it would change, and the way to restore it.
struct DesktopPolicyVersionView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let model: DesktopPrivacyPolicyModel
    let version: DesktopPolicyVersion
    @State private var detail: DesktopPolicyVersion?
    @State private var failure: String?
    @State private var readAttempt: UInt64 = 0
    @State private var showing = Showing.changes
    @State private var confirming = false
    @StateObject private var actions = DesktopActionRunner()

    enum Showing: String, CaseIterable, Identifiable {
        case changes = "What restoring changes"
        case text = "Full text"
        var id: Self { self }
    }

    init(model: DesktopPrivacyPolicyModel, version: DesktopPolicyVersion, detail: DesktopPolicyVersion? = nil) {
        self.model = model
        self.version = version
        _detail = State(initialValue: detail)
    }

    var body: some View {
        DesktopPage(title: "Version \(version.number)", subtitle: subtitle, width: DesktopDesignTokens.Layout.readingWidth) {
            if detail?.policy != nil, model.document != nil {
                Button("Restore as New Version") { confirming = true }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .disabled(actions.isWorking()).accessibilityIdentifier("policy-restore")
            }
        } content: {
            if case let .failed(message) = actions.phase() { DesktopInlineFailure(message: message) }
            if actions.isWorking() { DesktopStatusCard(kind: .working, title: "Restoring version \(version.number)…") }
            if let failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { readAttempt &+= 1 }
            } else if let text = detail?.policy {
                Picker("Show", selection: $showing) {
                    ForEach(Showing.allCases) { Text($0.rawValue).tag($0) }
                }
                .pickerStyle(.segmented).labelsHidden().fixedSize()
                .accessibilityIdentifier("policy-version-showing")
                switch showing {
                case .changes:
                    Text("Restoring this version makes these changes to the current policy.")
                        .font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
                    DesktopPolicyDiffView(before: model.document?.policy ?? "", after: text, label: "Changes restoring makes")
                case .text:
                    DesktopAnswerText(text: text).font(DesktopDesignTokens.Typography.body).textSelection(.enabled)
                        .padding(DesktopDesignTokens.Space.regular).frame(maxWidth: .infinity, alignment: .leading)
                        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
                        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
                        .accessibilityIdentifier("policy-version-text")
                }
            } else {
                DesktopLoadingRows(count: 5, style: .detail)
            }
        }
        .alert("Restore version \(version.number)?", isPresented: $confirming) {
            Button("Restore as New Version") { restore() }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(model.dirty
                ? "Newer versions stay in the history. Your unsaved changes are discarded and this version becomes the current one."
                : "Newer versions stay in the history. This version is copied into a new current version.")
        }
        .task(id: [store.apiContextEpoch, readAttempt]) {
            guard detail == nil, let context = store.apiContext else { return }
            failure = nil
            do {
                detail = try await DesktopPolicyClient(context: context).version(model.familyId, number: version.number)
            } catch {
                guard !DesktopPlainFailure.isCancellation(error) else { return }
                failure = DesktopPolicyFailure.message(error, fallback: "This version could not be opened.")
            }
        }
    }

    private var subtitle: String {
        let saved = DesktopFriendlyDate.date(milliseconds: version.createdAt)?.formatted(date: .long, time: .shortened)
        let restored = version.restoredFrom.map { "restored version \($0)" }
        return [version.changeLabel, saved, restored].compactMap { $0 }.joined(separator: " · ")
    }

    private func restore() {
        guard let context = store.apiContext else { return }
        actions.run {
            try await model.restore(version, context: context)
            dismiss()
        }
    }
}

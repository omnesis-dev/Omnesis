// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The device of a source whose waiting an answer is about.
struct SourceWaitingTarget: Equatable, Hashable {
    let sourceId: String
    let deviceId: String
}

/// The answers a notice offers about a device that stopped reporting.
@available(iOS 17.0, *)
struct SourceWaitingButtons: View {
    @Environment(AppStore.self) private var store
    let notice: SourceNotice
    let target: SourceWaitingTarget
    var onAnswered: () -> Void = {}
    @State private var sending: SourceWaitingDecision?
    @State private var failure: String?

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: Theme.Spacing.sm) { buttons }
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) { buttons }
            }
            if let failure { GroupedOutcome(text: failure, failed: true) }
        }
    }

    private var buttons: some View {
        ForEach(notice.actions, id: \.self) { decision in
            Button { answer(decision) } label: {
                Text(title(decision))
                    .fixedSize()
                    .opacity(sending == decision ? 0 : 1)
                    .overlay { if sending == decision { ProgressView().controlSize(.small) } }
            }
            // Bordered, so each takes its own tap inside a Form row.
            .buttonStyle(.bordered)
            .tint(Theme.accent)
            .disabled(sending != nil)
            .accessibilityIdentifier("source.waiting.\(decision.rawValue)")
        }
    }

    private func title(_ decision: SourceWaitingDecision) -> String {
        switch decision {
        // A device set aside is not being waited for: waiting starts again.
        case .keepWaiting: notice.kind == "set-aside" ? SourceAdminCopy.waitAgain : SourceAdminCopy.keepWaiting
        case .stopWaiting: SourceAdminCopy.stopWaiting
        }
    }

    private func answer(_ decision: SourceWaitingDecision) {
        guard let admin = store.admin else { return }
        sending = decision
        failure = nil
        Task {
            defer { sending = nil }
            do {
                try await admin.decideWaiting(sourceId: target.sourceId, deviceId: target.deviceId, decision: decision)
                await store.refreshSources()
                onAnswered()
            } catch {
                failure = gatewayActionError(error)
            }
        }
    }
}
#endif

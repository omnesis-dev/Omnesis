// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Everything that waits for the owner, whoever asked: assistants' requests first, then the
/// devices waiting to join.
struct DesktopApprovalsPage: View {
    @Environment(DesktopStore.self) private var store
    @State private var openedAnswer: PrivacyApprovalSummary?
    @State private var openedConnection: AccessPendingRequest?
    @State private var openedWatch: DesktopWatchDecision?
    @State private var openedDevice: DesktopDevicePage?

    var body: some View {
        DesktopPage(title: DesktopStore.Destination.approvals.rawValue) {
            DesktopApprovalsSection(
                title: nil, openedAnswer: $openedAnswer, openedConnection: $openedConnection, openedWatch: $openedWatch
            )
            DesktopWaitingDevices(opened: $openedDevice, showsFailure: false)
            if store.approvals.unchecked {
                DesktopStatusCard(kind: .attention, title: "Some requests could not be checked. Omnesis keeps trying.")
                    .accessibilityIdentifier("approvals-failure")
            } else if store.approvals.count == 0, store.approvals.failure == nil {
                DesktopEmptyState(
                    symbol: "checkmark", title: "Nothing is waiting for you",
                    message: "When an app or a device needs your approval, it shows here."
                ).accessibilityIdentifier("approvals-none")
            }
        }
        .desktopDecidesApprovals(
            answer: $openedAnswer, connection: $openedConnection, watch: $openedWatch, context: store.apiContext
        )
        .desktopDecidesDevices($openedDevice)
    }
}

extension View {
    /// Pushes the page that decides each kind of request an assistant can make, once one is opened.
    func desktopDecidesApprovals(
        answer: Binding<PrivacyApprovalSummary?>,
        connection: Binding<AccessPendingRequest?>,
        watch: Binding<DesktopWatchDecision?>,
        context: DesktopAPIContext?
    ) -> some View {
        modifier(DesktopApprovalDecisions(answer: answer, connection: connection, watch: watch, context: context))
    }
}

private struct DesktopApprovalDecisions: ViewModifier {
    @Environment(DesktopStore.self) private var store
    @Binding var answer: PrivacyApprovalSummary?
    @Binding var connection: AccessPendingRequest?
    @Binding var watch: DesktopWatchDecision?
    let context: DesktopAPIContext?

    func body(content: Content) -> some View {
        content
            .desktopPage(item: $answer) { DesktopHeldAnswerView(approval: $0).environment(store) }
            .desktopPage(item: $connection) { request in
                DesktopConnectAssistantView(
                    kind: DesktopAssistantKind.reported(request.clientName) ?? .other, context: context, waiting: request
                ).environment(store)
            }
            .desktopPage(item: $watch) { decision in
                switch decision {
                case .request(let request): DesktopWatchRequestView(request: request).environment(store)
                case .change(let change): DesktopWatchChangeView(change: change).environment(store)
                }
            }
    }
}

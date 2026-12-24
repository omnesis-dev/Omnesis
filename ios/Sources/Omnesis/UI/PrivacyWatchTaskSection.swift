// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The owner's answers on a task still waiting once its watch request is
/// decided. Render-only, so previews and snapshots show every state.
struct PrivacyWatchTaskActionsState: Equatable {
    /// The answer on its way to the gateway.
    var busy: PrivacyWatchTaskAction?
    /// Why the last answer did not go through.
    var message: String?
}

/// The Claude scheduled task an agent supplied as its watch's destination, on
/// the watch request: its trigger id and the connection allowed to ask about
/// each firing. The task's token never reaches the app. With `actions`, a task
/// still waiting offers the owner's two answers.
@available(iOS 17.0, *)
struct PrivacyWatchTaskSection: View {
    let task: PrivacyWatchTaskDestination
    /// The watch request still waits; approving it confirms the task.
    var requestPending = true
    var actions: PrivacyWatchTaskActionsState?
    var choices: [WatchAskConnection] = []
    var askGrantId: Binding<String?> = .constant(nil)
    var locked = false
    /// Inside a group of a grouped page, which brings the heading and surface.
    var inGroup = false
    var onAction: (PrivacyWatchTaskAction) -> Void = { _ in }
    @State private var confirmingRemoval = false

    var body: some View {
        if inGroup {
            content
        } else {
            FlatSection("Delivers to a Claude scheduled task") {
                content
                    .padding(Theme.Spacing.md)
                    .background(Theme.bgSecondary)
                    .overlay {
                        RoundedRectangle(cornerRadius: Theme.Radius.medium)
                            .stroke(Theme.border, lineWidth: 1)
                    }
                    .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
            }
        }
    }

    private var content: some View {
        let copy = PrivacyWatchTaskCopy(task, requestPending: requestPending, answerable: actions != nil)
        return VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            Text(task.triggerId)
                .font(.system(size: 13, design: .monospaced))
                .foregroundStyle(Theme.textPrimary)
                .textSelection(.enabled)
                .accessibilityIdentifier("privacy-watch-task-trigger")
            Text(copy.explanation)
                .scaledFont(size: 13)
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if !choices.isEmpty, task.awaitingOwner, requestPending || actions != nil {
                Picker("Ask connection", selection: askGrantId) {
                    Text(task.askConnectionName ?? String(localized: "Watch connection")).tag(String?.none)
                    ForEach(choices, id: \.grantId) { choice in
                        Text(choice.name).tag(String?.some(choice.grantId))
                    }
                }
                .pickerStyle(.menu)
                .frame(minHeight: 44)
                .disabled(locked || actions?.busy != nil)
                .accessibilityIdentifier("watch-task-ask-connection")
            } else {
                Text(copy.asker)
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Text(copy.state)
                .scaledFont(size: 12)
                .foregroundStyle(task.awaitingOwner ? Theme.warning : Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            if let actions {
                answers(actions)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func answers(_ actions: PrivacyWatchTaskActionsState) -> some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            if let message = actions.message {
                Label(message, systemImage: "exclamationmark.triangle")
                    .scaledFont(size: 12)
                    .foregroundStyle(Theme.warning)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("privacy-watch-task-error")
            }
            Button {
                onAction(.confirm)
            } label: {
                Group {
                    if actions.busy == .confirm {
                        ProgressView()
                    } else {
                        Text(LocalizedStringKey("Confirm task"))
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.borderedProminent)
            .accessibilityIdentifier("privacy-watch-task-confirm")
            Button(role: .destructive) {
                confirmingRemoval = true
            } label: {
                Group {
                    if actions.busy == .remove {
                        ProgressView()
                    } else {
                        Text(LocalizedStringKey("Remove"))
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier("privacy-watch-task-remove")
        }
        .padding(.top, Theme.Spacing.xs)
        .disabled(actions.busy != nil)
        .confirmationDialog(
            "Remove this Claude task?",
            isPresented: $confirmingRemoval,
            titleVisibility: .visible
        ) {
            Button("Remove task", role: .destructive) { onAction(.remove) }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(LocalizedStringKey("The watch keeps running, but its firings no longer reach this task."))
        }
    }
}

#if DEBUG
@available(iOS 17.0, *)
private struct PrivacyWatchTaskHarness: View {
    let task: PrivacyWatchTaskDestination
    var requestPending = false
    var actions: PrivacyWatchTaskActionsState?

    var body: some View {
        ScrollView {
            PrivacyWatchTaskSection(task: task, requestPending: requestPending, actions: actions)
                .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary)
        .omnesisColorScheme()
    }
}

@available(iOS 17.0, *)
#Preview("Claude task — waiting, request pending") {
    PrivacyWatchTaskHarness(task: PreviewMocks.watchTaskAwaiting, requestPending: true)
}

@available(iOS 17.0, *)
#Preview("Claude task — waiting, portal only") {
    PrivacyWatchTaskHarness(task: PreviewMocks.watchTaskAwaiting)
}

@available(iOS 17.0, *)
#Preview("Claude task — waiting, answerable") {
    PrivacyWatchTaskHarness(task: PreviewMocks.watchTaskAwaiting, actions: PrivacyWatchTaskActionsState())
}

@available(iOS 17.0, *)
#Preview("Claude task — confirming") {
    PrivacyWatchTaskHarness(
        task: PreviewMocks.watchTaskAwaiting,
        actions: PrivacyWatchTaskActionsState(busy: .confirm)
    )
}

@available(iOS 17.0, *)
#Preview("Claude task — failed") {
    PrivacyWatchTaskHarness(task: PreviewMocks.watchTaskAwaiting, actions: PreviewMocks.watchTaskActionFailed)
}

@available(iOS 17.0, *)
#Preview("Claude task — confirmed") {
    PrivacyWatchTaskHarness(task: PreviewMocks.watchTaskConfirmed)
}
#endif
#endif

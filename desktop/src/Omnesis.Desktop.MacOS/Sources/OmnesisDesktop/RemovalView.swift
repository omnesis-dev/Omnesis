// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import ServiceManagement
import SwiftUI

/// Removing Omnesis from this Mac: keep or erase local data, then one button that names the outcome.
/// The runtime reviews the removal first; the person confirms it in a native alert.
struct DesktopRemovalView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var eraseData = false
    @State private var awaitingPlan = false
    @State private var movingApplication = false
    @State private var confirmTrash = false
    @State private var confirmRemoval = false
    @State private var localFailure: String?

    private var joined: Bool { store.state.mode == "joined" }

    private var confirmationMessage: String {
        if joined {
            return eraseData
                ? "This permanently erases local Omnesis data and saved connections from this Mac. Your library on the other computer and your original files stay intact. This Mac stays in your library’s Devices list until you remove it there."
                : "Saved connections and local data stay on this Mac. Your library on the other computer stays intact."
        }
        return eraseData
            ? "This permanently deletes your library on this Mac. Your original files and accounts aren’t touched."
            : "Your library stays on this Mac, so you can set Omnesis up again later."
    }

    var body: some View {
        DesktopPage(
            title: store.removalOutcome.map { $0.finished ? "Omnesis has stopped on this Mac" : "Almost done" } ?? "Remove Omnesis",
            subtitle: store.removalOutcome == nil ? "Omnesis stops on this Mac and no longer opens when you sign in." : nil,
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            if let outcome = store.removalOutcome { finished(outcome) } else { choice }
        }
        .disabled(store.busy || movingApplication)
        .accessibilityIdentifier("removal-content")
        .onAppear {
            if store.state.retirement?.mode == "erase-data", store.state.retirement?.phase != "complete" { eraseData = true }
        }
        .onChange(of: store.removalPlan) {
            // Reviewing clears any earlier plan, so a plan that arrives answers this review; the person
            // confirms it in the alert.
            guard let plan = store.removalPlan else { return }
            awaitingPlan = false
            if plan.canConfirm, plan.mode == (eraseData ? .eraseData : .keepData) { confirmRemoval = true }
            else { localFailure = "Omnesis couldn’t prepare the removal. Try again." }
        }
        .onChange(of: store.failure) { if store.failure != nil { awaitingPlan = false } }
        .confirmationDialog(
            eraseData ? (joined ? "Erase local Omnesis data on this Mac?" : "Erase your library and remove Omnesis?") : "Remove Omnesis from this Mac?",
            isPresented: $confirmRemoval
        ) {
            Button(eraseData ? "Erase and Remove" : "Remove Omnesis", role: .destructive) {
                if let plan = store.removalPlan, plan.mode == (eraseData ? .eraseData : .keepData) { remove(plan) }
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(confirmationMessage)
        }
        .confirmationDialog("Move Omnesis to the Trash?", isPresented: $confirmTrash) {
            Button("Move to Trash and Quit", role: .destructive) {
                guard let outcome = store.removalOutcome, outcome.finished else { return }
                movingApplication = true
                Task {
                    do { try await DesktopApplicationTrash.removeCurrentApplication(after: outcome, startup: store.automaticStartup) }
                    catch {
                        DesktopFailureNotice.record(error.localizedDescription)
                        localFailure = "Omnesis couldn’t move itself to the Trash. Quit, then drag it to the Trash in Finder."
                    }
                    movingApplication = false
                }
            }
        } message: {
            Text("Only the app moves to the Trash. This won’t change any more data.")
        }
    }

    // MARK: Before removal

    /// What the other devices lose, by what happens to the library on this Mac.
    static func homeWarning(erase: Bool) -> String {
        erase
            ? "Your other devices lose it too. Only a backup can bring it back."
            : "Your other devices can’t search or ask until you set Omnesis up again."
    }

    private var choice: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if joined {
                Text("Your library stays on the other computer. Both options affect only this Mac.")
                    .foregroundStyle(DesktopTheme.secondary)
            } else if store.state.mode == "home" {
                DesktopStatusCard(
                    kind: .attention,
                    title: "This Mac keeps your library",
                    message: Self.homeWarning(erase: eraseData)
                )
            }
            DesktopRowGroup {
                option(erase: false, title: joined ? "Keep local data and connections" : "Keep my library",
                       detail: "Set Omnesis up again later and pick up where you left off.")
                DesktopRowSeparator()
                option(erase: true, title: joined ? "Erase local data and connections" : "Erase my library on this Mac",
                       detail: joined ? "Deletes saved connections, local copies and the Omnesis key on this Mac. Original files, app caches and logs stay." :
                           "Deletes this Mac’s library and saved connections. Original files, app caches and logs stay on this Mac.")
                    .accessibilityIdentifier("remove-erase-data")
            }
            if let failure = localFailure ?? store.failure {
                DesktopStatusCard(
                    kind: .failed,
                    title: DesktopFailureNotice.isPlain(failure) ? failure :
                        "Omnesis couldn’t confirm removal. Keep the app and review your choice again."
                )
                    .accessibilityIdentifier("removal-error")
            }
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                if localFailure != nil, localFailure == Self.loginItemFailure {
                    Button("Open Login Items") { SMAppService.openSystemSettingsLoginItems() }.buttonStyle(DesktopButtonStyle())
                }
                Spacer()
                if store.busy || awaitingPlan { DesktopActivityIndicator().controlSize(.small) }
                Button("Cancel") { dismiss() }.buttonStyle(DesktopButtonStyle()).keyboardShortcut(.cancelAction)
                Button(eraseData ? "Erase and Remove…" : "Remove Omnesis…", role: .destructive) { review() }
                    .buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("removal-confirm")
            }
        }
    }

    private func option(erase: Bool, title: String, detail: String) -> some View {
        Button {
            guard eraseData != erase else { return }
            eraseData = erase
            store.removalPlan = nil
        } label: {
            HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                Image(systemName: eraseData == erase ? "largecircle.fill.circle" : "circle")
                    .font(.system(size: 16)).foregroundStyle(eraseData == erase ? DesktopTheme.accent : DesktopTheme.decorative)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(DesktopDesignTokens.Typography.body.weight(.medium))
                        .foregroundStyle(erase && eraseData ? DesktopTheme.danger : DesktopTheme.ink)
                    Text(detail).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(title))
        .accessibilityHint(Text(detail))
        .accessibilityAddTraits(eraseData == erase ? [.isButton, .isSelected] : .isButton)
    }

    // MARK: After removal

    private func finished(_ outcome: DesktopRemovalOutcome) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            DesktopStatusCard(
                kind: outcome.finished ? .ready : .attention,
                title: outcome.title,
                message: outcome.message
            ).accessibilityIdentifier("removal-outcome-message")
            if let localFailure {
                DesktopStatusCard(kind: .failed, title: localFailure).accessibilityIdentifier("removal-error")
            }
            HStack(spacing: DesktopDesignTokens.Space.medium) {
                if movingApplication { DesktopActivityIndicator().controlSize(.small) }
                Spacer()
                Button("Keep the App") { dismiss() }.buttonStyle(DesktopButtonStyle())
                if outcome.finished {
                    Button("Move to Trash and Quit…", role: .destructive) { confirmTrash = true }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                } else {
                    Button("Try Again") { review() }.buttonStyle(DesktopButtonStyle(primary: true))
                }
            }
        }
    }

    private static let loginItemFailure = "Omnesis couldn’t turn off Open at Login. Turn it off in Login Items, then try again."

    private func review() {
        localFailure = nil
        store.failure = nil
        store.removalPlan = nil
        store.removalOutcome = nil
        awaitingPlan = true
        store.command("removePreview", params: ["eraseData": .bool(eraseData)])
    }

    private func remove(_ plan: DesktopRemovalPlan) {
        guard plan.canConfirm, let confirmationId = plan.confirmationId, !store.busy else { return }
        do {
            try store.remove(erase: plan.mode == .eraseData, confirmation: confirmationId)
        } catch {
            DesktopFailureNotice.record(error.localizedDescription)
            localFailure = Self.loginItemFailure
        }
    }
}

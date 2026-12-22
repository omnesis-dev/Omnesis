// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

// MARK: - Privacy

/// Settings › Privacy: where the library lives and which AI services receive information.
struct DesktopPrivacySettingsView: View {
    let context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var overview: ModelsOverview?
    @State private var problem: String?
    @State private var showingPolicies = false

    init(context: DesktopAPIContext?, initialOverview: ModelsOverview? = nil) {
        self.context = context
        _overview = State(initialValue: initialOverview)
    }

    /// Only some assignment kinds carry onHost. Include services for roles that the
    /// Mac cannot edit, too. A configured service may be unavailable or turned off.
    static func services(_ overview: ModelsOverview) -> [(title: String, detail: String, editable: Bool)] {
        let assignments = overview.inference.assignments
        let visible = DesktopAIRolePresentation.visible(overview).map(\.role)
        let roles = visible + assignments.keys.filter { !visible.contains($0) }.sorted()
        return roles.compactMap { role in
            guard let assignment = assignments[role],
                  let display = overview.assignmentDisplays[role], display.configured,
                  !["local", "disabled", "unresolved", "replay"].contains(assignment.kind),
                  assignment.onHost != true else { return nil }
            if assignment.kind == "http", assignment.onHost == nil,
               let key = assignment.backendKey,
               DesktopModelSelection.isOnHost(overview.inference.backends[key]?.url) { return nil }
            let title = overview.capabilities.first { $0.role == role }.map {
                DesktopAIRolePresentation.presentation(for: $0).title
            } ?? "Other AI tasks"
            let provider = DesktopAIProviderCatalog.plainProviderName(display.providerLabel)
            let editable = visible.contains(role)
            if overview.inference.allowRemoteInference == false { return (title, "\(provider) · Remote AI is off", editable) }
            if assignment.available == false { return (title, "\(provider) · Unavailable", editable) }
            return (title, "May send information to \(provider)", editable)
        }
    }

    var body: some View {
        let place = store.state.mode == "home" ? "this Mac" : (store.state.homeName ?? "your library computer")
        DesktopSettingsPane {
            if let problem {
                DesktopStatusCard(kind: .attention, title: "Privacy details aren’t available right now", message: problem)
            } else if let overview {
                let services = Self.services(overview)
                DesktopStatusCard(
                    kind: .ready,
                    title: "Your library is stored on \(place)",
                    message: services.isEmpty
                        ? "No external AI services are listed for your tasks."
                        : "Check which AI services can receive information from your library."
                )
                .accessibilityIdentifier("privacy-summary")
                if !services.isEmpty {
                    DesktopSection(
                        title: "AI services",
                        footnote: "Search works without any AI service."
                    ) {
                        DesktopRowGroup {
                            ForEach(Array(services.enumerated()), id: \.offset) { index, entry in
                                if index > 0 { DesktopRowSeparator() }
                                DesktopSettingsRow(
                                    title: entry.title,
                                    detail: entry.detail,
                                    symbol: "arrow.up.forward.app",
                                    open: entry.editable ? { store.settingsTab = DesktopSettingsTab.ai.rawValue } : nil
                                )
                            }
                        }
                    }
                }
            } else {
                DesktopLoadingRows(count: 3)
            }
            DesktopInstallationReporting(context: context).id(context?.id)
            DesktopSection(title: "Other apps") {
                DesktopRowGroup {
                    DesktopSettingsRow(
                        title: "Assistants",
                        detail: "Choose which assistants may ask Omnesis and what they may see.",
                        symbol: "person.badge.key",
                        open: { store.destination = .assistants }
                    )
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Privacy policies",
                        detail: "Decide what may leave your library in an answer.",
                        symbol: "hand.raised",
                        open: { showingPolicies = true }
                    )
                    DesktopRowSeparator()
                    DesktopSettingsRow(
                        title: "Audit",
                        detail: "See what each assistant asked and what it received.",
                        symbol: "list.bullet.clipboard",
                        open: { store.destination = .audit }
                    )
                }
            }
            Text("The connection service only carries encrypted traffic between your devices; it can’t read your library.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
        }
        .desktopSettingsKeepsCurrent(every: { .seconds(60) }, id: context?.id) { await load() }
        .desktopPage(isPresented: $showingPolicies) { DesktopPrivacyPoliciesView().environment(store) }
    }

    private func load() async {
        guard let context, context.isCurrent else { return }
        do {
            let fresh = try await context.perform { try await $0.admin.modelOverview() }
            guard context.isCurrent else { return }
            overview = fresh
            problem = nil
        } catch is CancellationError {} catch {
            guard context.isCurrent else { return }
            problem = DesktopSettingsError.sentence(error, "Omnesis couldn’t read which services are in use. It will try again shortly.")
        }
    }
}

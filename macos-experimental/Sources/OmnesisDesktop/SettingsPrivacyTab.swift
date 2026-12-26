// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

// MARK: - Privacy

/// Settings › Privacy: installation reporting and disclosure of external AI services.
struct DesktopPrivacySettingsView: View {
    let context: DesktopAPIContext?
    @State private var overview: ModelsOverview?
    @State private var problem: String?

    init(context: DesktopAPIContext?, initialOverview: ModelsOverview? = nil) {
        self.context = context
        _overview = State(initialValue: initialOverview)
    }

    /// Only some assignment kinds carry onHost. Include services for roles that the
    /// Mac cannot edit, too. A configured service may be unavailable or turned off.
    static func services(_ overview: ModelsOverview) -> [(title: String, detail: String)] {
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
            if overview.inference.allowRemoteInference == false { return (title, "\(provider) · Remote AI is off") }
            if assignment.available == false { return (title, "\(provider) · Unavailable") }
            return (title, "May send information to \(provider)")
        }
    }

    var body: some View {
        DesktopSettingsPane {
            DesktopInstallationReporting(context: context).id(context?.id)
            if let problem {
                DesktopStatusCard(kind: .attention, title: "Privacy details aren’t available right now", message: problem)
            } else if let overview {
                let services = Self.services(overview)
                DesktopSection(title: "External AI services", footnote: "Search works without any AI service.") {
                    if services.isEmpty {
                        Text("No external AI services are listed for your tasks.")
                    } else {
                        let groups = Dictionary(grouping: services, by: { $0.detail })
                        let details = groups.keys.sorted()
                        DesktopRowGroup {
                            ForEach(details, id: \.self) { detail in
                                if detail != details.first { DesktopRowSeparator() }
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(detail).font(DesktopDesignTokens.Typography.body.weight(.medium))
                                    Text(groups[detail, default: []].map(\.title).joined(separator: " · "))
                                        .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(DesktopDesignTokens.Space.medium)
                            }
                        }
                    }
                }
                .accessibilityIdentifier("privacy-summary")
            } else {
                DesktopLoadingRows(count: 3)
            }
            Text("The connection service only carries encrypted traffic between your devices; it can’t read your library.")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("privacy-connection")
        }
        .desktopSettingsKeepsCurrent(every: { .seconds(60) }, id: context?.id) { await load() }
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

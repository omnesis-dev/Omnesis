// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The cards about one provider, which sit on the Backends pages among others.
@available(iOS 17.0, *)
struct ModelProviderCardsPreview: View {
    var body: some View {
        ScrollView {
            VStack(spacing: Theme.Spacing.md) {
                CodexRuntimeCard(resource: PreviewMocks.codexRuntime)
                ClaudeCodeCard(status: PreviewMocks.claudeCodeSignedOut)
                EnclaveProofCard(backendKey: "private", resource: PreviewMocks.attestation, evidenceOpen: true)
            }
            .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary)
        .navigationTitle(Text(verbatim: "Backends"))
        .navigationBarTitleDisplayMode(.inline)
    }
}

@available(iOS 17.0, *)
#Preview("Standing instructions, changed elsewhere") {
    NavigationStack {
        StandingInstructionsView(preview: PreviewMocks.instructionsConflict)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Standing instructions, none yet") {
    NavigationStack {
        StandingInstructionsView(preview: PreviewMocks.instructionsNone)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Storage") {
    NavigationStack {
        StorageSettingsView(resource: PreviewMocks.storage())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Storage limit") {
    NavigationStack {
        StorageLimitView(resource: PreviewMocks.storage())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Storage details") {
    NavigationStack {
        StorageMeasurementView(resource: PreviewMocks.storage())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Gateway settings, needing attention") {
    NavigationStack { GatewaySettingsHomeView() }
        .environment(AppStore.preview(statusSnapshot: PreviewMocks.statusNeedingAttention))
}

@available(iOS 17.0, *)
#Preview("Storage, sync paused") {
    NavigationStack {
        StorageSettingsView(resource: PreviewMocks.storage(pressure: "blocked", working: true))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Storage, one source") {
    NavigationStack {
        StorageSourceView(sourceId: "gmail:maya@example.com", resource: PreviewMocks.storage(working: true))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Storage, clean up") {
    NavigationStack {
        StorageCleanupView(resource: PreviewMocks.storage())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Storage, older gateway") {
    NavigationStack {
        StorageSettingsView(resource: PreviewMocks.gatewayMissing())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Gateway update, available") {
    NavigationStack {
        HostUpdateView(model: HostUpdateModel(plan: PreviewMocks.hostUpdatePlan, version: "1.4.0"))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Gateway update, restarting") {
    NavigationStack {
        HostUpdateView(model: HostUpdateModel(
            plan: PreviewMocks.hostUpdatePlan, version: "1.4.0", phase: .updating(target: "1.5.0", reconnecting: true)
        ))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Gateway update, done") {
    NavigationStack {
        HostUpdateView(model: HostUpdateModel(plan: nil, version: "1.5.0", phase: .updated(version: "1.5.0")))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Installation statistics") {
    NavigationStack {
        InstallationStatisticsView(resource: PreviewMocks.gatewayResource(#"{"enabled":true,"configuredEnabled":true}"#))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Search index") {
    NavigationStack {
        SearchIndexView(resource: PreviewMocks.searchIndexWorking)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Sweeps") {
    NavigationStack {
        SweepsView(resource: PreviewMocks.sweeps)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Sweep") {
    NavigationStack {
        SweepDetailView(id: "weekly-review", resource: PreviewMocks.sweeps)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Configuration") {
    NavigationStack {
        ConfigurationView(model: PreviewMocks.configuration())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Configuration, refused") {
    NavigationStack {
        ConfigurationView(model: PreviewMocks.configuration(problem: true))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Connectivity") {
    NavigationStack {
        ConnectivityView(resource: PreviewMocks.connectivity())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("MCP server") {
    NavigationStack {
        McpAddressesView(resource: PreviewMocks.connectivity())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Your own domain") {
    NavigationStack {
        OwnAddressView(resource: PreviewMocks.connectivity(), check: PreviewMocks.addressCheck)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Tailscale on the computer") {
    NavigationStack {
        HostTailscaleView(resource: PreviewMocks.connectivity())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Tailscale device") {
    NavigationStack {
        TailscaleDeviceView(resource: PreviewMocks.connectivity())
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Tailscale device, signing in") {
    NavigationStack {
        TailscaleDeviceView(resource: PreviewMocks.connectivity(device: "needs-sign-in"))
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Model providers") {
    NavigationStack {
        ModelProviderCardsPreview()
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Omnesis account, invite only") {
    NavigationStack {
        OmnesisAccountView(model: OmnesisAccountModel(status: PreviewMocks.cloudRelayInviteOnly), client: nil)
    }
    .environment(AppStore.preview())
}

@available(iOS 17.0, *)
#Preview("Omnesis account, unfinished") {
    NavigationStack {
        OmnesisAccountView(model: OmnesisAccountModel(status: PreviewMocks.cloudRelayUnfinished), client: nil)
    }
    .environment(AppStore.preview())
}
#endif

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// The gateway settings screens, from Settings → Gateway settings.
extension PreviewSnapshotTests {
    private func gatewaySettings(
        _ view: some View,
        _ name: String,
        height: CGFloat = 852,
        status: StatusSnapshot = PreviewMocks.statusSnapshot,
        type: DynamicTypeSize = .large
    ) {
        snapshot(
            NavigationStack { view }.environment(AppStore.preview(statusSnapshot: status)).dynamicTypeSize(type),
            name: "gateway-\(name)",
            size: CGSize(width: 393, height: height),
            ignoresSafeArea: true,
            standardRange: true
        )
    }

    /// One case for all of them, so one filter draws the whole set.
    func testGatewaySettingsScreens() {
        gatewaySettings(GatewaySettingsHomeView(), "hub")
        gatewaySettings(GatewaySettingsHomeView(), "hub-notices", status: PreviewMocks.statusNeedingAttention)
        gatewaySettings(StandingInstructionsView(preview: PreviewMocks.instructionsConflict), "instructions-conflict")
        gatewaySettings(StandingInstructionsView(preview: PreviewMocks.instructionsNone), "instructions-none")
        gatewaySettings(StorageSettingsView(resource: PreviewMocks.storage()), "storage", height: 1500)
        gatewaySettings(StorageSettingsView(resource: PreviewMocks.storage()), "storage-large", height: 2000, type: .accessibility1)
        gatewaySettings(StorageLimitView(resource: PreviewMocks.storage()), "storage-limit")
        gatewaySettings(StorageMeasurementView(resource: PreviewMocks.storage()), "storage-details")
        gatewaySettings(
            StorageSettingsView(resource: PreviewMocks.storage(pressure: "blocked", working: true)),
            "storage-blocked",
            height: 1700
        )
        gatewaySettings(
            StorageSourceView(sourceId: "gmail:maya@example.com", resource: PreviewMocks.storage(working: true)),
            "storage-source",
            height: 1150
        )
        gatewaySettings(StorageCleanupView(resource: PreviewMocks.storage()), "storage-cleanup")
        gatewaySettings(StorageSettingsView(resource: PreviewMocks.gatewayMissing()), "storage-missing")
        gatewaySettings(HostUpdateView(model: HostUpdateModel(plan: PreviewMocks.hostUpdatePlan, version: "1.4.0")), "update-available")
        gatewaySettings(HostUpdateView(model: HostUpdateModel(
            plan: PreviewMocks.hostUpdatePlan, version: "1.4.0", phase: .updating(target: "1.5.0", reconnecting: true)
        )), "update-reconnecting")
        gatewaySettings(
            HostUpdateView(model: HostUpdateModel(plan: nil, version: "1.5.0", phase: .updated(version: "1.5.0"))),
            "update-done"
        )
        gatewaySettings(
            InstallationStatisticsView(resource: PreviewMocks.gatewayResource(#"{"enabled":true,"configuredEnabled":true}"#)),
            "statistics"
        )
        gatewaySettings(SearchIndexView(resource: PreviewMocks.searchIndexWorking), "index")
        gatewaySettings(SweepsView(resource: PreviewMocks.sweeps), "sweeps")
        gatewaySettings(SweepDetailView(id: "weekly-review", resource: PreviewMocks.sweeps), "sweep-detail")
        gatewaySettings(ConfigurationView(model: PreviewMocks.configuration()), "configuration")
        gatewaySettings(ConfigurationView(model: PreviewMocks.configuration(problem: true)), "configuration-refused")
        gatewaySettings(ConnectivityView(resource: PreviewMocks.connectivity()), "connectivity", height: 1100)
        gatewaySettings(McpAddressesView(resource: PreviewMocks.connectivity()), "mcp", height: 1150)
    }

    func testGatewaySettingsTailscaleModelAndAccountScreens() {
        gatewaySettings(OwnAddressView(resource: PreviewMocks.connectivity(), check: PreviewMocks.addressCheck), "own-address")
        gatewaySettings(HostTailscaleView(resource: PreviewMocks.connectivity()), "host-tailscale")
        gatewaySettings(TailscaleDeviceView(resource: PreviewMocks.connectivity()), "tailscale-device", height: 1250)
        gatewaySettings(TailscaleDeviceView(resource: PreviewMocks.connectivity(device: "needs-sign-in")), "tailscale-sign-in")
        gatewaySettings(ModelProviderCardsPreview(), "model-extras", height: 1250)
        gatewaySettings(
            OmnesisAccountView(model: OmnesisAccountModel(status: PreviewMocks.cloudRelayInviteOnly), client: nil),
            "account-invite"
        )
        gatewaySettings(
            OmnesisAccountView(model: OmnesisAccountModel(status: PreviewMocks.cloudRelayUnfinished), client: nil),
            "account-unfinished"
        )
    }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// Looking after paired devices: their build, health, trust in the gateway,
/// notifications and revocation.
extension PreviewSnapshotTests {
    func testDevicesCareList() {
        let model = DeviceCareModel(target: "0.10.0", health: [:])
        let list = NavigationStack {
            DevicesList(
                devices: [DeviceCarePreviewData.behind, DeviceCarePreviewData.updating, DeviceCarePreviewData.tooOld],
                tokensByDevice: [:],
                care: DevicesListCare(model: model)
            )
            .background(Theme.bgPrimary.ignoresSafeArea())
            .navigationTitle("Devices")
            .navigationBarTitleDisplayMode(.inline)
        }
        snapshot(list, name: "devices-care-list")
    }

    private func card(_ device: DeviceRecord, tokens: [TokenRecord] = [], care: DeviceCardCare) -> some View {
        ScrollView {
            DeviceCard(device: device, tokens: tokens, care: care, startExpanded: true)
                .padding(Theme.Spacing.lg)
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
        .environment(AppStore.preview())
    }

    func testDeviceCareCards() {
        let done = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-3600))
        let complete = DeviceDoctorEntry(
            deviceId: "dev-studio", state: .complete, completedAt: done, report: DeviceCarePreviewData.report
        )
        snapshot(card(DeviceCarePreviewData.behind, care: .init(health: complete, canUpdate: true)), name: "device-care-health")
        let notApplicable = DeviceDoctorEntry(
            deviceId: "dev-phone", state: .notApplicable, detail: "Phones have no health checks to run."
        )
        snapshot(card(DeviceCarePreviewData.phone, care: .init(health: notApplicable)), name: "device-care-phone")
        let pending = DeviceDoctorEntry(deviceId: "dev-studio", online: false, state: .pending)
        let managed = DeviceCardCare(health: pending, managedReason: DeviceCareCopy.managedDesktop)
        snapshot(card(DeviceCarePreviewData.failed, care: managed), name: "device-care-managed")
    }

    func testRevokeDeviceSheet() {
        let sheet = RevokeDeviceSheet(
            device: DeviceCarePreviewData.agent, signIn: DeviceCarePreviewData.signIn, onRevoke: { _ in }
        )
        snapshot(sheet, name: "device-care-revoke", size: CGSize(width: 393, height: 480))
    }

    func testPairingSteps() {
        for kind in ["collector", "cli", "portal", "browser"] {
            snapshot(pairingResultPreview(PreviewMocks.pairingAddressPlanAgent, kind: kind), name: "pair-steps-\(kind)")
        }
    }
}

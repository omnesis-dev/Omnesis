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
                devices: [
                    DeviceCarePreviewData.behind, DeviceCarePreviewData.updating, DeviceCarePreviewData.tooOld,
                    DeviceCarePreviewData.device("dev-long", name: "northstar-workshop-build-server-0123456789"),
                ],
                tokensByDevice: [:],
                care: DevicesListCare(model: model)
            )
            .navigationTitle("Devices")
            .navigationBarTitleDisplayMode(.inline)
        }
        snapshot(list, name: "devices-care-list")
    }

    private func page(_ device: DeviceRecord, health: DeviceDoctorEntry?, managed: ManagedInstallation? = nil) -> some View {
        let model = DeviceCareModel(target: "0.10.0", health: health.map { [device.id: $0] } ?? [:])
        return NavigationStack { DevicePage(device: device, care: DevicesListCare(model: model, managed: managed)) }
            .environment(AppStore.preview())
    }

    func testDeviceCarePages() {
        let done = ISO8601DateFormatter().string(from: Date().addingTimeInterval(-3600))
        let behind = DeviceCarePreviewData.behind
        let complete = DeviceDoctorEntry(
            deviceId: behind.id, state: .complete, completedAt: done, report: DeviceCarePreviewData.report
        )
        let size = CGSize(width: 393, height: 1000)
        snapshot(page(behind, health: complete), name: "device-care-health", size: size)
        snapshot(page(behind, health: complete).dynamicTypeSize(.accessibility2), name: "device-care-health-large", size: size)
        let phone = DeviceCarePreviewData.phone
        let notApplicable = DeviceDoctorEntry(
            deviceId: phone.id, state: .notApplicable, detail: "Phones have no health checks to run."
        )
        snapshot(page(phone, health: notApplicable), name: "device-care-phone")
        let failed = DeviceCarePreviewData.failed
        let pending = DeviceDoctorEntry(deviceId: failed.id, online: false, state: .pending)
        snapshot(page(failed, health: pending), name: "device-care-update-failed")
    }

    func testRevokeDeviceSheet() {
        let sheet = RevokeDeviceSheet(
            device: DeviceCarePreviewData.agent, signIn: DeviceCarePreviewData.signIn, onRevoke: { _ in }
        )
        snapshot(sheet, name: "device-care-revoke", size: CGSize(width: 393, height: 620))
    }

    func testPairingSteps() {
        for kind in ["collector", "cli", "portal", "browser"] {
            snapshot(
                NavigationStack {
                    pairingResultPreview(PreviewMocks.pairingAddressPlanAgent, kind: kind)
                        .navigationTitle("Pair a device")
                        .navigationBarTitleDisplayMode(.inline)
                },
                name: "pair-steps-\(kind)"
            )
        }
        for kind in ["collector", "cli", "agent", "integration"] {
            snapshot(
                NavigationStack { pairingResultPreview(PreviewMocks.pairingAddressPlanPinned, kind: kind, expanded: true) },
                name: "pair-steps-pinned-\(kind)",
                size: CGSize(width: 393, height: 1200)
            )
        }
        snapshot(
            NavigationStack { pairingResultPreview(PreviewMocks.pairingAddressPlanNoCommand, kind: "cli") },
            name: "pair-steps-no-address"
        )
    }
}

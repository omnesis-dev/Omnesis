// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation

/// What a source's screen knows about the devices that host it: the paired
/// devices and what the source's type declares, read when the screen opens.
@available(iOS 17.0, *)
@MainActor
@Observable
final class SourceAdminModel {
    private(set) var devices: [DeviceRecord]
    private(set) var descriptor: SerializedDescriptor?
    /// What can be set up; nil until it is read.
    private(set) var catalogue: SourceCatalogue?

    init(devices: [DeviceRecord] = [], descriptor: SerializedDescriptor? = nil, catalogue: SourceCatalogue? = nil) {
        self.devices = devices
        self.descriptor = descriptor
        self.catalogue = catalogue
    }

    /// A half that cannot be read keeps what was known; the screen then offers
    /// less, never something the gateway would refuse.
    func load(sourceType: String, client: AdminClient) async {
        async let devices = try? client.listDevices()
        async let descriptors = try? client.listDescriptors()
        async let catalogue = try? client.catalogue()
        if let devices = await devices { self.devices = devices }
        if let descriptors = await descriptors { descriptor = descriptors.first { $0.typeId == sourceType } }
        if let catalogue = await catalogue { self.catalogue = catalogue }
    }

    /// Whether the type runs on a sign-in that can be renewed.
    func hasSignIn(_ sourceType: String) -> Bool {
        catalogue?.offers.first { $0.id == sourceType }?.hasAuthFlow == true
    }

    var deviceNames: [String: String] {
        Dictionary(devices.map { ($0.id, $0.name) }, uniquingKeysWith: { first, _ in first })
    }

    /// Joins, detaches or hands the source to a device. Returns the line that
    /// says what happened, when the source's own rows do not show it.
    func change(
        _ change: HostChange,
        sourceId: String,
        sourceName: String,
        device: DeviceChoice,
        client: AdminClient
    ) async throws
        -> String? {
        switch change {
        case .join:
            _ = try await client.joinSource(sourceId: sourceId, deviceId: device.id)
        case .detach:
            _ = try await client.detachSourceMember(sourceId: sourceId, deviceId: device.id)
        case .move:
            _ = try await client.patchSource(sourceId: sourceId, deviceId: device.id)
            return SourceAdminCopy.moveDone(source: sourceName, device: device.name)
        }
        return nil
    }
}

@available(iOS 17.0, *)
extension HistoryImportModel.Gateway {
    init(sourceId: String, client: AdminClient) {
        self.init(
            start: { try await client.startHistoryImport(sourceId: sourceId, values: $0).flowId },
            follow: { try await client.followHistoryImport(sourceId: sourceId, flowId: $0, onEvent: $1) },
            cancel: { try await client.cancelHistoryImport(sourceId: sourceId, flowId: $0) }
        )
    }
}

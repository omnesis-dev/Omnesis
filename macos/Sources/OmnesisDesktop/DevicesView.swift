// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

struct DesktopDevicesView: View {
    @Environment(DesktopStore.self) private var store
    @State private var pairingPhone = false
    @State private var repairDevice: DesktopDevice?
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text("Your devices").font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
            Text(
                "Connect your other computers to the same library. Keep your library server running and awake so your devices can connect."
            )
            .foregroundStyle(DesktopTheme.secondary)
            List(store.devices.filter { $0.revokedAt == nil || $0.needsPairing == true }) { device in
                HStack(spacing: DesktopDesignTokens.Space.medium) {
                    Image(systemName: device.kind == "collector" ? "desktopcomputer" : "iphone")
                    VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.xSmall) {
                        Text(device.name).font(DesktopDesignTokens.Typography.body.weight(.medium))
                        if device.needsPairing == true {
                            Text("Needs pairing").foregroundStyle(DesktopTheme.warning)
                            Button("Repair instructions") { repairDevice = device }.font(DesktopDesignTokens.Typography.secondary)
                                .accessibilityLabel("Repair instructions for \(device.name)")
                        } else { Text(device.online == true ? "Connected" : "Not connected").foregroundStyle(DesktopTheme.secondary) }
                    }
                    Spacer()
                }.padding(.vertical, DesktopDesignTokens.Space.small)
            }
            HStack(spacing: DesktopDesignTokens.Space.regular) {
                Link("Connect another computer", destination: URL(string: "https://omnesis.dev/docs/setup#collector")!).desktopTextLink()
                Link("Get the iPhone app", destination: URL(string: "https://omnesis.dev/docs/apps")!).desktopTextLink()
                Link("Get the Android app", destination: URL(string: "https://omnesis.dev/docs/apps")!).desktopTextLink()
                Spacer()
                Button("Connect a phone") { pairingPhone = true }
            }
        }.padding(DesktopDesignTokens.Space.section).navigationTitle("Devices")
            .alert(
                "Repair this device",
                isPresented: Binding(get: { repairDevice != nil }, set: { if !$0 { repairDevice = nil } }),
                presenting: repairDevice
            ) { _ in
                Button("Open the web portal") { store.openPortal()
                    repairDevice = nil
                }
                Button("Cancel", role: .cancel) { repairDevice = nil }
            } message: { device in
                Text(
                    "In the web portal, choose Settings → Devices. Open the actions for \(device.name) and choose Repair device. Use its repair code on that device to preserve its existing sources."
                )
            }
            .desktopPage(isPresented: $pairingPhone) {
                DesktopPhonePairingView(context: store.apiContext).environment(store).id(store.apiContextEpoch)
            }
            .toolbar { Button("Refresh", systemImage: "arrow.clockwise") { Task { await store.refresh() } }.help("Refresh devices") }
    }
}

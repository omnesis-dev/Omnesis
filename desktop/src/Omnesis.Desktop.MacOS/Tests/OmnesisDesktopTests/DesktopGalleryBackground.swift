// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Foundation
@testable import OmnesisDesktop

/// The app while no library is open, for `DesktopGallery`: what the background service on this Mac last said, and
/// what it asks. Nothing is started, opened in a browser or signed in to.
@MainActor
final class DesktopGalleryBackground {
    let store: DesktopStore
    private let bridge: RuntimeBridge

    /// - Parameters:
    ///   - state: the service's state as it sends it; nil when it has not said anything yet.
    ///   - setUp: whether setup has finished on this Mac before.
    init(_ state: String? = nil, setUp: Bool = false, bridge: RuntimeBridge? = nil) throws {
        let bridge = bridge ?? RuntimeBridge()
        self.bridge = bridge
        let memory = DesktopSetupMemory(defaults: nil)
        if setUp { memory.markCompleted() }
        store = DesktopStore(
            startRuntime: false,
            runtimeBridge: bridge,
            automaticStartup: DesktopAutomaticStartup(read: { .enabled }, register: {}, unregister: {}),
            serverPower: DesktopMacServerPowerFlow(probe: { DesktopMacServerPowerObservation(status: .ready) }),
            nativeOwnerVerified: true,
            monitorPrerequisites: false,
            setupMemory: memory
        )
        store.openURL = { _ in true }
        store.openAccountPage = { _ in }
        store.closeAccountPage = {}
        if let state { try says(state) }
    }

    /// The scene of a state alone.
    static func scene(_ state: String, setUp: Bool = false) throws -> DesktopGallery.Scene {
        try DesktopGallery.Scene(store: DesktopGalleryBackground(state, setUp: setUp).store)
    }

    var scene: DesktopGallery.Scene {
        DesktopGallery.Scene(store: store)
    }

    /// The service reports its state.
    func says(_ state: String) throws {
        try send(#"{"version":1,"event":"state","state":\#(state)}"#)
    }

    /// The service asks a question or reports the progress of what it does.
    func asks(_ interaction: String) throws {
        try send(#"{"version":1,"event":"interaction","interaction":\#(interaction)}"#)
    }

    private func send(_ envelope: String) throws {
        try bridge.onEnvelope?(JSONDecoder().decode(BridgeEnvelope.self, from: Data(envelope.utf8)))
    }
}

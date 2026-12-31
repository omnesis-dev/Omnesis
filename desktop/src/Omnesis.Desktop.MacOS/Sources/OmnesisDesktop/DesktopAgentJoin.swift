// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Observation
import SwiftUI

/// Notices the agent that joined with the code of a page that connects OpenClaw or Hermes. The library does not say
/// which code an agent used, so it is one that was not there before the page made its code.
@MainActor @Observable
final class DesktopAgentJoin {
    private(set) var joined: DesktopDevice?
    /// The agents the library had before the code; nil until a read succeeds.
    private var before: Set<String>?
    private var context: DesktopAPIContext?

    /// Reads who is there already. Called before a code is made, and does nothing for the next code of the same page.
    func begin(_ context: DesktopAPIContext) async {
        if self.context !== context {
            self.context = context
            before = nil
            joined = nil
        }
        guard before == nil else { return }
        await refresh()
    }

    func refresh() async {
        guard joined == nil, let context, context.isCurrent,
              let devices = try? await context.perform({ try await $0.devices() }),
              self.context === context, !Task.isCancelled else { return }
        let agents = devices.filter { $0.kind == "agent" && $0.revokedAt == nil }
        if let before { joined = agents.first { !before.contains($0.id) } } else { before = Set(agents.map(\.id)) }
    }

    /// Looks again until an agent joined or the page is left.
    func observe(_ context: DesktopAPIContext, interval: Duration = .seconds(3)) async {
        while joined == nil, context.isCurrent, !Task.isCancelled {
            do { try await Task.sleep(for: interval) } catch { return }
            await refresh()
        }
    }
}

/// What the page that connects OpenClaw or Hermes says once it joined.
struct DesktopAgentJoinedView: View {
    @Environment(\.dismiss) private var dismiss
    let agent: DesktopDevice

    var body: some View {
        DesktopStatusCard(
            kind: .ready, title: "\(agent.name) is connected", message: "Its access level says what it may use from your library."
        ).accessibilityIdentifier("assistant-connection-status")
        HStack {
            Spacer()
            Button("Done") { dismiss() }.buttonStyle(DesktopButtonStyle(primary: true)).keyboardShortcut(.defaultAction)
                .accessibilityIdentifier("connect-done")
        }
    }
}

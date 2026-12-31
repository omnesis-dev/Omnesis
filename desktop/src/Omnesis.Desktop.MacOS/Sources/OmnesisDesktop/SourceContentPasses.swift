// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import DesktopCore
import Omnesis
import SwiftUI

/// What a source's page knows of the readings of its pictures or PDFs alone.
@MainActor @Observable
final class DesktopContentPassesModel {
    private(set) var source: SourceRecord?

    /// Those under way, and those that stopped early.
    var open: [SourceContentPass] {
        source?.contentPasses.filter(\.isOpen) ?? []
    }

    /// Nothing announces how far a reading gets. What cannot be read keeps what was last read.
    func follow(_ sourceId: String, in store: DesktopStore) async {
        while !Task.isCancelled {
            await refresh(sourceId, in: store)
            let moving = open.contains { $0.state.underway }
            do { try await Task.sleep(for: .seconds(moving ? 5 : 30)) } catch { return }
        }
    }

    func refresh(_ sourceId: String, in store: DesktopStore) async {
        guard let context = store.apiContext,
              let sources = try? await context.perform({ try await $0.admin.listSources() }) else { return }
        source = sources.first { $0.id == sourceId }
    }
}

/// The readings of a source's pictures or PDFs alone that are under way, each with its Stop, and those that
/// stopped early, each with a second try.
struct DesktopSourceContentPasses: View {
    @Environment(DesktopStore.self) private var store
    let sourceId: String
    let name: String
    let model: DesktopContentPassesModel
    @StateObject private var runner = DesktopActionRunner()

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            ForEach(model.open, id: \.content, content: card)
        }
    }

    private func card(_ pass: SourceContentPass) -> some View {
        let paused = model.source?.enabled == false
        let key = pass.content.rawValue
        let failure: String? = if case .failed(let message) = runner.phase(key) { message } else { nil }
        return DesktopStatusCard(
            kind: pass.state == .failed ? .failed : paused ? .paused : .working,
            title: pass.title,
            message: (pass.lines(paused: paused) + [failure].compactMap(\.self)).joined(separator: "\n")
        ) {
            if let title = pass.buttonTitle {
                Button(title.asButtonTitle) { press(pass) }
                    .buttonStyle(DesktopButtonStyle()).disabled(runner.isWorking(key))
                    .accessibilityLabel(pass.buttonLabel(source: name))
                    .accessibilityIdentifier("source-settings-reading-\(key)-\(pass.canStop ? "stop" : "retry")")
            }
        }
        .accessibilityIdentifier("source-settings-reading-\(key)")
    }

    private func press(_ pass: SourceContentPass) {
        guard let context = store.apiContext else { return }
        runner.run(pass.content.rawValue) {
            do {
                try await context.perform { api in
                    if pass.canStop {
                        try await api.admin.stopContentPass(sourceId: sourceId, content: pass.content)
                    } else {
                        _ = try await api.admin.resyncSource(sourceId: sourceId, content: pass.content)
                    }
                }
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                throw DesktopAPIError.message(DesktopSettingsError.sentence(error, "Omnesis couldn’t do this for \(name). Try again."))
            }
            await model.refresh(sourceId, in: store)
        }
    }
}

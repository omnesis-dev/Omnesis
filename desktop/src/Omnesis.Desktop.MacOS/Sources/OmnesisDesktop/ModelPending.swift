// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// The work waiting for a model, on its page: how much, how far it has got where there is a total, and why it
/// stands still.
struct DesktopModelPendingCard<Actions: View>: View {
    let pending: ModelPending
    /// What the page says of a model that stopped, which the waiting work then stands under.
    var problem: (title: String, reason: String)?
    /// Whether `problem` says that the work goes on by itself.
    var saysItContinues = false
    /// What else there is to say about this kind of work.
    var notes: String?
    @ViewBuilder var actions: () -> Actions

    private var kind: DesktopStatusKind {
        if problem != nil { return .attention }
        return switch pending.state {
        case .off: .off
        case .idle: .ready
        case .working: .working
        case .paused: .attention
        }
    }

    private var message: String? {
        let waiting = problem == nil ? pending.progress : [pending.headline, pending.progress].compactMap(\.self).joined(separator: " · ")
        let lines = [problem?.reason, waiting, saysItContinues ? nil : pending.pausedNote, pending.countNote, notes].compactMap(\.self)
        return lines.isEmpty ? nil : lines.joined(separator: "\n")
    }

    var body: some View {
        if let headline = pending.headline {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                DesktopStatusCard(kind: kind, title: problem?.title ?? headline, message: message, actions: actions)
                    .accessibilityIdentifier("model-pending")
                if let fraction = pending.fraction {
                    ProgressView(value: fraction)
                        .tint(pending.state == .paused ? DesktopTheme.warning : DesktopTheme.accent)
                        .accessibilityLabel(headline)
                        .accessibilityValue(pending.progress ?? "")
                }
            }
        }
    }
}

extension DesktopModelPendingCard where Actions == EmptyView {
    init(pending: ModelPending, problem: (title: String, reason: String)? = nil, saysItContinues: Bool = false, notes: String? = nil) {
        self.init(pending: pending, problem: problem, saysItContinues: saysItContinues, notes: notes, actions: { EmptyView() })
    }
}

extension View {
    /// Keeps the work waiting for each model current while this page shows, from a library that reports it.
    func desktopKeepsModelPendingCurrent(_ model: DesktopAISettingsModel) -> some View {
        modifier(DesktopModelPendingUpdates(model: model))
    }
}

private struct DesktopModelPendingUpdates: ViewModifier {
    private struct Lifetime: Equatable {
        let context: UInt64?
        let supported: Bool
    }

    let model: DesktopAISettingsModel
    @Environment(DesktopStore.self) private var store

    func body(content: Content) -> some View {
        let capabilities = store.approvals.features.capabilities
        let pictures = ModelPendingFeed.PictureStates(search: model.imageSearch?.status, descriptions: model.imageDescriptions)
        content.task(id: Lifetime(context: model.context?.id, supported: capabilities?.supportsModelPending == true)) {
            let context = model.context
            await model.pending.follow(source: context.map(ObjectIdentifier.init), capabilities: capabilities) {
                guard let context else { return [] }
                return try await context.perform { try await $0.admin.modelPending() }
            }
        }
        .task(id: pictures) { await model.pending.note(pictures) }
    }
}

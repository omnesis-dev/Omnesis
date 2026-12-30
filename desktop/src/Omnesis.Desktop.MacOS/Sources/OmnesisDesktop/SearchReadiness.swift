// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// Why search may miss items that use other words, and what to do about it.
struct DesktopSearchReadiness: Equatable {
    enum State: Equatable {
        /// What finds items by meaning is loading; `progress` from 0 to 1 once the library reports it.
        case starting(progress: Double?)
        case failed
        case noModel
    }

    let state: State
    /// What the library reported, in its own words.
    let reason: String?

    /// Nil once search finds items by meaning, and from a library that does not say.
    init?(_ indexer: IndexerReadiness?) {
        guard let status = indexer?.status, status != "ready" else { return nil }
        state = switch status {
        case "spawning", "loading-model": .starting(progress: indexer?.progress.map { min(max($0, 0), 1) })
        case "failed": .failed
        default: .noModel
        }
        reason = indexer?.reason.flatMap { $0.isEmpty ? nil : $0 }
    }

    var title: String {
        if case .starting = state { return "Search is still starting" }
        return "Search only finds your exact words"
    }

    var message: String {
        switch state {
        case .starting: "For now it only finds items that contain your exact words."
        case .failed: "Finding items by meaning could not start. Restarting Omnesis usually fixes this."
        case .noModel: "Choose a search model to also find items by meaning."
        }
    }

    private struct Answer: Decodable { let indexer: IndexerReadiness? }

    /// Reports how search stands until it finds items by meaning, or the page goes away.
    @MainActor
    static func follow(
        _ context: DesktopAPIContext, every interval: Duration = .seconds(4), update: (DesktopSearchReadiness?) -> Void
    ) async {
        while !Task.isCancelled, context.isCurrent {
            do {
                let answer: Answer = try await context.request("GET", "search/readiness")
                let readiness = DesktopSearchReadiness(answer.indexer)
                update(readiness)
                if readiness == nil { return }
            } catch DesktopAPIError.refusal(let status, _, _) where status == 403 || status == 404 {
                // A library that does not say, or not to this Mac.
                return
            } catch {
                // Searching says for itself when it does not work.
            }
            guard await (try? Task.sleep(for: interval)) != nil else { return }
        }
    }
}

struct DesktopSearchReadinessCard: View {
    @Environment(DesktopStore.self) private var store
    let readiness: DesktopSearchReadiness

    private var kind: DesktopStatusKind {
        switch readiness.state {
        case .starting: .working
        case .failed: .attention
        case .noModel: .off
        }
    }

    private var progress: DesktopStatusProgress? {
        guard case .starting(let fraction?) = readiness.state else { return nil }
        return DesktopStatusProgress(fraction: fraction)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            DesktopStatusCard(kind: kind, title: readiness.title, message: readiness.message, progress: progress) {
                if readiness.state == .noModel {
                    Button("Choose a Model") { store.openSettings("ai") }.buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("search-choose-model")
                }
            }
            .accessibilityIdentifier("search-readiness")
            if let reason = readiness.reason {
                DisclosureGroup("Technical details") {
                    Text(reason).font(DesktopDesignTokens.Typography.secondary.monospaced()).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
        }
    }
}

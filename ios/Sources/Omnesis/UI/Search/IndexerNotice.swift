// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Why search is running on keywords alone, when it is.
enum IndexerNotice: Equatable {
    /// The embedding model is still loading; `percent` is nil until the gateway reports progress.
    case warming(percent: Int?, stage: String?, message: String?)
    case failed(reason: String?)
    /// No embedding model serves search yet. `keywordOnly` when keyword indexing is running without one.
    case needsModel(keywordOnly: Bool, diagnostic: String?)
    case disabled(reason: String?)

    private static let keywordSuffix = "; keyword indexing active"
    /// The reason a gateway gives when the owner turned the embedder off, which the title already says.
    private static let assignmentDisabled = "Embedder assignment disabled"

    /// Nil when search is whole, and for a gateway that reports no state or one this build does not know.
    init?(_ indexer: IndexerReadiness?) {
        guard let indexer else { return nil }
        let reason = indexer.reason?.nilIfBlank
        if indexer.isStarting {
            self = .warming(
                percent: indexer.progress.map { Int(min(max($0, 0), 1) * 100) },
                stage: indexer.stage?.nilIfBlank,
                message: indexer.message?.nilIfBlank
            )
        } else if indexer.status == "failed" {
            self = .failed(reason: reason)
        } else if indexer.status == "disabled" {
            let keywordOnly = indexer.keywordIndexingActive == true
            let missingModel = reason?.range(of: "model not found", options: .caseInsensitive) != nil
            guard keywordOnly || missingModel else {
                self = .disabled(reason: reason)
                return
            }
            var diagnostic = reason
            if let text = reason, text.hasSuffix(Self.keywordSuffix) {
                diagnostic = String(text.dropLast(Self.keywordSuffix.count)).nilIfBlank
            }
            self = .needsModel(
                keywordOnly: keywordOnly,
                diagnostic: diagnostic == Self.assignmentDisabled ? nil : diagnostic
            )
        } else {
            return nil
        }
    }
}

extension IndexerReadiness {
    /// Whether the indexer is on its way up, which is when its state is worth asking for again.
    var isStarting: Bool {
        status == "spawning" || status == "loading-model"
    }
}

/// Reads the indexer's state, and keeps reading while it is starting. Returns
/// once it has settled, or at once for a gateway that has no such route.
func watchIndexer(
    read: () async throws -> IndexerReadiness?,
    sleep: (Duration) async throws -> Void = { try await Task.sleep(for: $0) },
    update: (IndexerReadiness?) -> Void
) async {
    while !Task.isCancelled {
        var wait = Duration.seconds(3)
        do {
            let indexer = try await read()
            update(indexer)
            guard indexer?.isStarting == true else { return }
        } catch GatewayClient.Error.notFound {
            return update(nil)
        } catch GatewayClient.Error.forbidden {
            return update(nil)
        } catch {
            wait = .seconds(5)
        }
        guard await (try? sleep(wait)) != nil else { return }
    }
}

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

@available(iOS 17.0, *)
struct IndexerNoticeCard: View {
    @Environment(\.openModelSettings) private var openModelSettings
    let notice: IndexerNotice
    @State private var showsDetails = false

    private var tone: Color {
        switch notice {
        case .warming: Theme.warning
        case .failed, .disabled: Theme.danger
        case .needsModel: Theme.border
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            switch notice {
            case .warming(let percent, let stage, let message): warming(percent: percent, stage: stage, message: message)
            case .failed(let reason): failed(reason: reason)
            case .needsModel(let keywordOnly, let diagnostic): needsModel(keywordOnly: keywordOnly, diagnostic: diagnostic)
            case .disabled(let reason):
                lines(
                    String(localized: "Indexer disabled"),
                    String(localized: "Indexing and vector search are unavailable.")
                )
                diagnosticText(reason)
            }
        }
        .padding(Theme.Spacing.md)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary)
        .overlay(RoundedRectangle(cornerRadius: Theme.Radius.medium).stroke(tone, lineWidth: 1))
        .clipShape(RoundedRectangle(cornerRadius: Theme.Radius.medium))
        .accessibilityIdentifier("search.indexer")
    }

    @ViewBuilder
    private func warming(percent: Int?, stage: String?, message: String?) -> some View {
        lines(
            String(localized: "Embedder warming up"),
            String(
                // swiftlint:disable:next line_length
                localized: "The indexer worker is still loading the embedding model. Vector search isn't available yet, so results come from keyword matching alone for now."
            )
        )
        if let percent { ProgressView(value: Double(percent), total: 100).tint(Theme.accent) }
        let parts = [stage.map(stageLabel), percent.map { "\($0)%" }, message].compactMap(\.self)
        if !parts.isEmpty {
            Text(parts.joined(separator: " · "))
                .scaledFont(size: 12)
                .foregroundStyle(Theme.textMuted)
        }
    }

    @ViewBuilder
    private func failed(reason: String?) -> some View {
        lines(
            String(localized: "Indexer worker failed to start"),
            String(localized: "Vector search is unavailable. Results come from keyword matching alone.")
        )
        diagnosticText(reason)
        let folder = "~/.config/omnesis/"
        Text(String(localized: "Restart the gateway. If the error repeats, check \(folder) for the reported DB file."))
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textMuted)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func needsModel(keywordOnly: Bool, diagnostic: String?) -> some View {
        lines(
            keywordOnly ? String(localized: "Keyword-only search") : String(localized: "Embedding model missing"),
            String(localized: "Set up an embedding model to search by meaning as well as by keyword.")
        )
        if let diagnostic {
            if showsDetails {
                diagnosticText(diagnostic)
            } else {
                Button(String(localized: "Technical details")) { showsDetails = true }
                    .scaledFont(size: 13)
                    .foregroundStyle(Theme.textMuted)
                    .frame(minHeight: 32)
            }
        }
        if let openModelSettings {
            Button(String(localized: "Set up an embedding model"), action: openModelSettings)
                .scaledFont(size: 14, weight: .semibold)
                .foregroundStyle(Theme.accent)
                .frame(minHeight: 36)
        }
    }

    @ViewBuilder
    private func lines(_ title: String, _ body: String) -> some View {
        Text(title)
            .scaledFont(size: 15, weight: .semibold)
            .foregroundStyle(Theme.textPrimary)
        Text(body)
            .scaledFont(size: 13)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder
    private func diagnosticText(_ text: String?) -> some View {
        if let text {
            Text(text)
                .scaledFont(size: 12, design: .monospaced)
                .foregroundStyle(Theme.textMuted)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    /// A stage this build has no words for is shown as the gateway named it.
    private func stageLabel(_ stage: String) -> String {
        switch stage {
        case "hnsw-backfill": String(localized: "Loading search index")
        case "loading-model": String(localized: "Loading model weights")
        case "warmup": String(localized: "Warming up")
        case "initial-cycle": String(localized: "Initial indexing")
        default: stage
        }
    }
}
#endif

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

/// What search cannot do right now, in one line. A tap says why and what to do about it.
@available(iOS 17.0, *)
struct IndexerNoticeCard: View {
    @Environment(\.openModelSettings) private var openModelSettings
    let notice: IndexerNotice
    @State var isOpen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation { isOpen.toggle() }
            } label: {
                HStack(spacing: Theme.Spacing.md) {
                    Label {
                        Text(headline).foregroundStyle(Theme.textPrimary)
                    } icon: {
                        Image(systemName: symbol).foregroundStyle(tone)
                    }
                    .font(.subheadline)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    GroupedChevron().rotationEffect(.degrees(isOpen ? 90 : 0))
                }
                .padding(.vertical, Theme.Spacing.md)
                .frame(minHeight: Theme.tapTarget)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(String(localized: isOpen ? "Expanded" : "Collapsed"))
            .accessibilityIdentifier("search.indexer")
            if isOpen {
                VStack(alignment: .leading, spacing: Theme.Spacing.sm) { details }
                    .padding(.bottom, Theme.Spacing.md)
            }
        }
        .padding(.horizontal, Theme.Spacing.lg)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bgSecondary, in: RoundedRectangle(cornerRadius: Theme.Radius.large))
    }

    private var headline: String {
        switch notice {
        case .warming: String(localized: "Search is still getting ready. Results match exact words for now.")
        case .failed: String(localized: "Searching by meaning could not start. Results match exact words only.")
        case .needsModel(keywordOnly: true, _): String(localized: "Results match exact words only.")
        case .needsModel: String(localized: "Search is not set up yet, so new items cannot be found.")
        case .disabled: String(localized: "New items are not being added to search.")
        }
    }

    private var symbol: String {
        switch notice {
        case .warming: "hourglass"
        case .failed, .disabled: "exclamationmark.triangle"
        case .needsModel: "info.circle"
        }
    }

    private var tone: Color {
        switch notice {
        case .warming: Theme.warning
        case .failed, .disabled: Theme.danger
        case .needsModel: Theme.accent
        }
    }

    @ViewBuilder
    private var details: some View {
        switch notice {
        case .warming(let percent, let stage, let message):
            explanation(String(localized: "Omnesis is loading what it needs to search by meaning. You can keep searching meanwhile."))
            if let percent { ProgressView(value: Double(percent), total: 100).tint(Theme.accent) }
            let parts = [stage.map(stageLabel), percent.map { "\($0)%" }, message].compactMap(\.self)
            if !parts.isEmpty {
                Text(parts.joined(separator: " · ")).font(.caption).foregroundStyle(Theme.textSecondary)
            }
        case .failed(let reason):
            explanation(String(localized: "Restart the gateway. If this comes back, the message below says what went wrong."))
            reported(reason)
        case .needsModel(_, let diagnostic):
            explanation(String(localized: "Choose a model for search and Omnesis also finds what you mean, not only the words you type."))
            reported(diagnostic)
            if let openModelSettings {
                Button(String(localized: "Choose a model"), action: openModelSettings)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.accent)
                    .frame(minHeight: Theme.tapTarget)
            }
        case .disabled(let reason):
            explanation(String(localized: "This part of search is turned off, so results match exact words only."))
            reported(reason)
        }
    }

    private func explanation(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(Theme.textSecondary)
            .fixedSize(horizontal: false, vertical: true)
    }

    /// What the gateway reported, in its own words.
    @ViewBuilder
    private func reported(_ text: String?) -> some View {
        if let text {
            Text(text)
                .font(.caption.monospaced())
                .foregroundStyle(Theme.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
    }

    /// A stage this build has no words for is shown as the gateway named it.
    private func stageLabel(_ stage: String) -> String {
        switch stage {
        case "hnsw-backfill": String(localized: "Loading search index")
        case "loading-model": String(localized: "Loading the model")
        case "warmup": String(localized: "Warming up")
        case "initial-cycle": String(localized: "Reading your items for the first time")
        default: stage
        }
    }
}
#endif

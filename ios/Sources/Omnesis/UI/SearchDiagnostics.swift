// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Compact score-component strip rendered below each result row when the
/// gateway returns a `scoreBreakdown`. Mirrors the portal's
/// `ScoreDetails` component — monospace pairs of key=value, separated
/// by hairline spacing, so a glance tells you which dimension lifted
/// this result.
@available(iOS 17.0, *)
struct ScoreBreakdownStrip: View {
    let breakdown: SearchScoreBreakdown

    var body: some View {
        FlowLayout(spacing: 8) {
            if let rank = breakdown.bm25Rank {
                chip(label: "bm25", value: "#\(rank)")
            }
            if let rank = breakdown.vectorRank {
                chip(label: "vec", value: "#\(rank)")
            }
            if let rank = breakdown.temporalRank {
                chip(label: "time", value: "#\(rank)")
            }
            if let rank = breakdown.imageRank {
                chip(label: "image", value: "#\(rank)")
            }
            if let strength = breakdown.imageStrength {
                chip(label: "match strength", value: format(strength, places: 2))
            }
            if let rrf = breakdown.rrfScore {
                chip(label: "rrf", value: format(rrf, places: 4))
            }
            if let bonus = breakdown.rankBonus, bonus != 0 {
                chip(label: "rankBonus", value: format(bonus, places: 3, signed: true))
            }
            if let boost = breakdown.typeBoost, boost != 0 {
                chip(label: "typeBoost", value: format(boost, places: 3, signed: true))
            }
            if let boost = breakdown.relevanceBoost, boost != 0 {
                chip(label: "relBoost", value: format(boost, places: 3, signed: true))
            }
            if let prior = breakdown.sourcePrior, prior != 0 {
                chip(label: "srcPrior", value: format(prior, places: 3, signed: true))
            }
            if let final = breakdown.finalScore {
                chip(label: "final", value: format(final, places: 4), emphasised: true)
            }
        }
    }

    private func chip(label: String, value: String, emphasised: Bool = false) -> some View {
        HStack(spacing: 3) {
            Text(label)
                .foregroundStyle(Theme.textMuted)
            Text(value)
                .foregroundStyle(emphasised ? Theme.accent : Theme.textSecondary)
        }
        .scaledFont(size: 10, design: .monospaced)
    }

    private func format(_ value: Double, places: Int, signed: Bool = false) -> String {
        let sign = signed && value > 0 ? "+" : ""
        return "\(sign)\(String(format: "%.\(places)f", value))"
    }
}

/// "Search pipeline" footer card rendered below the results list. Mirrors
/// the portal's `PipelineDebug` component — query info, model versions,
/// per-stage status + timing, and the verbose `debug` block (model
/// readiness, query length). Always visible after a search
/// returns; there's no toggle.
@available(iOS 17.0, *)
struct SearchPipelineFooter: View {
    let response: SearchResponse

    var body: some View {
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            header
            if let query = response.query {
                section("QUERY") { queryBlock(query: query) }
            }
            if let stages = response.stages {
                section("STAGES") { stagesBlock(stages: stages) }
            }
            if let debug = response.debug {
                section("DEBUG") { debugBlock(debug: debug) }
            }
            footer
        }
        .padding(.top, Theme.Spacing.md)
    }

    private var header: some View {
        HStack(spacing: 6) {
            Image(systemName: "gauge.with.dots.needle.bottom.50percent")
                .font(.system(size: 11))
                .foregroundStyle(Theme.accent)
            Text("SEARCH PIPELINE")
                .scaledFont(size: 10, weight: .semibold)
                .tracking(0.6)
                .foregroundStyle(Theme.textSecondary)
            Spacer()
            if let total = response.timing?.totalMs {
                Text("\(Int(total))ms")
                    .scaledFont(size: 10, weight: .semibold, design: .monospaced)
                    .foregroundStyle(Theme.textSecondary)
            }
        }
    }

    private func section(_ label: String, @ViewBuilder _ body: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label)
                .scaledFont(size: 9, weight: .semibold)
                .tracking(0.5)
                .foregroundStyle(Theme.textMuted)
            body()
        }
    }

    @ViewBuilder
    private func queryBlock(query: SearchResponse.SearchQueryReport) -> some View {
        if let original = query.original, !original.isEmpty {
            kv(label: "original", value: original, mono: true)
        }
        if let effective = query.effectiveText, !effective.isEmpty,
           effective != query.original {
            kv(label: "effective", value: effective, mono: true)
        }
    }

    @ViewBuilder
    private func stagesBlock(stages: SearchResponse.SearchStages) -> some View {
        if let bm25 = stages.bm25 { stageRow(name: "bm25", report: bm25) }
        if let vector = stages.vector { stageRow(name: "vector", report: vector) }
        if let temporal = stages.temporal { stageRow(name: "time", report: temporal) }
        if let image = stages.image { stageRow(name: "image", report: image) }
        if let fusion = stages.fusion { stageRow(name: "fusion", report: fusion) }
        if let boost = stages.boost { stageRow(name: "boost", report: boost) }
        if let refCount = stages.refCount { stageRow(name: "refCount", report: refCount) }
    }

    private func stageRow(name: String, report: SearchResponse.StageReport) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(name)
                    .scaledFont(size: 11, weight: .semibold, design: .monospaced)
                    .foregroundStyle(stageColor(report))
                if let status = report.status, status != "ran" {
                    Text(status)
                        .scaledFont(size: 10, design: .monospaced)
                        .foregroundStyle(Theme.warning)
                }
                Spacer()
                if let ms = report.durationMs {
                    Text("\(Int(ms))ms")
                        .scaledFont(size: 10, design: .monospaced)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            let metrics = stageMetrics(name: name, report: report)
            if !metrics.isEmpty {
                Text(metrics.joined(separator: " · "))
                    .scaledFont(size: 10, design: .monospaced)
                    .foregroundStyle(Theme.textMuted)
                    .padding(.leading, 8)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let reason = report.reason, !reason.isEmpty {
                Text(reason)
                    .scaledFont(size: 10)
                    .foregroundStyle(Theme.textMuted)
                    .padding(.leading, 8)
            }
        }
    }

    private func stageColor(_ report: SearchResponse.StageReport) -> Color {
        switch report.status {
        case "ran": Theme.accent
        case "skipped": Theme.warning
        default: Theme.textSecondary
        }
    }

    /// Metrics for a stage rendered on the wrapped second line, not the
    /// header. `durationMs` is shown on the header instead so the
    /// at-a-glance scan tells you which stage is slow.
    private func stageMetrics(name: String, report: SearchResponse.StageReport) -> [String] {
        var pieces: [String] = []
        if let cands = report.candidates {
            pieces.append("\(cands) cand")
        }
        if name == "fusion" {
            if let method = report.method { pieces.append(method) }
            if let count = report.resultCount { pieces.append("→\(count)") }
            if let rrfK = report.rrfK { pieces.append("k=\(rrfK)") }
        }
        if name == "vector" {
            if let quantization = report.quantization { pieces.append(quantization) }
            if let rescore = report.rescore, rescore { pieces.append("rescore") }
            if let effectiveK = report.effectiveK { pieces.append("k=\(effectiveK)") }
            if let embed = report.embedMs { pieces.append("embed \(Int(embed))ms") }
            if let sql = report.sqlMs { pieces.append("sql \(Int(sql))ms") }
        }
        return pieces
    }

    @ViewBuilder
    private func debugBlock(debug: SearchResponse.SearchDebugInfo) -> some View {
        if let model = debug.modelState {
            if let vec = model.vector {
                kv(label: "vector", value: vec, valueColor: vec == "ready" ? Theme.success : Theme.warning, mono: true)
            }
        }
        if let inputLength = debug.query?.inputLength {
            kv(label: "inputLen", value: "\(inputLength) chars")
        }
        if let embedding = response.models?.embedding {
            kv(label: "embedding", value: embedding, mono: true)
        }
    }

    @ViewBuilder
    private var footer: some View {
        if let timing = response.timing {
            HStack(spacing: 10) {
                if let cands = timing.bm25Candidates {
                    Text("bm25 \(cands)")
                        .scaledFont(size: 10, design: .monospaced)
                        .foregroundStyle(Theme.textMuted)
                }
                if let cands = timing.vectorCandidates {
                    Text("vec \(cands)")
                        .scaledFont(size: 10, design: .monospaced)
                        .foregroundStyle(Theme.textMuted)
                }
                Spacer()
                Text("\(response.results.count) result\(response.results.count == 1 ? "" : "s")")
                    .scaledFont(size: 10, design: .monospaced)
                    .foregroundStyle(Theme.textSecondary)
            }
            .padding(.top, 2)
        }
    }

    private func kv(label: String, value: String, valueColor: Color = Theme.textPrimary, mono: Bool = false) -> some View {
        HStack(alignment: .top, spacing: 6) {
            Text(label)
                .scaledFont(size: 10, design: .monospaced)
                .foregroundStyle(Theme.textMuted)
                .frame(minWidth: 60, alignment: .leading)
            Text(value)
                .scaledFont(size: 10, design: mono ? .monospaced : nil)
                .foregroundStyle(valueColor)
                .textSelection(.enabled)
            Spacer(minLength: 0)
        }
    }
}
#endif

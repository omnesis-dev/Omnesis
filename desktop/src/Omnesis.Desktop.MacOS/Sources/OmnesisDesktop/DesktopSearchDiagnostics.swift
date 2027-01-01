// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import SwiftUI

/// How the library read a search and what each of its stages did: what the web portal shows.
struct DesktopSearchDiagnostics: Equatable {
    struct Line: Equatable, Identifiable {
        let id: String
        let title: String
        let text: String
    }

    let query: [Line]
    let stages: [Line]
    /// How long it took, from a library that says so.
    let summary: String?

    init(_ response: SearchResponse, timeZone: TimeZone = .current) {
        let read = response.query
        let windows = read?.temporal?.windows ?? []
        query = [
            read?.original.map { Line(id: "original", title: "Original", text: "“\($0)”") },
            read?.effectiveText.flatMap { $0.isEmpty ? nil : Line(id: "effective", title: "Effective", text: "“\($0)”") },
            windows.isEmpty ? nil : Line(
                id: "time", title: "Time", text: windows.map { Self.window($0, timeZone: timeZone) }.joined(separator: "; ")
            ),
            Line(id: "filters", title: "Filters", text: Self.filters(read?.parsedFilters)),
        ].compactMap { $0 }

        let timing = response.timing
        let keyword = response.stages?.bm25.map { Self.stage($0) } ?? Self.timed(timing?.bm25Ms, timing?.bm25Candidates)
        let model = response.models?.embedding ?? response.model
        let vector = response.stages?.vector.map { Self.stage($0, model: model) } ?? Self.timed(timing?.vectorMs, timing?.vectorCandidates, model: model)
        let fusion = response.stages?.fusion.flatMap { $0.status == "ran" ? Self.fusion($0) : nil }
        let ran = [
            keyword.map { Line(id: "bm25", title: "BM25", text: $0) },
            vector.map { Line(id: "vector", title: "Vector", text: $0) },
            response.stages?.temporal.map { Line(id: "temporal", title: "Time window", text: Self.stage($0)) },
            response.stages?.image.map { Line(id: "image", title: "Image", text: Self.stage($0)) },
            fusion.map { Line(id: "fusion", title: "Fusion", text: $0) },
        ].compactMap { $0 }
        stages = ran.isEmpty ? [Line(id: "none", title: "None", text: "no stages ran")] : ran

        summary = timing?.totalMs.map { "Took \(Self.milliseconds($0))" }
    }

    /// "BM25: #4 · Vec: #1 · Final: 0.0325": the ranks and scores behind one result.
    static func scores(_ score: SearchScoreBreakdown?) -> String {
        guard let score else { return "" }
        return [
            score.bm25Rank.map { "BM25: #\($0)" },
            score.vectorRank.map { "Vec: #\($0)" },
            score.temporalRank.map { "Time: #\($0)" },
            score.imageRank.map { "Image: #\($0)" },
            score.imageStrength.map { "Match strength: \(decimal($0, 2))" },
            score.rrfScore.map { "RRF: \(decimal($0, 4))" },
            score.rankBonus.map { "Rank bonus: +\(decimal($0, 3))" },
            score.typeBoost.map { "Type: \(decimal($0, 3))x" },
            score.relevanceBoost.map { "Relevance: \(decimal($0, 3))x" },
            score.finalScore.map { "Final: \(decimal($0, 4))" },
        ].compactMap { $0 }.joined(separator: " · ")
    }

    private static func decimal(_ value: Double, _ digits: Int) -> String {
        String(format: "%.\(digits)f", value)
    }

    private static func milliseconds(_ value: Double) -> String {
        "\(value.formatted(.number.precision(.fractionLength(0 ... 1))))ms"
    }

    private static func counted(_ count: Int, _ noun: String) -> String {
        "\(count.formatted()) \(noun)\(count == 1 ? "" : "s")"
    }

    /// A library that reports no stages still says how long the two searches took.
    private static func timed(_ duration: Double?, _ candidates: Int?, model: String? = nil) -> String? {
        guard let duration else { return nil }
        return [model, candidates.map { counted($0, "candidate") }, milliseconds(duration)]
            .compactMap { $0 }.joined(separator: " · ")
    }

    private static func stage(_ report: SearchResponse.StageReport, model: String? = nil) -> String {
        if report.status == "skipped" { return report.reason.map { "skipped — \($0)" } ?? "skipped" }
        let split = [
            report.embedMs.map { "embed=\(milliseconds($0))" },
            report.sqlMs.map { "sql=\(milliseconds($0))" },
        ].compactMap { $0 }
        let parts = [
            model,
            report.candidates.map { counted($0, "candidate") },
            report.durationMs.map(milliseconds),
            report.eventDocuments.map { "\($0.formatted()) about the window" },
            report.ranking == "time" ? "listed by time" : nil,
            split.isEmpty ? nil : "(\(split.joined(separator: ", ")))",
        ].compactMap { $0 }
        return parts.isEmpty ? "ran" : parts.joined(separator: " · ")
    }

    private static func fusion(_ report: SearchResponse.StageReport) -> String {
        let results = counted(report.resultCount ?? 0, "result")
        if report.method == "bm25-only" { return "BM25-only → \(results)" }
        guard report.method == "rrf" else { return results }
        let settings = [
            report.rrfK.map { "k=\($0)" },
            report.bm25Weight.map { "bm25=\($0.formatted())" },
            report.vectorWeight.map { "vector=\($0.formatted())" },
            report.temporalWeight.map { "time=\($0.formatted())" },
            report.imageWeight.map { "image=\($0.formatted())" },
        ].compactMap { $0 }
        return "RRF(\(settings.joined(separator: ", "))) → \(results)"
    }

    /// The filter as the person typed it, from the roles the library read it as.
    private static func person(_ roles: [String]?) -> String {
        guard let roles else { return "with" }
        switch Set(roles) {
        case ["recipient", "attendee"]: return "to"
        case ["sender", "author", "owner"]: return "from"
        default: return "person"
        }
    }

    private static func filters(_ parsed: SearchParsedFilters?) -> String {
        var lines: [String] = []
        lines += (parsed?.documentTypes ?? []).map { "type:\($0)" }
        lines += (parsed?.sourceIds ?? []).map { "source:\($0)" }
        lines += (parsed?.personFilters ?? []).flatMap { filter in filter.refs.map { "\(person(filter.roles)):\($0)" } }
        lines += (parsed?.tags ?? []).map { "tag:\($0)" }
        lines += [parsed?.dateFrom.map { "after:\($0)" }, parsed?.dateTo.map { "before:\($0)" }].compactMap { $0 }
        return lines.isEmpty ? "none" : lines.joined(separator: " · ")
    }

    /// "last week → 2026-09-28 – 2026-10-04": a phrase about time and the days it covers.
    private static func window(_ window: SearchTimeWindow, timeZone: TimeZone) -> String {
        guard let start = DesktopFriendlyDate.parse(window.start), let end = DesktopFriendlyDate.parse(window.endExclusive)
        else { return window.text }
        let day = DateFormatter()
        day.locale = Locale(identifier: "en_US_POSIX")
        day.calendar = Calendar(identifier: .gregorian)
        day.timeZone = timeZone
        day.dateFormat = "yyyy-MM-dd"
        let first = day.string(from: start)
        let last = day.string(from: end.addingTimeInterval(-0.001))
        return "\(window.text) → \(first == last ? first : "\(first) – \(last)")"
    }
}

/// The diagnostics above the results of the search they explain.
struct DesktopSearchDiagnosticsView: View {
    let diagnostics: DesktopSearchDiagnostics

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            group("Query", diagnostics.query).accessibilityIdentifier("search-diagnostics-query")
            group("Stages", diagnostics.stages, detail: diagnostics.summary).accessibilityIdentifier("search-diagnostics-stages")
        }
        .textSelection(.enabled)
    }

    private func group(_ title: String, _ lines: [DesktopSearchDiagnostics.Line], detail: String? = nil) -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.small) {
                Text(title).font(DesktopDesignTokens.Typography.body.weight(.semibold)).accessibilityAddTraits(.isHeader)
                if let detail {
                    Text(detail).font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                }
            }
            DesktopRowList(items: lines) { line in
                HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                    Text(line.title).foregroundStyle(DesktopTheme.secondary).frame(width: 96, alignment: .leading)
                    Text(line.text).foregroundStyle(DesktopTheme.ink).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .font(DesktopDesignTokens.Typography.metadata)
                .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.vertical, 7)
                .accessibilityElement(children: .combine)
            }
        }
        .accessibilityElement(children: .contain)
    }
}

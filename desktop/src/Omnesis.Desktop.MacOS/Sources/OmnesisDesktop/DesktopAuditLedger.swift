// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

struct DesktopAuditModelLine: View {
    let event: PrivacyAuditEventSummary?

    var body: some View {
        let parts = [event?.display.provider, event?.display.model].compactMap { $0 }.filter { !$0.isEmpty }
        if !parts.isEmpty {
            Label(parts.joined(separator: " / "), systemImage: "cpu")
                .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
                .textSelection(.enabled)
        }
    }
}

struct DesktopAuditStep: View {
    let event: PrivacyAuditEventSummary
    var hidePreview = false

    var body: some View {
        let display = event.display
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(display.title.isEmpty ? "Recorded activity" : display.title).fontWeight(.semibold)
                if let status = display.status {
                    DesktopStatusBadge(kind: tone(status.code), label: status.label, compact: true)
                }
            }
            if !hidePreview, let text = display.text, !text.isEmpty {
                if [.externalRequest, .candidateGenerated, .privacyReview, .reductionGenerated, .released].contains(event.kind) {
                    Text(verbatim: text).auditQuote()
                } else {
                    Text(verbatim: text).textSelection(.enabled)
                }
            }
            if let detail = display.detail { Text(verbatim: detail).textSelection(.enabled) }
            DesktopAuditModelLine(event: event)
            ForEach(Array(display.reductions.enumerated()), id: \.offset) { _, reduction in
                Label(reduction, systemImage: "eye.slash")
            }
            if let comparison = event.answerComparison { comparisonView(comparison) }
        }
        .font(DesktopDesignTokens.Typography.secondary)
        .foregroundStyle(DesktopTheme.secondary)
        .fixedSize(horizontal: false, vertical: true)
    }

    private func tone(_ code: PrivacyAuditStatusDisplay.Code) -> DesktopStatusKind {
        switch code {
        case .allowed: .ready
        case .reduced, .held: .attention
        case .blocked: .off
        }
    }

    @ViewBuilder private func comparisonView(_ comparison: PrivacyAnswerComparison) -> some View {
        switch comparison {
        case .identical:
            Text("The released answer matches the draft.")
        case .noDiff:
            Text("No line-by-line comparison is available.")
        case .diff(let lines):
            DisclosureGroup("Compare with draft") {
                VStack(alignment: .leading, spacing: 4) {
                    Text("− Draft only    + Released only").fontWeight(.medium)
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        let marker = line.op == .removed ? "− " : line.op == .added ? "+ " : "  "
                        Text(verbatim: marker + line.text).strikethrough(line.op == .removed)
                            .foregroundStyle(line.op == .removed ? DesktopTheme.danger : line.op == .added ? DesktopTheme.success : DesktopTheme.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).textSelection(.enabled)
            }
        }
    }
}

/// The shared comparison retains a withheld field for the owner to inspect, never as a live link.
struct DesktopAuditCitations: View {
    @Environment(DesktopStore.self) private var store
    let list: PrivacyCitationList

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(list.heading).fontWeight(.semibold)
            if let note = list.note { Text(note) }
            ForEach(Array(list.rows.enumerated()), id: \.offset) { _, row in
                let source = store.sourceIdentity(type: row.sourceType)
                HStack(alignment: .top) {
                    DesktopDocumentIcon(documentId: row.pictureDocumentId, size: 18, pictureSize: 30) {
                        DesktopIdentityIcon(art: source.art, size: 18)
                    }
                    VStack(alignment: .leading, spacing: 3) {
                        field(row.title ?? "Untitled", withheld: row.titleWithheld || row.removed)
                        HStack {
                            Text(source.name).strikethrough(row.removed)
                            if let date = row.date { field(date, withheld: row.dateWithheld || row.removed) }
                        }
                        ForEach(Array(row.links.enumerated()), id: \.offset) { _, link in
                            field(link.text, withheld: link.struck)
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                }
            }
            if let note = list.withheldNote { Text(note) }
        }
        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
        .documentPictures(for: list.rows.compactMap(\.pictureDocumentId))
    }

    private func field(_ value: String, withheld: Bool) -> some View {
        HStack(alignment: .firstTextBaseline) {
            Text(verbatim: value).strikethrough(withheld)
            if withheld { Text("Withheld").foregroundStyle(DesktopTheme.warning).fontWeight(.medium) }
        }
    }
}

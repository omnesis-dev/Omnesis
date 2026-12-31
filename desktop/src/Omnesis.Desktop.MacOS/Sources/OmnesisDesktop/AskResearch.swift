// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

enum AskResearch {
    enum State { case working, done, stopped }

    static func state(_ status: String?) -> State {
        switch status {
        case nil, "running": .working
        case "complete", "completed", "done": .done
        default: .stopped
        }
    }

    static func reference(_ doc: AgentResearchDoc) -> AgentDocRef {
        AgentDocRef(
            documentId: doc.documentId, sourceType: String(doc.sourceId.prefix { $0 != ":" }), sourceId: doc.sourceId, title: doc.title
        )
    }

    /// A researcher's state in plain words.
    static func status(_ status: String?, documents: Int) -> String {
        switch status {
        case "complete", "completed", "done": documents == 1 ? "Done · 1 document" : "Done · \(documents) documents"
        case "failed": "Couldn't finish"
        case "budget_exhausted": "Stopped at its limit"
        case "canceled", "cancelled": "Stopped"
        default: documents == 0 ? "Starting…" : documents == 1 ? "Reading 1 document" : "Reading \(documents) documents"
        }
    }
}

/// Deep Research at work: one panel per researcher, each with the documents it has reached. It folds into
/// the written report when the run ends.
struct AskResearchWorkspace: View {
    @Environment(AskNavigation.self) private var navigation
    let panels: [AgentResearchPanel]

    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.medium) {
            Label("Researching", systemImage: "binoculars").font(DesktopDesignTokens.Typography.secondary.weight(.semibold))
                .foregroundStyle(DesktopTheme.secondary)
            LazyVGrid(
                columns: [GridItem(.adaptive(minimum: 200), spacing: DesktopDesignTokens.Space.medium)],
                alignment: .leading,
                spacing: DesktopDesignTokens.Space.medium
            ) {
                ForEach(panels) { panel in
                    panelView(panel)
                }
            }
        }
        .documentPictures(for: panels.flatMap { $0.docs.suffix(3).map(\.documentId) })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("chat-research")
    }

    private func panelView(_ panel: AgentResearchPanel) -> some View {
        let state = AskResearch.state(panel.status)
        let running = state == .working
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Circle().fill(running ? DesktopTheme.accent : state == .done ? DesktopTheme.success : DesktopTheme.warning)
                    .frame(width: 6, height: 6)
                    .phaseAnimator(running ? [0.35, 1.0] : [1.0]) { dot, value in dot.opacity(value) }
                Text(panel.title.isEmpty ? panel.task : panel.title).font(DesktopDesignTokens.Typography.metadata.weight(.semibold))
                    .lineLimit(2)
            }
            Text(AskResearch.status(panel.status, documents: panel.docs.count)).font(DesktopDesignTokens.Typography.caption)
                .foregroundStyle(DesktopTheme.tertiary)
            VStack(alignment: .leading, spacing: 4) {
                ForEach(panel.docs.suffix(3)) { doc in
                    Button { navigation.document = AskResearch.reference(doc) } label: {
                        HStack(spacing: 6) {
                            DesktopDocumentIcon(documentId: doc.documentId, size: 12, pictureSize: 17) {
                                AskSourceIcon(sourceId: doc.sourceId, size: 12)
                            }
                            Text(doc.title ?? "Document").font(DesktopDesignTokens.Typography.caption)
                                .foregroundStyle(DesktopTheme.secondary).lineLimit(1)
                        }.contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).help("Read this document")
                    .accessibilityIdentifier("chat-research-document-" + doc.documentId)
                }
            }
        }
        .padding(DesktopDesignTokens.Space.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large).strokeBorder(DesktopTheme.border))
    }
}

/// The agent's current plan as a checklist. Items tick off as it works.
struct AskPlanPanel: View {
    let items: [AgentPlanItem]

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            let done = items.filter { $0.status == .done }.count
            Text("Plan · \(done) of \(items.count) done").font(DesktopDesignTokens.Typography.metadata.weight(.semibold))
                .foregroundStyle(DesktopTheme.secondary)
            ForEach(items) { item in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: symbol(item.status)).font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(item.status == .done ? DesktopTheme.success : item.status == .inProgress ? DesktopTheme
                            .accent : DesktopTheme.tertiary)
                    Text(item.label).font(DesktopDesignTokens.Typography.secondary)
                        .foregroundStyle(item.status == .done ? DesktopTheme.tertiary : DesktopTheme.ink)
                        .strikethrough(item.status == .done, color: DesktopTheme.tertiary)
                }
            }
        }
        .padding(DesktopDesignTokens.Space.medium)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesktopTheme.panel, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.large))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("chat-plan")
    }

    private func symbol(_ status: AgentPlanStatus) -> String {
        switch status {
        case .done: "checkmark.circle.fill"
        case .inProgress: "circle.dotted.circle"
        case .pending: "circle"
        }
    }
}

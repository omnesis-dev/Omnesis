// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

// The Audit timeline as the pane lays it out: the pinned decisions, the
// controls, then the merged chronology with its paging footer. Each ledger's
// failure is a banner of its own with a retry, so one broken ledger never
// hides what the others returned.

@available(iOS 17.0, *)
struct AuditTimelineContent<Pinned: View, Requests: View>: View {
    let model: AuditTimelineModel
    @Binding var filter: AuditTimelineFilter
    @State private var choosingAgent = false
    let pinned: Pinned
    let watchRequests: Requests
    let onRetry: (AuditTimelineSource) -> Void

    var body: some View {
        let kind = model.kinds.contains(filter.kind) ? filter.kind : .all
        pinned
        watchRequests
        VStack(alignment: .leading, spacing: Theme.Spacing.sm) {
            controls(kind)
            errorBanners(kind)
            if !model.isLoaded(kind), failedSources(kind).isEmpty {
                LoadingSkeleton(style: .list, label: "Loading audit activity…")
            } else if failedSources(kind).count < model.activeSources(for: kind).count {
                timeline(kind)
            }
        }
    }

    // MARK: Controls

    @ViewBuilder
    private func controls(_ kind: AuditTimelineKind) -> some View {
        if model.kinds.count > 1 {
            Picker("Activity", selection: kindBinding(kind)) {
                ForEach(model.kinds) { option in
                    Text(option.label).tag(option)
                }
            }
            .pickerStyle(.segmented)
        }
        HStack(spacing: Theme.Spacing.sm) {
            agentMenu
            Spacer(minLength: 0)
        }
        if kind == .answer {
            PrivacyFeedFilterBar(
                selection: $filter.outcome,
                exchanges: feed(kind, applyingOutcome: false).compactMap { entry in
                    if case .answer(let exchange) = entry.value { exchange } else { nil }
                }
            )
        }
    }

    private func kindBinding(_ kind: AuditTimelineKind) -> Binding<AuditTimelineKind> {
        Binding(get: { kind }, set: { filter.kind = $0 })
    }

    private var agentMenu: some View {
        let choices = model.agentChoices
        return Button {
            choosingAgent = true
        } label: {
            HStack(spacing: 4) {
                if let choice = choices.first(where: { $0.name == filter.agent }) {
                    AgentLogoMark(clientName: choice.clientName, deviceKind: choice.deviceKind)
                        .id(choice)
                }
                Text(filter.agent ?? "All agents")
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.system(size: 10, weight: .semibold))
                    .accessibilityHidden(true)
            }
            .scaledFont(size: 13, weight: .medium)
            .foregroundStyle(Theme.textSecondary)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .popover(isPresented: $choosingAgent) {
            AuditAgentPicker(choices: choices, selection: $filter.agent)
                .presentationCompactAdaptation(.popover)
        }
        .accessibilityLabel("Agent")
        .accessibilityValue(filter.agent ?? "All agents")
    }

    // MARK: Errors

    private func failedSources(_ kind: AuditTimelineKind) -> [AuditTimelineSource] {
        model.activeSources(for: kind).filter { model.stream($0).error != nil }
    }

    private func errorBanners(_ kind: AuditTimelineKind) -> some View {
        ForEach(failedSources(kind), id: \.self) { source in
            VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                PrivacyBanner(
                    text: "Could not load \(auditTimelineSourceLabel(source)): "
                        + GatewayErrorView.classify(model.stream(source).error).title,
                    tone: .error
                )
                Button("Retry") { onRetry(source) }
                    .scaledFont(size: 13, weight: .semibold)
                    .foregroundStyle(Theme.accent)
                    .frame(minHeight: 44)
            }
        }
    }

    // MARK: Timeline

    /// Pending answers and watch requests are pinned above, so the timeline
    /// is what already happened.
    private func feed(_ kind: AuditTimelineKind, applyingOutcome: Bool = true) -> [AuditTimelineEntry] {
        var narrowing = filter
        narrowing.kind = kind
        if !applyingOutcome { narrowing.outcome = .all }
        let pinned = Set(model.pinnedAnswers.map(\.taskId))
        return model.window(for: kind).entries.filter { entry in
            if let scope = model.scope { return scope.matches(entry) && narrowing.matches(entry) }
            switch entry.value {
            case .answer(let exchange):
                if pinned.contains(exchange.taskId) { return false }
            case .review(let approval):
                if approval.status == "pending" { return false }
            case .direct, .activity:
                break
            }
            return narrowing.matches(entry)
        }
    }

    @ViewBuilder
    private func timeline(_ kind: AuditTimelineKind) -> some View {
        let window = model.window(for: kind)
        let rows = feed(kind)
        if rows.isEmpty {
            PrivacyEmptyState(
                symbol: "shield.lefthalf.filled",
                title: emptyTitle(kind, canLookBack: !window.next.isEmpty),
                detail: window.next.isEmpty
                    ? "Questions, Direct reads and watch activity appear here as agents use Omnesis."
                    : "Load older activity to look further back."
            )
        } else {
            ForEach(auditTimelineDays(rows)) { day in
                AuditTimelineDaySection(day: day, showsKind: kind == .all)
            }
        }
        if !window.next.isEmpty {
            olderButton(kind)
        }
        footnotes(kind, window: window)
    }

    private func emptyTitle(_ kind: AuditTimelineKind, canLookBack: Bool) -> String {
        if model.scope != nil || canLookBack || filter.agent != nil || (kind == .answer && filter.outcome != .all) {
            return "No matching activity loaded"
        }
        switch kind {
        case .direct: return "No Direct reads recorded"
        case .answer: return "Nothing has left this machine"
        case .all, .watches: return "No activity recorded"
        }
    }

    private func olderButton(_ kind: AuditTimelineKind) -> some View {
        let loading = model.window(for: kind).next.contains { model.stream($0).paging.isLoadingMore }
        return Button {
            Task { await model.loadOlder(for: kind) }
        } label: {
            HStack(spacing: Theme.Spacing.sm) {
                if loading { ProgressView().controlSize(.small) }
                Text(loading ? "Loading older activity…" : "Load older activity")
            }
            .scaledFont(size: 13, weight: .semibold)
            .foregroundStyle(Theme.accent)
            .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.plain)
        .disabled(loading)
    }

    @ViewBuilder
    private func footnotes(_ kind: AuditTimelineKind, window: AuditTimelineWindow) -> some View {
        let sources = model.activeSources(for: kind)
        ForEach(window.next, id: \.self) { source in
            if let error = model.stream(source).paging.paginationError {
                PrivacyBanner(text: GatewayErrorView.classify(error).title, tone: .error)
            }
        }
        if sources.contains(.direct), model.stream(.direct).capped, window.boundary > Int64.min {
            footnote(
                "Direct history is limited to its \(AuditTimelineModel.directLimit) most recent sessions. "
                    + "The timeline shows activity newer than \(privacyAbsoluteDate(window.boundary))."
            )
        }
        if sources.contains(where: { model.stream($0).paging.isTruncated }) {
            footnote("Older activity could not be paged completely. Refresh to try again.")
        }
    }

    private func footnote(_ text: String) -> some View {
        Text(text)
            .scaledFont(size: 12)
            .foregroundStyle(Theme.textMuted)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, Theme.Spacing.xs)
    }
}

func auditTimelineSourceLabel(_ source: AuditTimelineSource) -> String {
    switch source {
    case .answer: "answers"
    case .direct: "Direct reads"
    case .reviews: "watch reviews"
    case .watches: "watch activity"
    }
}

/// One local day of the timeline: its heading, then its rows.
@available(iOS 17.0, *)
struct AuditTimelineDaySection: View {
    let day: AuditTimelineDay
    let showsKind: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(day.heading.localizedUppercase)
                .scaledFont(size: 11, weight: .semibold)
                .tracking(0.9)
                .foregroundStyle(Theme.textMuted)
                .padding(.horizontal, Theme.Spacing.xs)
                .padding(.top, Theme.Spacing.sm)
                .padding(.bottom, 7)
                .accessibilityAddTraits(.isHeader)
            Divider().background(Theme.borderLight)
            ForEach(day.entries) { entry in
                AuditTimelineEntryRow(entry: entry, showsKind: showsKind)
                if entry.id != day.entries.last?.id {
                    Divider().background(Theme.borderLight)
                }
            }
        }
    }
}

/// An entry's row, linked to where its detail lives.
@available(iOS 17.0, *)
struct AuditTimelineEntryRow: View {
    let entry: AuditTimelineEntry
    let showsKind: Bool

    var body: some View {
        switch entry.value {
        case .answer(let exchange):
            NavigationLink(value: PrivacyRoute.exchange(conversationId: exchange.conversationId, taskId: exchange.taskId)) {
                PrivacyFeedRow(exchange: exchange, at: entry.at)
            }
            .buttonStyle(.plain)
        case .direct(let session):
            NavigationLink(value: PrivacyRoute.directSession(session.id, session)) {
                DirectAuditSessionRow(session: session, showsKind: showsKind)
            }
            .buttonStyle(.plain)
        case .review(let approval):
            NavigationLink(value: PrivacyRoute.subscriptionApproval(approval.id)) {
                AuditReviewRow(approval: approval)
            }
            .buttonStyle(.plain)
        case .activity(let item):
            if let route = auditActivityRoute(item) {
                NavigationLink(value: route) {
                    AuditActivityRow(item: item)
                }
                .buttonStyle(.plain)
            } else {
                AuditActivityRow(item: item, navigates: false)
            }
        }
    }
}

/// The watch an activity row opens: only one that still exists.
@available(iOS 17.0, *)
func auditActivityRoute(_ item: WatchAgentActivity) -> PrivacyRoute? {
    guard let watch = item.watch else { return nil }
    let label = watch.label?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    return .watch(watchId: watch.watchId, name: label.isEmpty ? watch.condition : label)
}

/// A SwiftUI popover keeps gateway-backed logo views alive while they load.
@available(iOS 17.0, *)
struct AuditAgentPicker: View {
    let choices: [AuditAgentChoice]
    @Binding var selection: String?
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                row(nil)
                ForEach(choices) { choice in row(choice) }
            }
        }
        .frame(width: 284, height: min(CGFloat(choices.count + 1) * 48, 390))
        .background(Theme.bgPrimary)
    }

    private func row(_ choice: AuditAgentChoice?) -> some View {
        let selected = selection == choice?.name
        return Button {
            selection = choice?.name
            dismiss()
        } label: {
            HStack(spacing: Theme.Spacing.sm) {
                if let choice {
                    AgentLogoMark(clientName: choice.clientName, deviceKind: choice.deviceKind, size: 18)
                        .id(choice)
                } else {
                    Image(systemName: "person.2")
                        .frame(width: 18)
                        .accessibilityHidden(true)
                }
                Text(choice?.name ?? "All agents")
                    .scaledFont(size: 15)
                    .lineLimit(2)
                Spacer(minLength: 0)
                if selected {
                    Image(systemName: "checkmark")
                        .foregroundStyle(Theme.accent)
                        .accessibilityHidden(true)
                }
            }
            .foregroundStyle(Theme.textPrimary)
            .padding(.horizontal)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

#if DEBUG
extension AuditAgentPicker {
    static var preview: some View {
        AuditAgentPicker(choices: [
            AuditAgentChoice(name: "Claude Code", clientName: "Claude Code 14", deviceKind: nil),
            AuditAgentChoice(name: "Muse", clientName: "Muse 8", deviceKind: nil),
            AuditAgentChoice(name: "Terminal", clientName: nil, deviceKind: "cli"),
        ], selection: .constant("Muse"))
            .environment(AppStore.preview())
            .omnesisColorScheme()
    }
}

#Preview("Audit agent filter") {
    AuditAgentPicker.preview
}
#endif
#endif

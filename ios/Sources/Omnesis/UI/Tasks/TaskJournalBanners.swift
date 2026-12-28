// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The top of Today when Omnesis has suggestions waiting: one tap opens the
/// Suggested view. Dressed like the home screen's access-request banner —
/// the app's one treatment for "something is waiting for you".
@available(iOS 17.0, *)
struct TaskReviewBanner: View {
    let text: String
    let onReview: () -> Void

    var body: some View {
        Button(action: onReview) {
            HStack(spacing: 10) {
                Image(systemName: "sparkles")
                    .foregroundStyle(Theme.accent)
                    .accessibilityHidden(true)
                Text(text)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text("Review")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.accent)
            }
            .padding(.horizontal, Theme.Spacing.lg)
            .padding(.vertical, 12)
            .frame(minHeight: Theme.tapTarget)
            .background(RoundedRectangle(cornerRadius: Theme.Radius.large).fill(Theme.bgSecondary))
            .overlay(RoundedRectangle(cornerRadius: Theme.Radius.large).stroke(Theme.borderLight, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: Theme.Radius.large))
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(text)
        .accessibilityHint("Opens the Suggested view")
        .accessibilityAddTraits(.isButton)
    }
}

/// A quiet summary for the day. Each event opens live history so that only
/// a change that can still be reversed offers Undo.
@available(iOS 17.0, *)
struct TaskChangeSummary: View {
    let model: TasksModel
    let page: TaskViewState
    @State var expanded = false

    var body: some View {
        DisclosureGroup(isExpanded: $expanded) {
            if page.automaticChangeCount > page.automaticChanges.count {
                Text(String(localized: "Showing the latest \(page.automaticChanges.count) changes"))
                    .font(.caption)
                    .foregroundStyle(Theme.textSecondary)
            }
            ForEach(page.automaticChanges, id: \.event.seq) { change in
                NavigationLink {
                    TaskHistoryView(model: model, taskId: change.id)
                } label: {
                    VStack(alignment: .leading, spacing: Theme.Spacing.xs) {
                        Text(change.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Theme.textPrimary)
                        Text(TaskJournal.eventTitle(change.event))
                            .font(.caption)
                            .foregroundStyle(Theme.textSecondary)
                        if !change.event.note.isEmpty {
                            Text(change.event.note)
                                .font(.subheadline)
                                .foregroundStyle(Theme.textSecondary)
                        }
                        Text(String(localized: "History"))
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(Theme.accent)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .padding(.vertical, Theme.Spacing.sm)
                }
                .buttonStyle(.plain)
                .accessibilityHint(String(localized: "Open task history"))
            }
        } label: {
            let count = page.automaticChangeCount
            let title = count == 1
                ? String(localized: "Omnesis made 1 change today")
                : String(localized: "Omnesis made \(count) changes today")
            Text(title)
                .font(.subheadline.weight(.medium))
                .foregroundStyle(Theme.accent)
                .frame(minHeight: Theme.tapTarget)
        }
        .tint(Theme.accent)
        .padding(.horizontal, Theme.Spacing.lg)
    }
}

#if DEBUG
@available(iOS 17.0, *)
#Preview("Automatic changes today") {
    let model = TasksModel.fixture(tasks: [], automaticChanges: PreviewMocks.automaticTaskChanges)
    NavigationStack {
        TaskChangeSummary(model: model, page: model.page(.today), expanded: true)
    }
    .environment(AppStore.preview())
}
#endif
#endif

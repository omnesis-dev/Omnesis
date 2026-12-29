// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// What the watch found, newest first: the latest few, then the rest on
/// demand, so a busy watch does not bury what is under them.
@available(iOS 17.0, *)
struct WatchFiringsSection: View {
    let rows: [WatchFiringRow]
    /// The firing a notification named. Nil when the reader came by hand.
    let firingSeq: Int?
    let loading: Bool
    let loadError: Error?
    var app: String?
    var route: WatchRoute?
    let onOpen: (String) -> Void

    @State private var showingAll = false

    private static let latest = 5

    /// The latest few, or as many as it takes to reach the notified one.
    private var shown: ArraySlice<WatchFiringRow> {
        if showingAll || rows.count <= Self.latest + 1 { return rows[...] }
        let notified = firingSeq.flatMap { seq in rows.firstIndex { $0.caught?.seq == seq } } ?? 0
        return rows.prefix(max(Self.latest, notified + 1))
    }

    var body: some View {
        Section {
            if let loadError, rows.isEmpty {
                GroupedOutcome(text: GatewayErrorView.classify(loadError).detail(for: "load what it has sent"), failed: true)
            } else if loading, rows.isEmpty {
                LoadingSkeleton(style: .compact, count: 2)
            } else if rows.isEmpty {
                // For most watches this is the correct and permanent state, so
                // it must not read like an error.
                Text(String(localized: "Nothing yet. This watch has not found anything to tell you about."))
                    .foregroundStyle(Theme.textSecondary)
            } else {
                ForEach(shown) { row in
                    // `firingSeq` is nil unless a notification brought the
                    // reader here. Comparing two optionals would make every
                    // row that caught nothing the notified one.
                    let notified = firingSeq != nil && row.caught?.seq == firingSeq
                    Button { onOpen(row.id) } label: {
                        WatchFiringRowView(row: row, fromNotification: notified, app: app, route: route)
                    }
                    .listRowBackground(
                        ZStack {
                            Theme.bgSecondary
                            if notified { Theme.accent.opacity(0.14) }
                        }
                    )
                    .id(row.id)
                }
                if shown.count < rows.count {
                    GroupedActionRow(title: String(localized: "Show all \(rows.count)")) { showingAll = true }
                        .accessibilityIdentifier("watch-firings-all")
                }
            }
        } header: {
            GroupHeading(String(localized: "Firings"), count: rows.isEmpty ? nil : rows.count)
        }
        .groupedRows()
    }
}

/// One firing, whichever of its two halves this install holds: what it was
/// about, when it fired, and what became of it. Everything else is on the
/// firing's own page, which the row opens.
@available(iOS 17.0, *)
struct WatchFiringRowView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let row: WatchFiringRow
    /// Whether this is the firing the reader was notified about. A ledger of
    /// instants looks the same whichever line brought you here, so the one that
    /// did says so.
    var fromNotification: Bool = false
    /// The connected app the firing was sent to, which names it in the receipt.
    var app: String?
    /// Where the watch's firings go now, which tells one waiting for a session
    /// from one in flight.
    var route: WatchRoute?

    /// What became of it: the connected app's receipt when the gateway keeps
    /// one, else whether anyone was told.
    private var outcome: WatchDeliveryLine? {
        guard let caught = row.caught else {
            return row.sent.map { watchSentOutcome($0.deliveryStatus, app: app) }
        }
        return caught.receipt.map { watchFiringOutcome($0, route: route, app: app) } ?? caught.delivery.map(watchFiringReach)
    }

    private var subject: String? {
        row.caught.flatMap { watchFiringSubject(documents: $0.documents, items: $0.items) }
    }

    /// The same instant the history sorts by, so the order and what is printed
    /// cannot disagree.
    private var when: String {
        row.at.map(subscriptionDate) ?? String(localized: "Unknown")
    }

    var body: some View {
        HStack(spacing: Theme.Spacing.md) {
            VStack(alignment: .leading, spacing: 3) {
                if fromNotification {
                    Text(String(localized: "What you were notified about"))
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Theme.accent)
                }
                Text(verbatim: subject ?? when)
                    .foregroundStyle(Theme.textPrimary)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                if let caption {
                    caption
                        .font(.footnote)
                        .foregroundStyle(Theme.textSecondary)
                }
            }
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            GroupedChevron()
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private var caption: Text? {
        var parts: [Text] = subject == nil ? [] : [Text(verbatim: when)]
        if row.caught?.forced == true { parts.append(Text(String(localized: "Test firing"))) }
        if let outcome {
            parts.append(Text(outcome.label).foregroundStyle(outcome.tone == .bad ? Theme.danger : Theme.textSecondary))
        }
        guard !parts.isEmpty else { return nil }
        return parts.enumerated().reduce(Text(verbatim: "")) { line, part in
            part.offset == 0 ? part.element : line + Text(verbatim: " · ") + part.element
        }
    }
}

/// One document behind a firing: the source it came from, and its title.
///
/// The store is optional because this row is reachable from a view built
/// without one: a non-optional `@Environment(AppStore.self)` traps at read
/// time rather than yielding nil. Without a store there is no icon to look up,
/// and the title alone is still the answer.
@available(iOS 17.0, *)
struct WatchFiringDocumentRow: View {
    let document: WatchFiringDocument
    @Environment(AppStore.self) private var store: AppStore?

    var body: some View {
        HStack(spacing: 6) {
            if let store {
                DocumentIcon(documentId: document.id, sourceId: document.sourceId, store: store, size: 14, pictureSize: 22)
            }
            Text(document.title.isEmpty ? String(localized: "Untitled") : document.title)
                .font(.footnote)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(2)
        }
    }
}

// MARK: - Previews

#if DEBUG
@available(iOS 17.0, *)
#Preview("Watch firings") {
    Form {
        WatchFiringsSection(
            rows: mergeWatchFirings(caught: PreviewMocks.watchFirings, sent: []),
            firingSeq: 15226,
            loading: false,
            loadError: nil
        ) { _ in }
    }
    .groupedPage()
    .omnesisColorScheme()
}
#endif
#endif

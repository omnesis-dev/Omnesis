// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import DesktopCore
import SwiftUI

struct DesktopRecoveryCopiesSection: View {
    var context: DesktopAPIContext?
    @Environment(DesktopStore.self) private var store
    @State private var flow: DesktopRecoveryCopiesFlow?
    @State private var confirmRetry = false
    var loadCatalog = true
    init(flow: DesktopRecoveryCopiesFlow? = nil, loadCatalog: Bool = true, context: DesktopAPIContext? = nil) {
        self.context = context
        _flow = State(initialValue: flow)
        self.loadCatalog = loadCatalog
    }

    private var disabled: Bool {
        store.busy || store.state.retired == true
    }

    var body: some View {
        // A stack is on the page even while it has nothing to say, so its task and the review page it opens still run.
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.section) {
            if let flow {
                if let error = flow.error {
                    DesktopStatusCard(kind: .failed, title: error) {
                        if !flow.catalogCurrent {
                            Button("Try Again") { Task { await flow.refresh() } }.disabled(store.busy)
                                .accessibilityIdentifier("recovery-copies-retry")
                        }
                    }
                    .accessibilityIdentifier("recovery-copy-error")
                }
                if let notice = flow.notice {
                    DesktopStatusCard(kind: .ready, title: notice).accessibilityIdentifier("recovery-copy-notice")
                }
                // Reading the list again every half minute says nothing; what a person started does.
                if flow.busy, !flow.refreshing {
                    DesktopStatusCard(kind: .working, title: flow.stopping ? "Waiting for Omnesis to stop safely…" : flow.progress) {
                        if flow.canStop {
                            Button("Stop") { flow.cancelActive() }.disabled(flow.stopping)
                                .accessibilityIdentifier("stop-recovery-cleanup")
                        }
                    }
                }
                if let catalog = flow.catalog { copies(catalog, flow: flow) } else if flow.error == nil { DesktopLoadingRows(count: 3) }
            }
        }
        .desktopPage(isPresented: Binding(get: { flow?.preview != nil }, set: { if !$0 { flow?.dismissReview() } })) {
            if let flow, let preview = flow.preview { DesktopRecoveryCopyConfirmation(flow: flow, preview: preview).omnesisTheme().desktopPageButtons() }
        }
        .task {
            if flow == nil { flow = DesktopRecoveryCopiesFlow { [weak store] name, params in
                guard let store else { throw DesktopRecoveryCopiesFlow.Failure("Reopen Omnesis to continue.") }
                guard let context else { throw CancellationError() }
                return try await context.perform { _ in try await store.request(name, params: params) }
            } }
            guard loadCatalog else { return }
            while !Task.isCancelled {
                if flow?.busy != true, !store.busy { await flow?.refresh() }
                try? await Task.sleep(for: .seconds(30))
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            guard loadCatalog, let flow, !flow.busy, !store.busy else { return }
            Task { await flow.refresh() }
        }
        .onDisappear { flow?.cancelActive() }
    }

    private func locked(_ flow: DesktopRecoveryCopiesFlow) -> Bool {
        flow.busy || disabled || !flow.catalogCurrent
    }

    @ViewBuilder private func copies(_ catalog: DesktopRecoveryCopiesCatalog, flow: DesktopRecoveryCopiesFlow) -> some View {
        if let pending = catalog.pending { pendingView(pending, catalog: catalog, flow: flow) }
        if catalog.items.isEmpty, catalog.partialCopies.isEmpty, catalog.unregisteredCopies == 0 {
            DesktopEmptyState(
                symbol: "clock.arrow.circlepath", title: "No recovery copies yet", message: "Omnesis makes one before each update."
            )
        } else {
            Text("Recorded copies: \(catalog.items.count) of \(catalog.limit)").foregroundStyle(DesktopTheme.secondary)
            ForEach(catalog.items) { copyCard($0, catalog: catalog, flow: flow) }
        }
        if !catalog.partialCopies.isEmpty {
            DesktopSection(title: "Unfinished copies") {
                DesktopRowGroup {
                    ForEach(Array(catalog.partialCopies.enumerated()), id: \.offset) { index, copy in
                        if index > 0 { DesktopRowSeparator() }
                        partialRow(copy, catalog: catalog, flow: flow)
                    }
                }
            }
        }
        if catalog.unregisteredCopies > 0 {
            Text(
                "Older copies not listed: \(catalog.unregisteredCopies). Omnesis can’t tell where they come from, so nothing removes them."
            )
            .font(DesktopDesignTokens.Typography.metadata).foregroundStyle(DesktopTheme.secondary)
        }
    }

    private func copyCard(
        _ copy: DesktopRecoveryCopiesCatalog.Copy, catalog: DesktopRecoveryCopiesCatalog, flow: DesktopRecoveryCopiesFlow
    )
        -> some View {
        DesktopFactsCard(title: copyName(copy), items: [
            ("Made", copy.retainedDate?.formatted(date: .abbreviated, time: .shortened) ?? "No date"),
            ("Size", size(copy.bytes)), ("Protection", copy.protectionLabel),
        ]) {
            if copy.disposition != .unavailable {
                HStack {
                    Toggle("Always keep this copy", isOn: Binding(get: { copy.pinned }, set: { value in
                        Task { await flow.setPinned(copy.id, value) }
                    }))
                    .toggleStyle(.desktopCheckbox).disabled(locked(flow) || catalog.pending != nil)
                    .accessibilityIdentifier("keep-recovery-" + copy.id)
                    Spacer()
                    if copy.canReview, !copy.pinned, [.redundantSnapshot, .lastCopyOldEpoch].contains(copy.disposition) {
                        Button("Review Removal…") { Task { await flow.review(copy.id) } }
                            .disabled(locked(flow) || catalog.pending != nil)
                            .accessibilityIdentifier("review-recovery-" + copy.id)
                    }
                }
            }
        }
    }

    private func partialRow(
        _ copy: DesktopRecoveryCopiesCatalog.PartialCopy, catalog: DesktopRecoveryCopiesCatalog, flow: DesktopRecoveryCopiesFlow
    )
        -> some View {
        let known = copy.ownership != .unknown
        return DesktopSettingsRow(
            title: copy.purpose == .update ? "From an update" : "From a restore",
            detail: known ? "This copy was never finished." : "Omnesis can’t tell where it comes from, so it keeps it.",
            symbol: "pause"
        ) {
            if known, copy.canReview {
                Button("Remove…") { Task { await flow.review(copy.id, staging: copy.staging, partial: true) } }
                    .disabled(locked(flow) || catalog.pending != nil)
                    .accessibilityIdentifier("review-partial-recovery-" + copy.id)
            }
        }
    }

    private func pendingView(
        _ pending: DesktopRecoveryCopiesCatalog.Pending,
        catalog: DesktopRecoveryCopiesCatalog,
        flow: DesktopRecoveryCopiesFlow
    )
        -> some View {
        let started = pending.phase == .deleting
        let next = !pending.hasCleanupBinding ? "Omnesis couldn’t identify this choice safely. It checks the list again in a moment."
            : started ? "Part of this copy may already be gone. Other copies are kept." : "Finish it, or keep the copy."
        return DesktopStatusCard(
            kind: .attention, title: started ? "A removal needs to finish" : "A removal is waiting",
            message: "\(pendingName(pending, catalog: catalog)). \(next)"
        ) {
            if !started, pending.canCancel {
                Button("Keep the Copy") { Task { await flow.cancelPending(expectedId: pending.id) } }
                    .disabled(locked(flow) || !pending.hasCleanupBinding)
                    .accessibilityIdentifier("cancel-pending-recovery-cleanup")
            }
            Button("Finish Removal…") { confirmRetry = true }
                .disabled(locked(flow) || !pending.hasCleanupBinding)
                .accessibilityIdentifier("retry-recovery-cleanup")
        }
        .confirmationDialog("Finish removing this recovery copy?", isPresented: $confirmRetry, titleVisibility: .visible) {
            Button("Finish Removal", role: .destructive) { Task { await flow.retryPending(expectedId: pending.id) } }
            Button("Cancel", role: .cancel) {}
        } message: { Text(pendingName(pending, catalog: catalog) + "\nYour own backups and exports are kept.") }
    }

    private func pendingName(_ pending: DesktopRecoveryCopiesCatalog.Pending, catalog: DesktopRecoveryCopiesCatalog) -> String {
        if pending.mode == .incompleteOwned { return "An unfinished copy" }
        guard let copy = catalog.items.first(where: { $0.id == pending.snapshotId })
        else { return "The copy chosen earlier" }
        return copyName(copy) + " · " + (copy.retainedDate?.formatted(date: .abbreviated, time: .shortened) ?? "Date unavailable")
    }

    private func copyName(_ copy: DesktopRecoveryCopiesCatalog.Copy) -> String {
        "Copy \(copy.order.formatted()) · \(copy.purpose == .update ? "Before an update" : "Before a restore") · Omnesis \(copy.oldVersion)"
    }

    private func size(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}

struct DesktopRecoveryCopyConfirmation: View {
    @Bindable var flow: DesktopRecoveryCopiesFlow
    let preview: DesktopRecoveryCleanupPreview
    @State private var understood = false
    @State private var detailsHeight: CGFloat = 0
    private static let maximumDetailsHeight: CGFloat = 320
    var body: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text("Remove this recovery copy?").font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier("recovery-copy-confirmation-title")
            ScrollView {
                details.frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                    .background(GeometryReader { geometry in
                        Color.clear.preference(key: RecoveryCopyDetailsHeight.self, value: geometry.size.height)
                    })
            }
            .scrollBounceBehavior(.basedOnSize)
            // Leave room for the heading, consent and actions in a small window.
            .frame(height: detailsHeight > 0 ? min(detailsHeight, Self.maximumDetailsHeight) : Self.maximumDetailsHeight)
            .onPreferenceChange(RecoveryCopyDetailsHeight.self) { height in
                if height.isFinite, height > 0 { detailsHeight = height }
            }
            .accessibilityIdentifier("recovery-copy-confirmation-details")
            Toggle("I understand that this copy is removed for good", isOn: $understood)
                .toggleStyle(.desktopCheckbox).accessibilityIdentifier("confirm-recovery-copy-understood")
            HStack {
                Spacer()
                Button("Keep Copy", role: .cancel) { flow.dismissReview() }
                    .keyboardShortcut(.cancelAction).accessibilityIdentifier("keep-recovery-copy")
                Button("Remove Copy", role: .destructive) { Task { await flow.removeReviewed(confirmationId: preview.confirmationId) } }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(!understood || !preview.valid || flow.busy)
                    .accessibilityIdentifier("confirm-remove-recovery-copy")
            }
        }
        // A page in the window: the form width at the top of the content area, not a fixed-size card.
        .frame(maxWidth: DesktopDesignTokens.Layout.formWidth, alignment: .leading)
        .padding(.horizontal, DesktopDesignTokens.Layout.wideMargin)
        .padding(.vertical, DesktopDesignTokens.Space.section)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(DesktopTheme.canvas)
        // A removal in progress cannot be left half-reviewed.
        .navigationBarBackButtonHidden(flow.busy)
        .navigationTitle("Remove recovery copy")
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text(preview.message).foregroundStyle(DesktopTheme.secondary).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier("recovery-copy-confirmation-explanation")
            if preview.mode == .lastCopyOldEpoch, preview.keeper == nil {
                Text("This is the last copy for that earlier Omnesis. Omnesis checks that nothing uses it before removing it.")
                    .foregroundStyle(DesktopTheme.secondary).fixedSize(horizontal: false, vertical: true)
            }
            DesktopFactsCard(items: facts)
        }
    }

    private var facts: [(label: String, value: String)] {
        let size = preview.bytes.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) }
        return [
            ("Copy", preview.selected?.label ?? "An unfinished copy"), ("Size", size), ("A newer copy stays", preview.keeper?.label),
        ].compactMap { label, value in value.map { (label, $0) } }
    }
}

private struct RecoveryCopyDetailsHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

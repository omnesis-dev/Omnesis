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
        Section("Automatic recovery copies on this Mac") {
            Text(
                "Omnesis keeps protected copies from earlier updates and from before restores. These stay on this Mac and are separate from the backups and exports you save elsewhere."
            )
            .foregroundStyle(DesktopTheme.secondary)
            if store.state.mode == "joined" {
                Text(store.state.homeName
                    .map { "These protect this Mac’s setup. Your library stays on \($0); manage its backups there." }
                    ?? "These protect this Mac’s setup. Manage library backups on your library server.")
                    .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            if let flow {
                if flow.busy {
                    HStack {
                        DesktopActivityIndicator(flow.stopping ? "Waiting for Omnesis to stop safely…" : flow.progress)
                        Spacer()
                        if flow.canStop {
                            Button("Stop") { flow.cancelActive() }.buttonStyle(DesktopButtonStyle()).disabled(flow.stopping)
                                .accessibilityIdentifier("stop-recovery-cleanup")
                        }
                    }
                }
                if !flow.catalogCurrent, !flow.busy, flow.error == nil {
                    Text("Checking the list again…").foregroundStyle(DesktopTheme.secondary)
                }
                if let error = flow
                    .error { Text(error).foregroundStyle(DesktopTheme.danger).accessibilityIdentifier("recovery-copy-error") }
                if let notice = flow
                    .notice { Text(notice).foregroundStyle(DesktopTheme.secondary).accessibilityIdentifier("recovery-copy-notice") }
                if let catalog = flow.catalog {
                    LabeledContent("Recorded copies", value: "\(catalog.items.count) of \(catalog.limit)")
                    if let pending = catalog.pending { pendingView(pending, catalog: catalog, flow: flow) }
                    ForEach(catalog.items) { copy in
                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                            Text(copyName(copy)).font(DesktopDesignTokens.Typography.body.weight(.medium))
                            LabeledContent(
                                "Retained",
                                value: copy.retainedDate?.formatted(date: .abbreviated, time: .shortened) ?? "Date unavailable"
                            )
                            LabeledContent("Recorded size", value: size(copy.bytes))
                            Text(copy.protectionLabel).font(DesktopDesignTokens.Typography.secondary)
                                .foregroundStyle(DesktopTheme.secondary)
                            HStack {
                                Toggle("Always keep this copy", isOn: Binding(get: { copy.pinned }, set: { value in
                                    Task { await flow.setPinned(copy.id, value) }
                                }))
                                .disabled(flow.busy || disabled || !flow.catalogCurrent || catalog.pending != nil || copy
                                    .disposition == .unavailable)
                                .accessibilityIdentifier("keep-recovery-" + copy.id)
                                Spacer()
                                if copy.canReview, !copy.pinned,
                                   [.redundantSnapshot, .lastCopyOldEpoch].contains(copy.disposition) {
                                    Button("Review removal") { Task { await flow.review(copy.id) } }
                                        .buttonStyle(DesktopButtonStyle())
                                        .disabled(flow.busy || disabled || !flow.catalogCurrent || catalog.pending != nil)
                                        .accessibilityIdentifier("review-recovery-" + copy.id)
                                }
                            }
                        }.padding(.vertical, DesktopDesignTokens.Space.small)
                    }
                    ForEach(Array(catalog.partialCopies.enumerated()), id: \.offset) { _, copy in
                        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                            Label(
                                copy.purpose == .update ? "An unfinished update copy is kept" : "An unfinished restoration copy is kept",
                                systemImage: "pause.circle"
                            )
                            if copy.ownership == .unknown {
                                Text("Its ownership could not be confirmed, so Omnesis keeps it unchanged.")
                                    .font(DesktopDesignTokens.Typography.secondary)
                                    .foregroundStyle(DesktopTheme.secondary)
                            } else if copy.canReview {
                                Button("Review unfinished copy") {
                                    Task { await flow.review(copy.id, staging: copy.staging, partial: true) }
                                }
                                .buttonStyle(DesktopButtonStyle())
                                .disabled(flow.busy || disabled || !flow.catalogCurrent || catalog.pending != nil)
                                .accessibilityIdentifier("review-partial-recovery-" + copy.id)
                            }
                        }
                    }
                    if catalog.unregisteredCopies > 0 {
                        Text(
                            "Older copies not listed individually: \(catalog.unregisteredCopies). Their ownership is uncertain, so they stay kept."
                        )
                        .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    }
                    if catalog.items.isEmpty, catalog.partialCopies.isEmpty, catalog.unregisteredCopies == 0 {
                        Text("No automatic recovery copies are recorded on this Mac.").foregroundStyle(DesktopTheme.secondary)
                    }
                }
            }
        }
        .desktopPage(isPresented: Binding(get: { flow?.preview != nil }, set: { if !$0 { flow?.dismissReview() } })) {
            if let flow, let preview = flow.preview { DesktopRecoveryCopyConfirmation(flow: flow, preview: preview).omnesisTheme() }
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

    private func pendingView(
        _ pending: DesktopRecoveryCopiesCatalog.Pending,
        catalog: DesktopRecoveryCopiesCatalog,
        flow: DesktopRecoveryCopiesFlow
    )
        -> some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
            Text(pending.phase == .deleting ? "A recovery-copy removal needs to finish" : "A recovery-copy removal is pending")
                .font(DesktopDesignTokens.Typography.body.weight(.medium))
            Text(pendingName(pending, catalog: catalog)).foregroundStyle(DesktopTheme.secondary)
            if let keeper = catalog.items.first(where: { $0.id == pending.keeperId }) {
                Text(
                    "Kept copy: \(copyName(keeper)) · \(keeper.retainedDate?.formatted(date: .abbreviated, time: .shortened) ?? "Date unavailable")"
                )
                .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            }
            Text(
                pending.phase == .deleting ? "Some of this selected copy may already be removed. Finishing uses the same original copy; other copies are kept."
                    : "You can finish removing this selected copy, or keep it and cancel the pending removal."
            )
            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
            if !pending.hasCleanupBinding {
                Text("Omnesis couldn’t identify this choice safely. It checks the list again in a moment.")
                    .font(DesktopDesignTokens.Typography.secondary)
                    .foregroundStyle(DesktopTheme.secondary)
            }
            HStack {
                Button("Finish removal", role: .destructive) { confirmRetry = true }
                    .buttonStyle(DesktopButtonStyle())
                    .disabled(flow.busy || disabled || !flow.catalogCurrent || !pending.hasCleanupBinding)
                    .accessibilityIdentifier("retry-recovery-cleanup")
                if pending.phase == .planned, pending.canCancel {
                    Button("Keep the copy") { Task { await flow.cancelPending(expectedId: pending.id) } }.buttonStyle(DesktopButtonStyle())
                        .disabled(flow.busy || disabled || !flow.catalogCurrent || !pending.hasCleanupBinding)
                        .accessibilityIdentifier("cancel-pending-recovery-cleanup")
                }
            }
        }.padding(.vertical, DesktopDesignTokens.Space.small)
            .confirmationDialog("Finish removing this automatic recovery copy?", isPresented: $confirmRetry, titleVisibility: .visible) {
                Button("Finish removal", role: .destructive) { Task { await flow.retryPending(expectedId: pending.id) } }
                Button("Keep pending", role: .cancel) {}
            } message: { Text(pendingName(pending, catalog: catalog) + "\nPersonal backups and exports are kept.") }
    }

    private func pendingName(_ pending: DesktopRecoveryCopiesCatalog.Pending, catalog: DesktopRecoveryCopiesCatalog) -> String {
        if pending.mode == .incompleteOwned { return "The unfinished automatic copy selected earlier" }
        guard let copy = catalog.items.first(where: { $0.id == pending.snapshotId })
        else { return "The automatic recovery copy selected earlier" }
        return copyName(copy) + " · " + (copy.retainedDate?.formatted(date: .abbreviated, time: .shortened) ?? "Date unavailable")
    }

    private func copyName(_ copy: DesktopRecoveryCopiesCatalog.Copy) -> String {
        "Copy \(copy.order.formatted()) · \(copy.purpose == .update ? "Before an update" : "Before a restoration") · Omnesis \(copy.oldVersion)"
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
            Text("Remove this automatic recovery copy?").font(DesktopDesignTokens.Typography.pageTitle).accessibilityAddTraits(.isHeader)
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
            Toggle("I understand this removes the selected automatic copy", isOn: $understood)
                .accessibilityIdentifier("confirm-recovery-copy-understood")
            HStack {
                Spacer()
                Button("Keep copy", role: .cancel) { flow.dismissReview() }.buttonStyle(DesktopButtonStyle())
                    .keyboardShortcut(.cancelAction).accessibilityIdentifier("keep-recovery-copy")
                Button("Remove copy", role: .destructive) { Task { await flow.removeReviewed(confirmationId: preview.confirmationId) } }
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
    }

    private var details: some View {
        VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.regular) {
            Text(preview.selected?.label ?? "The selected unfinished automatic recovery copy")
                .font(DesktopDesignTokens.Typography.body.weight(.medium))
            LabeledContent(
                "Recorded size",
                value: preview.bytes.map { ByteCountFormatter.string(fromByteCount: $0, countStyle: .file) } ?? "Not measured"
            )
            if let keeper = preview.keeper {
                VStack(alignment: .leading, spacing: 6) {
                    Label("This newer recovery copy stays kept", systemImage: "checkmark.shield")
                    Text(keeper.label).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                }
            } else if preview.mode == .lastCopyOldEpoch {
                Text(
                    "This is the last automatic copy for that earlier Omnesis app. Omnesis checks that the app is no longer using it before removal."
                )
                .foregroundStyle(DesktopTheme.secondary)
            }
            Text(preview.message).foregroundStyle(DesktopTheme.secondary)
                .accessibilityIdentifier("recovery-copy-confirmation-explanation")
        }
    }
}

private struct RecoveryCopyDetailsHeight: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
        value = max(value, nextValue())
    }
}

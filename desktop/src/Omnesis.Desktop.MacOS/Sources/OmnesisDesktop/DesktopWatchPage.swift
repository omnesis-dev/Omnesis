// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Omnesis
import SwiftUI

/// One watch: what it looks for, what it caught, and where its matches go.
struct DesktopWatchView: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    /// The watch as the page that opened it knew it, shown until its own page has been read.
    let watch: DesktopWatchSummary
    @State private var model: DesktopWatchModel
    @State private var removing = false
    @State private var changing: DesktopWatchDecision?
    @State private var destination: DesktopWatchDestination?

    @MainActor init(watch: DesktopWatchSummary) {
        self.watch = watch
        _model = State(initialValue: DesktopWatchModel(watchId: watch.id))
    }

    private var current: DesktopWatchSummary {
        model.page.map(DesktopWatchSummary.init) ?? watch
    }

    private var features: DesktopApprovalFeatures {
        store.approvals.features
    }

    var body: some View {
        let current = current
        DesktopPage(
            title: current.title, subtitle: current.keeper.map { "Kept by \($0.name)" } ?? "Keeps an eye out for you",
            icon: AnyView(DesktopIdentityIcon(art: current.art, size: 34)), width: DesktopDesignTokens.Layout.readingWidth
        ) {
            // One that cannot be opened may be gone, so there is nothing to change.
            if model.page != nil || model.failure == nil { actions(current) }
        } content: {
            if let failure = model.changeFailure, failure != model.failure {
                DesktopInlineFailure(message: failure).accessibilityIdentifier("watch-change-problem")
            }
            if let failure = model.failure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { store.apiContext?.run { await model.load($0) } }
                    .accessibilityIdentifier("watch-failure")
            }
            if let notice = model.notice {
                DesktopStatusCard(kind: .attention, title: notice).accessibilityIdentifier("watch-notice")
            }
            standing(current)
            if let page = model.page {
                about(page, current)
            } else if model.failure == nil {
                DesktopLoadingRows(count: 2)
            }
            DesktopWatchMatches(model: model, app: current.keeper?.name ?? "the assistant")
        }
        .desktopPage(item: $changing) { decision in
            if case .change(let change) = decision { DesktopWatchChangeView(change: change).environment(store) }
        }
        .desktopPage(item: $destination) { DesktopWatchDestinationView(from: $0).environment(store) }
        // Either page may have changed what this one says.
        .onChange(of: changing == nil && destination == nil) { _, back in
            if back { store.apiContext?.run { await model.load($0) } }
        }
        .confirmationDialog(DesktopWatchSummary.removalTitle(current.title), isPresented: $removing, titleVisibility: .visible) {
            Button("Remove Watch", role: .destructive) { remove() }.accessibilityIdentifier("watch-remove-confirm")
            Button("Cancel", role: .cancel) {}
        } message: {
            Text(DesktopWatchSummary.removalMessage)
        }
        .task(id: store.apiContextEpoch) {
            guard let context = store.apiContext else { return }
            while !Task.isCancelled, context.isCurrent {
                await model.load(context)
                do { try await Task.sleep(for: .seconds(15)) } catch { break }
            }
        }
    }

    // MARK: Actions

    private func actions(_ current: DesktopWatchSummary) -> some View {
        let runs = current.status == "active"
        return HStack(alignment: .top, spacing: DesktopDesignTokens.Space.small) {
            if current.offersPause(features) {
                DesktopActionButton(
                    title: runs ? "Pause" : "Resume", workingTitle: runs ? "Pausing…" : "Resuming…", doneTitle: runs ? "Resumed" : "Paused",
                    systemImage: runs ? "pause" : "play", showsFailure: false, identifier: "watch-pause"
                ) { try await change { try await model.setPaused(runs, context: $0) } }
            }
            Button(model.working == .remove ? "Removing…" : "Remove…", systemImage: "trash") { removing = true }
                .accessibilityIdentifier("watch-remove")
        }
        .buttonStyle(DesktopButtonStyle())
        .disabled(model.working != nil)
    }

    /// Sends a change. What waits on this watch may just have been answered, so the waiting lists are read again.
    private func change(_ work: @MainActor (DesktopAPIContext) async throws -> Void) async throws {
        guard let context = store.apiContext else {
            throw DesktopAPIError.message("Your library isn’t connected. Try again once it is.")
        }
        defer { context.run { await store.approvals.refresh(context: $0, topics: [.watches], readsFeatures: false) } }
        try await work(context)
    }

    private func remove() {
        Task {
            do { try await change { try await model.remove(context: $0) } } catch { return }
            dismiss()
        }
    }

    // MARK: Its state

    @ViewBuilder
    private func standing(_ current: DesktopWatchSummary) -> some View {
        if let change = store.approvals.watchChanges.first(where: { $0.watchId == watch.id }) {
            DesktopStatusCard(kind: .attention, title: "Its assistant asked to change what it does when it fires") {
                Button("Review") { changing = .change(change) }.buttonStyle(DesktopButtonStyle(primary: true))
                    .accessibilityIdentifier("watch-change-review")
            }
            .accessibilityIdentifier("watch-change-waiting")
        }
        // Only its own page tells whether one whose sources changed can go on as it is.
        if current.stopped(features), current.drifted, model.page?.drift?.validates == true {
            let changes = watchDriftSentences(model.page?.drift).joined(separator: " ")
            DesktopStatusCard(
                kind: .attention, title: "Omnesis was updated and this watch needs your OK to continue",
                message: changes.isEmpty ? nil : changes
            ) {
                DesktopActionButton(
                    title: "Resume", workingTitle: "Resuming…", doneTitle: "Resumed", showsFailure: false,
                    identifier: "watch-drift-resume"
                ) { try await change { try await model.restamp(context: $0) } }
                    .buttonStyle(DesktopButtonStyle(primary: true)).disabled(model.working != nil)
            }
            .accessibilityIdentifier("watch-drifted")
        } else if current.stopped(features), !current.drifted || model.page != nil {
            DesktopStatusCard(
                kind: .failed, title: "Omnesis stopped this watch because it can no longer read what it needs",
                message: "Ask its assistant to make it again, or repair it on your library’s web page."
            ) {
                Button("Open the Web Page", systemImage: "arrow.up.right.square", action: openWebPage)
                    .buttonStyle(DesktopButtonStyle()).accessibilityIdentifier("watch-repair")
            }
            .accessibilityIdentifier("watch-stopped")
        }
    }

    private func openWebPage() {
        store.openWatchInBrowser(watch.id)
    }

    // MARK: What it is

    @ViewBuilder
    private func about(_ page: WatchPage, _ current: DesktopWatchSummary) -> some View {
        let readAs = [page.disclosure?.condition, page.disclosure?.interpretation].compactMap(\.self).first { !$0.isEmpty }
        if current.request != nil || readAs != nil {
            DesktopSection(title: "What it looks for") {
                if let request = current.request { DesktopWatchText(text: request, identifier: "watch-request") }
                if let readAs, readAs != current.request {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Omnesis reads it as").font(DesktopDesignTokens.Typography.body.weight(.medium))
                        Text(readAs).font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                            .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    }
                    .accessibilityElement(children: .combine).accessibilityIdentifier("watch-read-as")
                }
            }
        }
        if let keeper = current.keeper { reaction(page, keeper: keeper.name) }
        if let delivery = page.delivery {
            DesktopSection(title: "Where its matches go") {
                HStack(alignment: .firstTextBaseline, spacing: DesktopDesignTokens.Space.medium) {
                    Text(DesktopWatchWords.route(delivery.route, app: current.keeper?.name ?? "the assistant"))
                        .font(DesktopDesignTokens.Typography.body).fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("watch-route")
                    // A library that takes this only on its web page does not offer it here.
                    if features.capabilities?.supportsOwnerActions == true {
                        Button("Change…") { chooseDestination(current) }.buttonStyle(DesktopButtonStyle())
                            .disabled(model.working != nil).accessibilityIdentifier("watch-destination-change")
                    }
                }
                if let hook = delivery.hook { self.hook(hook) }
            }.accessibilityIdentifier("watch-delivery")
        } else if current.keeper == nil {
            DesktopSection(title: "When it finds something") {
                DesktopRowGroup {
                    DesktopSettingsRow(title: "Notify me") {
                        Toggle("Notify me", isOn: Binding(get: { model.notifies }, set: { notify($0) }))
                            .desktopSwitch().labelsHidden().disabled(model.working != nil)
                            .accessibilityIdentifier("watch-notify")
                    }
                }
            }
        }
    }

    private func reaction(_ page: WatchPage, keeper: String) -> some View {
        DesktopSection(title: "What \(keeper) does with a match") {
            let says = model.instructions.map { DesktopWatchInstructionsText.describe($0.current) } ?? page.disclosure?.instruction
            if let says, !says.isEmpty {
                DesktopWatchText(text: says, identifier: "watch-instructions")
            } else if model.instructions == nil, let failure = model.instructionsFailure {
                DesktopInlineFailure(message: failure).accessibilityIdentifier("watch-instructions-failure")
            } else if model.instructions == nil {
                DesktopLoadingRows(count: 1)
            } else {
                Text("No instructions.").font(DesktopDesignTokens.Typography.body).foregroundStyle(DesktopTheme.secondary)
            }
        }
    }

    @ViewBuilder
    private func hook(_ hook: WatchHook) -> some View {
        let name = DesktopWatchWords.name(hook)
        if hook.awaitingOwner {
            DesktopStatusCard(
                kind: .attention, title: "\(name) receives nothing until you confirm it",
                message: "The assistant asked for each match to start this task."
            ) {
                if features.capabilities?.supportsWatchTaskConfirm == true {
                    DesktopActionButton(
                        title: "Remove Task", workingTitle: "Removing…", doneTitle: "Removed", showsFailure: false,
                        identifier: "watch-task-decline"
                    ) { try await change { try await model.declineTask(hook, context: $0) } }
                        .disabled(model.working != nil)
                    DesktopActionButton(
                        title: "Confirm Task", workingTitle: "Confirming…", doneTitle: "Confirmed", primary: true, showsFailure: false,
                        identifier: "watch-task-confirm"
                    ) { try await change { try await model.confirmTask(hook, context: $0) } }
                        .disabled(model.working != nil)
                } else {
                    Button("Open the Web Page", systemImage: "arrow.up.right.square", action: openWebPage)
                        .buttonStyle(DesktopButtonStyle())
                }
            }
            .accessibilityIdentifier("watch-task-waiting")
        } else {
            DesktopRowGroup {
                DesktopListRow(
                    title: name, detail: DesktopWatchWords.lastDelivery(hook), art: DesktopIdentityArt(symbol: "paperplane"),
                    status: hook.suspended ? (.failed, "Suspended") : nil
                ).accessibilityIdentifier("watch-hook")
            }
        }
    }

    private func notify(_ notifies: Bool) {
        store.apiContext?.run { await model.setNotifies(notifies, context: $0) }
    }

    private func chooseDestination(_ current: DesktopWatchSummary) {
        store.apiContext?.run { context in
            guard let state = await model.destination(context: context) else { return }
            destination = DesktopWatchDestination(
                watchId: watch.id, hook: state.hook, grantId: model.page?.delivery?.grantId,
                keeper: current.keeper?.name ?? "the assistant that asked", connections: state.askConnections
            )
        }
    }
}

/// What a watch found, by day, with what became of each match.
private struct DesktopWatchMatches: View {
    @Environment(DesktopStore.self) private var store
    @Environment(\.desktopLibraryNavigator) private var navigator
    let model: DesktopWatchModel
    let app: String

    var body: some View {
        DesktopSection(title: "Recent matches") {
            if let failure = model.firingsFailure {
                DesktopInlineFailure(message: failure, retryTitle: "Try Again") { store.apiContext?.run { await model.loadFirings($0) } }
                    .accessibilityIdentifier("watch-matches-failure")
            }
            if let firings = model.firings {
                if firings.isEmpty {
                    Text("It has not found anything yet.").font(DesktopDesignTokens.Typography.body)
                        .foregroundStyle(DesktopTheme.secondary).accessibilityIdentifier("watch-matches-none")
                }
                ForEach(DesktopWatchDay.days(firings)) { day in
                    Text(DesktopFriendlyDate.day(day.id)).font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        .foregroundStyle(DesktopTheme.secondary)
                    DesktopRowList(items: day.firings, row: match)
                }
            } else if model.firingsFailure == nil {
                DesktopLoadingRows(count: 2)
            }
            if model.hasMore {
                Button(model.loadingMore ? "Loading…" : "Show More") { store.apiContext?.run { await model.showMore($0) } }
                    .buttonStyle(DesktopButtonStyle()).disabled(model.loadingMore)
                    .accessibilityIdentifier("watch-matches-more")
            }
        }
        .documentPictures(for: (model.firings ?? []).flatMap { $0.documents.map(\.id) })
        .accessibilityIdentifier("watch-matches")
    }

    @ViewBuilder
    private func match(_ firing: WatchFiringRecord) -> some View {
        let time = DesktopWatchDay.instant(firing)?.formatted(date: .omitted, time: .shortened)
        let detail = [time, firing.delivery?.error].compactMap(\.self).joined(separator: " · ")
        let status = DesktopWatchWords.status(firing, app: app)
        if firing.documents.count == 1, let document = firing.documents.first {
            DesktopListRow(
                title: title(document), detail: detail, art: store.sourceIdentity(document.sourceId).art, documentId: document.id,
                status: status, action: { open(document) }
            )
        } else {
            DesktopListRow(
                title: firing.documents.isEmpty ? "The condition was met" : "\(firing.documents.count) items", detail: detail,
                art: DesktopIdentityArt(symbol: "eye"), status: status
            )
            ForEach(firing.documents) { document in
                DesktopListRow(
                    title: title(document), art: store.sourceIdentity(document.sourceId).art, documentId: document.id,
                    action: { open(document) }
                ).padding(.leading, DesktopDesignTokens.Space.section)
            }
        }
    }

    private func title(_ document: WatchFiringDocument) -> String {
        document.title.isEmpty ? "Untitled" : document.title
    }

    private func open(_ document: WatchFiringDocument) {
        navigator?.open(.document(DesktopDocumentSelection(id: document.id, title: title(document), originalURL: nil)))
    }
}

extension DesktopStore {
    /// Opens a watch's own page in the library's portal.
    func openWatchInBrowser(_ id: String) {
        guard let connection = apiContext?.api.connection,
              let page = watchPortalURL(baseURL: connection.capture?.url ?? connection.url, watchId: id) else { return }
        openBrowser(page)
    }
}

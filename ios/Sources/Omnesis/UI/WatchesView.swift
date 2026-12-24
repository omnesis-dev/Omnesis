// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The Watches tab: what each watch is for, whether it is running, and what it
/// has said.
///
/// Nothing here writes a watch: an agent asks for one, or the owner installs an
/// exact DSL document at a terminal. What a watch does once it exists — pause,
/// resume, re-stamp, remove, where its firings go — is on its own page.
///
/// It exists because a notification needs somewhere to land. A watch that
/// interrupts someone and then offers nowhere to look is a dead end, and the
/// tap is the moment a person most wants the answer to "what did it find".
@available(iOS 17.0, *)
struct WatchesView: View {
    @Environment(AppStore.self) private var store
    @Environment(NotificationRouter.self) private var router
    @Environment(\.scenePhase) private var scenePhase

    @State private var watches: [WatchRecord] = []
    @State private var pendingApprovals: [PrivacySubscriptionApprovalSummary] = []
    @State private var requests: [WatchAgentRequest] = []
    @State private var loading = true
    @State private var loadError: Error?
    @State private var path: [WatchesRoute] = []
    @State private var restamp = WatchesRestampState()
    /// The ended requests the owner put away on this phone, newest last.
    @AppStorage("watches.dismissedRequests") private var dismissedRequests = ""
    @Binding var menuOpen: Bool

    init(menuOpen: Binding<Bool>) {
        self._menuOpen = menuOpen
    }

    private var sections: WatchesListSections {
        watchesListSections(
            watches: watches,
            pendingApprovals: pendingApprovals,
            requests: requests,
            dismissed: Set(dismissedRequests.split(separator: "\n").map(String.init))
        )
    }

    var body: some View {
        NavigationStack(path: $path) {
            WatchesListContent(
                sections: sections,
                loading: loading,
                loadError: loadError,
                onSelect: select,
                onRetry: { Task { await load() } },
                compilerMissing: store.statusSnapshot?.watchCompilerAssigned == false,
                restamp: restamp,
                onRestampAll: { Task { await restampAll() } },
                onDismissRequest: dismiss
            )
            .navigationTitle("Watches")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    MenuToolbarButton(isOpen: $menuOpen)
                }
            }
            .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
            .background(Theme.bgPrimary.ignoresSafeArea())
            .refreshable { await load() }
            .navigationDestination(for: WatchesRoute.self, destination: destination)
            .task { await load() }
            // A request arriving, compiling or decided anywhere moves the list
            // at once.
            .onChange(of: router.approvalRevision) { _, _ in Task { await load() } }
            // Followed only while the app is in front.
            .task(id: [scenePhase == .active ? "active" : "inactive"] + sections.compiling.map(\.id)) {
                await followCompiling()
            }
            .onChange(of: router.pendingTarget) { _, target in consumeRouterTarget(target) }
            .onAppear { consumeRouterTarget(router.pendingTarget) }
        }
    }

    @ViewBuilder
    private func destination(for route: WatchesRoute) -> some View {
        switch route {
        case .watch(let watchId, let firingSeq):
            let approvalId = pendingApprovalId(forWatch: watchId, in: sections)
            WatchDetailView(
                watchId: watchId,
                name: nameFor(watchId),
                watch: watches.first { $0.id == watchId },
                firingSeq: firingSeq,
                onReviewRequest: approvalId.map { id in { path.append(.approval(id)) } }
            )
        case .approval(let approvalId):
            PrivacySubscriptionApprovalDetailView(approvalId: approvalId) {
                Task {
                    await load()
                    await store.refreshPrivacyPendingCount()
                }
            }
        case .compiling(let request):
            WatchCompilingView(request: request) { await settle(request) }
        case .document(let route):
            DocumentDetailView(documentId: route.documentId, presetTitle: route.title, focusItemId: route.itemId)
        }
    }

    private func dismiss(_ request: WatchAgentRequest) {
        // Bounded: the gateway itself stops listing a request after a while.
        dismissedRequests = (dismissedRequests.split(separator: "\n").map(String.init) + [request.id])
            .suffix(100).joined(separator: "\n")
    }

    /// Accept what changed under every watch Omnesis stopped, and resume them.
    private func restampAll() async {
        guard !restamp.running, let client = store.watches else { return }
        restamp = WatchesRestampState(running: true)
        do {
            restamp = try await WatchesRestampState(outcome: watchRestampSummary(client.restampAllWatches()))
        } catch {
            restamp = WatchesRestampState(
                failure: watchActionFailure(error, fallback: String(localized: "The watches could not be re-stamped."))
            )
        }
        await load()
    }

    private func select(_ selection: WatchesListSelection) {
        switch selection {
        case .watch(let watchId): path.append(.watch(watchId: watchId, firingSeq: nil))
        case .approval(let approvalId): path.append(.approval(approvalId))
        case .compiling(let request): path.append(.compiling(WatchCompilingRoute(request)))
        }
    }

    /// The watch's title if the listing has arrived, else its id.
    ///
    /// A deep link can land before the list does — the tap is what brought the
    /// app to the foreground — and a title that waited would be blank for the
    /// first second of the screen the person came to read.
    private func nameFor(_ watchId: String) -> String {
        watches.first { $0.id == watchId }.map(watchDisplayTitle) ?? watchId
    }

    private func consumeRouterTarget(_ target: PushTarget?) {
        guard let target else { return }
        switch target {
        case .watch(let watchId):
            router.consume()
            // Nothing marked on it: the agent said it installed or rewrote
            // this watch, and the person is here to read what it will do.
            path = [.watch(watchId: watchId, firingSeq: nil)]
        case .watchFiring(let watchId, let firingKey):
            router.consume()
            // Replace rather than append: repeated taps on banners from the
            // same watch should land on it once, not stack a chain of the same
            // screen behind the person.
            //
            // The key resolves to the firing the banner was about, so the
            // landing is that line rather than the watch in general. A key
            // this app cannot read still lands on the watch — a screen with
            // nothing marked on it, which is the honest answer, and the same
            // one someone gets by opening the watch themselves.
            path = [
                .watch(
                    watchId: watchId,
                    firingSeq: WatchFiringKey.seq(in: firingKey, forWatch: watchId)
                ),
            ]
        case .watchFiringItem(let watchId, let firingKey, let item):
            router.consume()
            // The item is what the banner was about, so it is what opens; the
            // firing's line sits behind it, one step back.
            path = [
                .watch(
                    watchId: watchId,
                    firingSeq: WatchFiringKey.seq(in: firingKey, forWatch: watchId)
                ),
                .document(item),
            ]
        case .privacyApproval, .accessAuthorization, .pairingRequests, .deviceJoined, .tailscaleJoinRequests, .agentAnswer,
             .sourcePermission, .task, .taskJournal:
            // Not ours — HomeView routes each push to its owning section, and
            // that section consumes it.
            break
        }
    }

    private func load() async {
        guard let client = store.watches else {
            loading = false
            // Nil during the brief unpair → re-pair gap. Routing through the
            // unreachable bucket gets the shared Retry / Open settings
            // affordances rather than a bare empty list.
            loadError = URLError(.cannotConnectToHost)
            return
        }
        loading = true
        defer { loading = false }
        // The requests and approvals are best-effort: a gateway that serves
        // neither still lists its watches, and one read failing keeps what the
        // list last showed rather than emptying a group.
        async let listed = client.listWatches()
        async let approvals = pendingWatchApprovals()
        async let agentRequests = try? client.listAgentRequests()
        do {
            watches = try await listed
            loadError = nil
        } catch {
            loadError = error
        }
        if let approvals = await approvals { pendingApprovals = approvals }
        if let agentRequests = await agentRequests { requests = agentRequests }
    }

    /// The watch requests waiting for the owner, or nil when they could not be
    /// read. A gateway without the route has none.
    private func pendingWatchApprovals() async -> [PrivacySubscriptionApprovalSummary]? {
        guard let privacy = store.privacy else { return nil }
        do {
            return try await privacy.listSubscriptionApprovals(status: "pending", limit: 50).approvals
        } catch GatewayClient.Error.notFound {
            return []
        } catch {
            return nil
        }
    }

    /// While a request compiles, re-reads the requests every few seconds; when
    /// one leaves, it became an approval or a watch, so everything is re-read.
    private func followCompiling() async {
        guard scenePhase == .active, !sections.compiling.isEmpty, let client = store.watches else { return }
        while !Task.isCancelled {
            do { try await Task.sleep(for: .seconds(4)) } catch { return }
            guard let latest = try? await client.listAgentRequests() else { continue }
            let before = Set(requests.filter(\.isCompiling).map(\.id))
            let after = Set(latest.filter(\.isCompiling).map(\.id))
            if before.subtracting(after).isEmpty {
                requests = latest
            } else {
                await load()
            }
        }
    }

    /// A compile this list opened has ended: the page turns into what the
    /// request became — the approval it waits on, or the watch. A request
    /// that ended without a watch keeps its page, which says why; one this
    /// list cannot follow to what it became returns to the list.
    ///
    /// The watch can be listed a moment after its compile reports the end, so
    /// the list is read a few times first.
    private func settle(_ request: WatchCompilingRoute) async {
        for attempt in 0 ..< 3 {
            if attempt > 0 {
                do { try await Task.sleep(for: .seconds(2)) } catch { return }
            }
            await load()
            guard path.last == .compiling(request) else { return }
            guard let watchId = request.watchId else { break }
            if let approvalId = pendingApprovalId(forWatch: watchId, in: sections) {
                path[path.count - 1] = .approval(approvalId)
                return
            }
            if watches.contains(where: { $0.id == watchId }) {
                path[path.count - 1] = .watch(watchId: watchId, firingSeq: nil)
                return
            }
        }
        if path.last == .compiling(request) { path.removeLast() }
    }
}

@available(iOS 17.0, *)
enum WatchesRoute: Hashable {
    /// One watch's ledger. `firingSeq` is set when a notification tap brought
    /// the reader here and named which firing it was about; nil when they
    /// opened the watch themselves and no one line is the point.
    case watch(watchId: String, firingSeq: Int?)
    /// A watch request waiting for the owner.
    case approval(String)
    /// An agent's request that is not a watch: still compiling, followed
    /// live, or ended without one.
    case compiling(WatchCompilingRoute)
    /// A document opened at the item a firing was reached through.
    case document(DocumentRoute)
}

/// What a row in the list opens.
enum WatchesListSelection: Equatable {
    case watch(String)
    case approval(String)
    case compiling(WatchAgentRequest)
}

/// The list, separated from the fetch so a preview can render every state
/// without a gateway. Same split as `TriggersListContent`, for the same reason:
/// a screen nobody can render is a screen nobody critiques.
@available(iOS 17.0, *)
struct WatchesListContent: View {
    let sections: WatchesListSections
    let loading: Bool
    let loadError: Error?
    let onSelect: (WatchesListSelection) -> Void
    let onRetry: () -> Void
    /// No model is assigned to turn requests into watches.
    var compilerMissing = false
    var restamp = WatchesRestampState()
    var onRestampAll: () -> Void = {}
    var onDismissRequest: (WatchAgentRequest) -> Void = { _ in }
    /// Fixed for snapshots; the live list counts compiles up on its own.
    var now: Date?

    var body: some View {
        VStack(spacing: 0) {
            if compilerMissing { WatchCompilerMissingNotice() }
            list
        }
        .background(Theme.bgPrimary.ignoresSafeArea())
    }

    private var list: some View {
        Group {
            if let loadError, sections.isEmpty {
                GatewayErrorView(context: "load watches", error: loadError, onRetry: onRetry)
            } else if loading, sections.isEmpty {
                LoadingSkeleton(style: .list).page
            } else if sections.isEmpty {
                WatchesEmptyState()
            } else {
                List {
                    if sections.driftedCount > 0 || restamp.hasOutcome {
                        Section {
                            WatchesDriftNotice(count: sections.driftedCount, state: restamp, onRestampAll: onRestampAll)
                        }
                        .listRowBackground(Theme.bgPrimary)
                    }
                    if !sections.needsApproval.isEmpty {
                        Section {
                            ForEach(sections.needsApproval) { item in
                                row { needsApprovalRow(item) } action: { onSelect(selection(for: item)) }
                            }
                        } header: {
                            WatchesGroupHeader(
                                title: String(localized: "Needs approval"),
                                count: sections.needsApproval.count
                            )
                        }
                    }
                    if !sections.compiling.isEmpty {
                        Section {
                            ForEach(sections.compiling) { request in
                                row { WatchCompilingRow(request: request, now: now) } action: {
                                    onSelect(.compiling(request))
                                }
                            }
                        } header: {
                            WatchesGroupHeader(title: String(localized: "Compiling"), count: sections.compiling.count)
                        }
                    }
                    // The watches themselves carry no heading: each row states
                    // its own status, and order says the rest.
                    Section {
                        ForEach(sections.watches) { watch in
                            row { WatchRow(watch: watch) } action: { onSelect(.watch(watch.id)) }
                        }
                    }
                    if !sections.notCompiled.isEmpty {
                        Section {
                            ForEach(sections.notCompiled) { request in
                                row { WatchNotCompiledRow(request: request) } action: {
                                    onSelect(.compiling(request))
                                }
                                .swipeActions(edge: .trailing) {
                                    Button("Dismiss") { onDismissRequest(request) }
                                }
                                .contextMenu {
                                    Button("Dismiss request", systemImage: "xmark") { onDismissRequest(request) }
                                }
                            }
                        } header: {
                            WatchesGroupHeader(
                                title: String(localized: "Not compiled"),
                                count: sections.notCompiled.count
                            )
                        }
                    }
                    if !sections.past.isEmpty {
                        Section {
                            ForEach(sections.past) { watch in
                                row { WatchRow(watch: watch) } action: { onSelect(.watch(watch.id)) }
                            }
                        } header: {
                            WatchesGroupHeader(title: String(localized: "Past"), count: sections.past.count)
                        }
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
            }
        }
        .frame(maxHeight: .infinity)
    }

    @ViewBuilder
    private func needsApprovalRow(_ item: WatchesNeedsApprovalItem) -> some View {
        switch item {
        case .request(let approval, let watch):
            WatchApprovalRequestRow(approval: approval, watch: watch, now: now)
        case .pendingWatch(let watch), .taskConfirmation(let watch):
            WatchRow(watch: watch, chip: .needsApproval)
        case .instructionChange(let watch):
            WatchRow(watch: watch, chip: .changeNeedsApproval)
        }
    }

    /// A row that waits on an approval opens it; one whose approval this list
    /// could not name opens the watch, whose page says it waits.
    private func selection(for item: WatchesNeedsApprovalItem) -> WatchesListSelection {
        if let approvalId = item.approvalId { return .approval(approvalId) }
        return .watch(item.watch?.id ?? item.id)
    }

    private func row(@ViewBuilder _ label: () -> some View, action: @escaping () -> Void) -> some View {
        Button(action: action, label: label)
            .listRowBackground(Theme.bgPrimary)
            // The rule between two rows carries the same side insets as the
            // row content, matching the Privacy activity feed. The list insets
            // the row, so the row itself carries no horizontal padding.
            .listRowInsets(
                EdgeInsets(
                    top: 0,
                    leading: Theme.Spacing.lg,
                    bottom: 0,
                    trailing: Theme.Spacing.lg
                )
            )
            .listRowSeparatorTint(Theme.borderLight)
    }
}

/// The one indicator on a row that carries a colour.
///
/// The indicators beside it are facts about the watch and are deliberately
/// quiet. This is not a fact but a request — the watch has been looking at
/// things for a week and admitting none of them, or it is waking an agent
/// through a record that is gone — and it carries the numbers that say so, so
/// the row states the case rather than merely labelling it.
@available(iOS 17.0, *)
struct WatchVerdictMark: View {
    let label: String
    let because: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Theme.warning.opacity(0.14), in: Capsule())
                .foregroundStyle(Theme.warning)
            Text(because)
                .font(.caption2)
                .foregroundStyle(Theme.textSecondary)
                .lineLimit(2)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One fact about a watch, small enough that two of them fit on a row.
///
/// Deliberately unstyled by state: neither who asked nor where a firing goes is
/// good or bad news, and colouring them would compete with the status chip,
/// which is the one thing on the row that does report a state.
@available(iOS 17.0, *)
struct WatchIndicator: View {
    let text: String

    var body: some View {
        Text(text)
            .font(.caption2)
            .lineLimit(1)
            .truncationMode(.tail)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Theme.textSecondary.opacity(0.12), in: Capsule())
            .foregroundStyle(Theme.textSecondary)
    }
}

@available(iOS 17.0, *)
private struct WatchesEmptyState: View {
    var body: some View {
        // Named as something to do rather than as an absence: this screen cannot create one,
        // so an empty state that only said "none" would leave the reader with nowhere to go.
        // Asking is also the route a reader holding a phone can actually take — installing a
        // DSL file from a terminal is the other way in, and not one available from here.
        Text("No watches yet. Ask Omnesis to keep an eye on something.")
            .font(.subheadline)
            .multilineTextAlignment(.center)
            .foregroundStyle(Theme.textSecondary)
            .padding(.horizontal, 32)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

// MARK: - Previews

#if DEBUG

@available(iOS 17.0, *)
#Preview("WatchesListContent — populated") {
    NavigationStack {
        WatchesListContent(
            sections: PreviewMocks.watchesSectionsWithDecisions,
            loading: false,
            loadError: nil,
            onSelect: { _ in },
            onRetry: {}
        )
        .navigationTitle("Watches")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Theme.bgPrimary, for: .navigationBar)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchesListContent — empty") {
    NavigationStack {
        WatchesListContent(
            sections: WatchesListSections(),
            loading: false,
            loadError: nil,
            onSelect: { _ in },
            onRetry: {}
        )
        .navigationTitle("Watches")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchesListContent — error") {
    NavigationStack {
        WatchesListContent(
            sections: WatchesListSections(),
            loading: false,
            loadError: URLError(.cannotConnectToHost),
            onSelect: { _ in },
            onRetry: {}
        )
        .navigationTitle("Watches")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}
#endif
#endif

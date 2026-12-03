// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI
import UIKit

/// A sheet the queue asked for that never appeared, kept so its retry turn can
/// ask for it again.
@available(iOS 17.0, *)
private enum StalledHomeSheet {
    case settings(SettingsDestination)
    case accessAuthorization(AccessAuthorizationPresentation)
    case privacyApproval(PrivacyApprovalPresentation)
}

/// One review sheet: opened on a scanned code, on the code form, or straight
/// onto a request the overview lists as waiting.
@available(iOS 17.0, *)
private struct AccessAuthorizationPresentation: Identifiable {
    let id = UUID()
    let initialCode: String?
    var requestId: String?
}

/// One waiting privacy decision, opened by the app rather than by the owner.
@available(iOS 17.0, *)
private struct PrivacyApprovalPresentation: Identifiable {
    let id: String
}

// MARK: - Deferred presentations

@available(iOS 17.0, *)
extension HomeView {
    /// Keeps the deferred-presentation queue moving: requests arrive from
    /// routers and the store, and turns pass as the gate opens and the screen
    /// frees. Kept apart from `homeChrome` so neither chain is too long for
    /// the type checker.
    private func tracksDeferredPresentations(_ content: some View) -> some View {
        content
            .onChange(of: router.navigationRevision) { _, _ in
                // A mounted destination can consume the target before home
                // observes it. The revision still closes the menu in that case.
                menuOpen = false
                invalidateAutomaticForegroundWork()
            }
            .onChange(of: router.approvalRevision) { _, _ in consumePendingPrivacyApproval() }
            .onChange(of: router.pendingTarget) { _, target in
                guard target != nil else { return }
                requestDeferred(.pushTarget)
            }
            .onChange(of: store.relayPushConsentRequest) { _, request in
                // A request that arrives or goes while setup is open adds or drops its step.
                store.phoneSetup.syncAutomaticSteps()
                if request == nil {
                    store.phoneSetup.withdrawDeferredPresentation(.relayConsent)
                    store.phoneSetup.finishDeferredPresentation(.relayConsent)
                    presentDeferred()
                } else {
                    requestDeferred(.relayConsent)
                }
            }
            .onChange(of: store.phoneSetup.isGateActive) { _, _ in
                presentDeferred()
            }
            .onChange(of: screen) { old, new in
                guard new.isFree else { return }
                store.phoneSetup.settleDeferredPresentations(on: new)
                // A sheet that just closed presents the next one from its dismissal.
                guard DeferredPresentationQueue.presentsWhenScreenChanges(from: old, to: new) else { return }
                presentDeferred()
            }
    }

    /// What home has on screen, as the deferred-presentation queue reads it.
    private var screen: DeferredPresentationScreen {
        DeferredPresentationScreen(
            settings: settingsDestination != nil,
            accessAuthorization: accessAuthorizationPresentation != nil,
            privacyApproval: privacyApprovalPresentation != nil,
            privacyLookup: privacyApprovalDiscovery.inFlight,
            capture: showCapture || unifiedCapture,
            relayConsent: store.relayPushConsentRequest != nil
        )
    }

    /// Whether anything home presents is on screen.
    private var isScreenFree: Bool {
        if case .privacyApproval? = router.pendingTarget {
            return !screen.hasSheet && !screen.privacyLookup && !awaitingApprovalSheetDismissal
        }
        return screen.isFree && !awaitingApprovalSheetDismissal
    }

    private func closeHomeSheets() {
        settingsDestination = nil
        accessAuthorizationPresentation = nil
        privacyApprovalPresentation = nil
    }

    private func requestDeferred(_ presenter: DeferredPresenter) {
        let gateOpen = !store.phoneSetup.isGateActive
        guard DeferredPresentationQueue.admits(presenter, gateOpen: gateOpen, screenIsFree: isScreenFree) else { return }
        if presenter == .pushTarget {
            stalledSheet = nil
            if case .privacyApproval? = router.pendingTarget, gateOpen {
                // Keep the capture mounted beneath the requested review, including its recording.
                store.phoneSetup.finishDeferredPresentation(.capture)
            }
        }
        if presenter == .pushTarget, gateOpen, privacyApprovalDiscovery.inFlight {
            privacyApprovalLookupTask?.cancel()
            privacyApprovalDiscovery.cancel()
        }
        store.phoneSetup.requestDeferredPresentation(presenter)
        // Something the user just asked for replaces whatever sheet home has up.
        // That sheet is still leaving the screen, so the request presents from
        // its dismissal rather than now.
        if DeferredPresentationQueue.preempts(presenter, gateOpen: gateOpen), screen.hasSheet {
            closeHomeSheets()
            return
        }
        presentDeferred()
    }

    /// One of home's sheets has finished leaving the screen.
    private func sheetDidDismiss() {
        awaitingApprovalSheetDismissal = false
        presentDeferred()
    }

    /// Checks, once a sheet has had time to appear, that it did.
    private func scheduleStalledPresentationCheck() {
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(Int(DeferredPresentationQueue.appearanceTimeout * 1000) + 100))
            expireStalledPresentation()
        }
    }

    /// A sheet the queue asked for that never came up gives its turn back and
    /// is asked for once more. Nothing presented, so nothing will dismiss:
    /// the queue moves on straight away.
    private func expireStalledPresentation() {
        guard store.phoneSetup.expireUnappearedDeferredPresentation(on: screen) != nil else { return }
        if let settingsDestination {
            stalledSheet = .settings(settingsDestination)
        } else if let accessAuthorizationPresentation {
            stalledSheet = .accessAuthorization(accessAuthorizationPresentation)
        } else if let privacyApprovalPresentation {
            stalledSheet = .privacyApproval(privacyApprovalPresentation)
        }
        closeHomeSheets()
        Task { @MainActor in presentDeferred() }
    }

    /// Asks again for a sheet that stalled on this presenter's previous turn.
    private func resumeStalledSheet(for presenter: DeferredPresenter) -> Bool {
        switch (presenter, stalledSheet) {
        case (.pushTarget, .settings(let destination)?):
            settingsDestination = destination
        case (.pushTarget, .accessAuthorization(let presentation)?),
             (.accessAuthorization, .accessAuthorization(let presentation)?):
            accessAuthorizationPresentation = presentation
        case (.privacyApproval, .privacyApproval(let presentation)?),
             (.pushTarget, .privacyApproval(let presentation)?):
            privacyApprovalPresentation = presentation
        default:
            return false
        }
        stalledSheet = nil
        return true
    }

    /// Presents waiting automatic presentations one at a time, once phone setup
    /// has released the screen and nothing else is on it. A turn whose
    /// presentation has already gone ends first, so it cannot hold the queue,
    /// and a presenter that leaves nothing on screen hands the turn straight on.
    private func presentDeferred() {
        // A system voice entry opens over an in-app note without taking its draft.
        if pendingCaptureSurface != nil, showCapture, !unifiedCapture,
           !screen.hasSheet, !store.phoneSetup.isGateActive {
            store.phoneSetup.withdrawDeferredPresentation(.capture)
            _ = presentPendingCapture()
            return
        }
        store.phoneSetup.settleDeferredPresentations(on: screen)
        while let presenter = store.phoneSetup.nextDeferredPresentation(screenIsFree: isScreenFree) {
            guard !present(presenter) else { return }
            store.phoneSetup.finishDeferredPresentation(presenter)
        }
    }

    /// Returns whether the presenter put something on screen that closes later.
    /// A sheet it asks for is checked for appearing.
    private func present(_ presenter: DeferredPresenter) -> Bool {
        let presented = resumeStalledSheet(for: presenter) || presentFresh(presenter)
        if presented, screen.hasSheet(for: presenter) {
            store.phoneSetup.markDeferredPresenting(presenter)
            scheduleStalledPresentationCheck()
        }
        if presented, presenter == .capture {
            // Capture is an overlay inside home: it is on screen at once.
            store.phoneSetup.deferredPresentationDidAppear(.capture)
        }
        return presented
    }

    private func presentFresh(_ presenter: DeferredPresenter) -> Bool {
        switch presenter {
        case .pushTarget: routePendingTarget()
        case .accessAuthorization: presentScannedAccessAuthorization()
        case .capture: presentPendingCapture()
        case .relayConsent: store.relayPushConsentRequest != nil
        case .privacyApproval: startPrivacyApprovalLookup()
        case .composerFocus: focusComposer()
        }
    }

    private func routePendingTarget() -> Bool {
        guard let target = router.pendingTarget else { return false }
        menuOpen = false
        if case .privacyApproval(let approvalId) = target {
            _ = router.consume()
            privacyApprovalOffers.offered.insert(approvalId)
            pendingAutomaticApproval = nil
            privacyApprovalPresentation = PrivacyApprovalPresentation(id: approvalId)
            return true
        } else if target.opensDevices {
            _ = router.consume()
            // A device waiting for approval, however it asked, lands on Waiting for your OK,
            // over the devices it adds to.
            if case .pairingRequests(let requestId) = target { PendingPairingRequests.shared.requestOpen(focus: requestId) }
            if target == .tailscaleJoinRequests { PendingPairingRequests.shared.requestOpen(tailscale: true) }
            settingsDestination = .devices
            return true
        } else if case .accessAuthorization = target {
            _ = router.consume()
            accessAuthorizationPresentation = AccessAuthorizationPresentation(initialCode: nil)
            return true
        } else if case .sourcePermission(let sourceId, let affectedDeviceId, let sourceName, let affectedDeviceName) = target {
            _ = router.consume()
            settingsDestination = sourcePermissionDestination(
                sourceId: sourceId,
                affectedDeviceId: affectedDeviceId,
                sourceName: sourceName,
                affectedDeviceName: affectedDeviceName
            )
            return true
        }
        selection = homeTab(for: target)
        return false
    }

    private func presentPendingCapture() -> Bool {
        guard let surface = pendingCaptureSurface else { return false }
        pendingCaptureSurface = nil
        captureSurface = surface
        revealCapture()
        unifiedCapture = true
        return true
    }

    private func focusComposer() -> Bool {
        agentComposerFocusRequest &+= 1
        return false
    }

    /// Queue a QR handoff once HomeView exists. The root records these before
    /// a paired cold launch finishes constructing its home hierarchy.
    private func consumeAccessAuthorizationRequest() {
        guard accessAuthorizationRouter.requestCount > consumedAccessAuthorizationRequests else { return }
        consumedAccessAuthorizationRequests = accessAuthorizationRouter.requestCount
        requestDeferred(.accessAuthorization)
    }

    private func presentScannedAccessAuthorization() -> Bool {
        guard let pairing = store.pairing,
              let code = accessAuthorizationRouter.consume(
                  pairingKey: OmnesisApp.accessAuthorizationPairingKey(pairing)
              )
        else { return false }
        accessAuthorizationPresentation = AccessAuthorizationPresentation(initialCode: code)
        return true
    }
}

/// App home, post-onboarding. Renders the `HomeTab` sections (see
/// HomeTab.swift); the left-side `MainMenuDrawer` is the only
/// navigation chrome.
@available(iOS 17.0, *)
struct HomeView: View {
    @Environment(NotificationRouter.self) private var router
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var selection: HomeTab = .demoInitialOrAgent
    @State private var menuOpen: Bool = false
    /// Settings is one sheet with an optional initial push destination. The
    /// drawer gear opens its root; setup shortcuts can land one level deeper
    /// while preserving a visible back control to Settings.
    @State private var settingsDestination: SettingsDestination?
    /// Quick-capture presentation shared by the drawer row and the Lock
    /// Screen / Control Center control.
    @State private var showCapture: Bool = false
    /// Generic access-request notifications carry no request authority. A tap
    /// presents the code-gated owner flow; details remain hidden until the
    /// paired phone submits the short code shown by the MCP client.
    @State private var accessAuthorizationPresentation: AccessAuthorizationPresentation?
    /// A privacy decision that was already waiting when the app became active.
    /// `PrivacyApprovalAutoOpenPolicy` decides whether it may be offered.
    @State private var privacyApprovalPresentation: PrivacyApprovalPresentation?
    @State private var pendingAutomaticApproval: PrivacyApprovalHandoff?
    @State private var awaitingApprovalSheetDismissal = false
    /// One ledger read at a time. Dismissed reviews stay quiet until the next foreground.
    @State private var privacyApprovalDiscovery = PrivacyApprovalDiscovery()
    @State private var privacyApprovalLookupTask: Task<Void, Never>?
    @State private var privacyApprovalOffers = PrivacyApprovalOffers()
    /// Set while the scene is in the background, so the return to `.active`
    /// that follows can be told from the inactive-to-active flicker of a
    /// system alert, Control Center or an incoming-call banner.
    @State private var sceneWasBackgrounded = false
    @State private var captureSurface: NoteSurface = .app
    @State private var unifiedCapture = false
    /// `CaptureRouter.requestCount` values already turned into a
    /// presentation, so re-renders don't re-present.
    @State private var consumedCaptureRequests: Int = 0
    @State private var consumedAccessAuthorizationRequests: Int = 0
    @State private var consumedForegroundRequest: Int = 0
    @State private var agentComposerFocusRequest: Int = 0
    @State private var automaticForegroundTask: Task<Void, Never>?
    /// The surface a queued capture request opens.
    @State private var pendingCaptureSurface: NoteSurface?
    @State private var stalledSheet: StalledHomeSheet?
    private struct ApprovalSignalWatch: Equatable {
        let active: Bool
        let pairing: Pairing?
        let connected: Bool
    }

    private let captureRouter = CaptureRouter.shared
    private let accessAuthorizationRouter = AccessAuthorizationDeepLinkRouter.shared

    init() {
        // Match the navigation bar to the page background so the headers
        // don't look like a separate strip.
        let navAppearance = UINavigationBarAppearance()
        navAppearance.configureWithOpaqueBackground()
        navAppearance.backgroundColor = Theme.UIKit.bgPrimary
        navAppearance.titleTextAttributes = [
            .foregroundColor: Theme.UIKit.textPrimary,
        ]
        navAppearance.largeTitleTextAttributes = [
            .foregroundColor: Theme.UIKit.textPrimary,
        ]
        navAppearance.shadowColor = .clear
        UINavigationBar.appearance().standardAppearance = navAppearance
        UINavigationBar.appearance().scrollEdgeAppearance = navAppearance
        UINavigationBar.appearance().compactAppearance = navAppearance
    }

    private func closeCapture() {
        unifiedCapture = false
        showCapture = false
    }

    var body: some View {
        tracksDeferredPresentations(homeChrome)
            .publishesFoldHinge()
    }

    private var homeChrome: some View {
        // The menu is the layer underneath; the section is what moves. The
        // container owns the whole choreography, including the drag that
        // reveals the menu from anywhere in the leading
        // `MenuReveal.gestureFraction` of the screen, whichever section is on
        // show.
        MenuRevealContainer(isOpen: $menuOpen) {
            MainMenuDrawer(
                isOpen: $menuOpen,
                selection: $selection,
                onOpenSettings: {
                    settingsDestination = store.statusSnapshot?.modelHealth?.needsAttention == true
                        ? .models(initialRole: nil) : .root
                },
                onSelectDestination: closeCapture
            )
        } content: {
            ZStack {
                // Attached to the section rather than the whole container so
                // the banner travels with the app it is reporting on, instead
                // of hanging over the menu. Stacked above the section rather
                // than set as a `.safeAreaInset`: every section is a
                // NavigationStack, which does not pass an outer inset on to its
                // content, so an inset banner sat over the section's top
                // controls — the menu button among them — instead of above
                // them. With no banner the section still meets the top edge
                // and keeps its safe area.
                VStack(spacing: 0) {
                    HomeTopBanners(onReviewAccess: reviewPendingAccessRequest) { settingsDestination = $0 }
                    sectionContent
                }

                // Quick capture rises over the section rather than being
                // presented as a full-screen cover. It still arrives from the
                // bottom, but a cover is its own presentation OUTSIDE this
                // container: the swipe that reveals the menu from every other
                // surface would do nothing on it, and the only way back would be
                // the Cancel button. Inside the container it is a surface like
                // any other.
                if showCapture {
                    CaptureView(surface: .app, onClose: { showCapture = false }, suspended: unifiedCapture)
                        .environment(store)
                        .opacity(unifiedCapture ? 0 : 1)
                        .allowsHitTesting(!unifiedCapture)
                        .accessibilityHidden(unifiedCapture)
                        .transition(.move(edge: .bottom))
                }
                if unifiedCapture {
                    CaptureView(
                        surface: captureSurface,
                        onClose: { unifiedCapture = false },
                        unified: true,
                        onAsk: { text in
                            store.agent.newConversation()
                            store.agent.composerDraft = text
                            selection = .agent
                            closeCapture()
                            Task { await store.agent.sendComposerDraft(text) }
                        }
                    )
                    .environment(store)
                    .transition(.move(edge: .bottom))
                }
            }
            .animation(.easeInOut(duration: 0.28), value: showCapture)
            .animation(.easeInOut(duration: 0.28), value: unifiedCapture)
        }
        // Lets a gateway-error placeholder deep within any section (e.g.
        // the agent's "no model assigned" first-run state) jump straight
        // to Settings → Configure Models, where the assignment is made.
        // HomeView owns the single Settings-sheet presentation so this route
        // and the drawer gear share the same navigation hierarchy.
        .environment(\.openModelSettings) {
            settingsDestination = .models(initialRole: nil)
            withAnimation(MenuReveal.openCloseAnimation) { menuOpen = false }
        }
        .sheet(
            item: $settingsDestination,
            onDismiss: {
                Task { await store.refreshGatewayStats() }
                sheetDidDismiss()
            },
            content: { destination in
                SettingsView(initialDestination: destination)
                    .environment(store)
                    .omnesisColorScheme()
                    .onAppear { store.phoneSetup.deferredPresentationDidAppear(.pushTarget) }
            }
        )
        .sheet(
            item: $accessAuthorizationPresentation,
            onDismiss: {
                // Whatever was decided, the banner must describe what is still
                // waiting rather than the request just reviewed.
                Task { await store.refreshPendingAccessRequests() }
                sheetDidDismiss()
            },
            content: { presentation in
                Group {
                    if let requestId = presentation.requestId {
                        AccessAuthorizationSheet(requestId: requestId)
                    } else {
                        AccessAuthorizationSheet(initialCode: presentation.initialCode)
                    }
                }
                .environment(store)
                .omnesisColorScheme()
                .onAppear {
                    store.phoneSetup.deferredPresentationDidAppear(.accessAuthorization)
                    store.phoneSetup.deferredPresentationDidAppear(.pushTarget)
                }
            }
        )
        .sheet(item: $privacyApprovalPresentation, onDismiss: sheetDidDismiss) { presentation in
            PrivacyApprovalSheet(approvalId: presentation.id) {
                privacyApprovalPresentation = nil
                store.phoneSetup.requestDeferredPresentation(.privacyApproval)
            }
            .id(presentation.id)
            .environment(store)
            .omnesisColorScheme()
            .onAppear {
                store.phoneSetup.deferredPresentationDidAppear(.privacyApproval)
                store.phoneSetup.deferredPresentationDidAppear(.pushTarget)
            }
        }
        .onChange(of: store.pairing) { _, _ in
            privacyApprovalLookupTask?.cancel()
            privacyApprovalDiscovery.cancel()
            privacyApprovalOffers.beginForeground()
            privacyApprovalPresentation = nil
            pendingAutomaticApproval = nil
            consumePendingPrivacyApproval()
        }
        .task(id: ApprovalSignalWatch(active: scenePhase == .active, pairing: store.pairing, connected: store.wsConnected)) {
            guard scenePhase == .active, let client = store.privacy else { return }
            await client.observeApprovalChanges {
                guard !Task.isCancelled, store.privacy === client else { return }
                router.approvalAvailable()
            }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background:
                privacyApprovalLookupTask?.cancel()
                privacyApprovalDiscovery.cancel()
                pendingAutomaticApproval = nil
                awaitingApprovalSheetDismissal = false
                sceneWasBackgrounded = true
                store.phoneSetup.appDidEnterBackground()
            case .active where sceneWasBackgrounded:
                sceneWasBackgrounded = false
                privacyApprovalOffers.beginForeground(visibleApprovalId: privacyApprovalPresentation?.id)
                // Today's page may have changed while away — a note turned
                // into tasks, or the day itself rolled over.
                Task { await store.refreshTasksTodayCount() }
                if store.relayPushConsentRequest != nil {
                    requestDeferred(.relayConsent)
                }
                consumePendingPrivacyApproval()
            case .active:
                consumePendingPrivacyApproval()
            default:
                break
            }
        }
        // Lets a section jump into a conversation (a task's history names the
        // conversation that changed it): flip to the Agent section FIRST (the
        // drawer's conversation rows use the same ordering — resuming from a
        // non-Agent section would load the transcript off-screen), then
        // resume the thread.
        .environment(\.openAgentConversation) { conversationId in
            invalidateAutomaticForegroundWork()
            selection = .agent
            withAnimation(MenuReveal.openCloseAnimation) { menuOpen = false }
            Task { await store.agent.resumeConversation(id: conversationId) }
        }
        // Quick-capture seam: the drawer opens the surface through this
        // action; the Lock Screen / Control Center control lands in
        // `CaptureRouter` and is folded into the same presentation.
        .environment(\.openCapture) {
            invalidateAutomaticForegroundWork()
            captureSurface = .app
            unifiedCapture = false
            showCapture = true
        }

        .onChange(of: captureRouter.requestCount) { _, _ in
            invalidateAutomaticForegroundWork()
            consumeCaptureRequests()
        }
        .onChange(of: accessAuthorizationRouter.requestCount) { _, _ in
            invalidateAutomaticForegroundWork()
            consumeAccessAuthorizationRequest()
        }
        .onChange(of: store.foregroundConversationRequest) { _, _ in
            consumeForegroundConversationRequest()
        }
        .onChange(of: selection) { _, tab in
            // Picking a destination is leaving capture. The drawer is reachable
            // from it now, so a section chosen there has to actually arrive
            // rather than land behind the capture surface.
            closeCapture()
            store.homeTabChanged(tab)
        }
        .onOpenURL { url in
            handleCaptureURL(url)
        }
        .tint(Theme.accent)
        .omnesisColorScheme()
        .onChange(of: menuOpen) { _, nowOpen in
            if nowOpen {
                UIApplication.shared.sendAction(
                    #selector(UIResponder.resignFirstResponder),
                    to: nil, from: nil, for: nil
                )
            }
        }
        // Push-notification taps land in NotificationRouter. We watch
        // it at the HomeView level and flip the active section to the
        // target's destination BEFORE that section's view consumes the
        // target — otherwise the user lands on whichever section they
        // had open last and the deep link silently goes nowhere. The
        // flip is unconditional: `homeTab(for:)` is total, and never
        // waits on the app's mirror of `/status` (see HomeTab.swift).
        .onAppear {
            // A turn left over from before this view went away ends here.
            store.phoneSetup.settleDeferredPresentations(on: screen)
            // A target can already be pending when this view (re)appears
            // — e.g. it landed while onboarding was still on screen.
            if router.pendingTarget != nil {
                requestDeferred(.pushTarget)
            }
            if store.relayPushConsentRequest != nil {
                requestDeferred(.relayConsent)
            }
            // A capture request can predate this view (cold launch from
            // the Lock Screen / Control Center control) — consume it on
            // first render.
            consumeCaptureRequests()
            consumeAccessAuthorizationRequest()
            consumePendingPrivacyApproval()
            store.homeTabChanged(selection)
            consumeForegroundConversationRequest()
        }
    }

    /// Open the review sheet on a request the banner named, without a code.
    private func reviewPendingAccessRequest(_ request: AccessPendingRequest) {
        invalidateAutomaticForegroundWork()
        // Only one sheet can be up. The owner asked for this one, so a
        // decision that opened itself gives way.
        privacyApprovalPresentation = nil
        accessAuthorizationPresentation = AccessAuthorizationPresentation(
            initialCode: nil,
            requestId: request.id
        )
    }

    private func sourcePermissionDestination(
        sourceId: String,
        affectedDeviceId: String?,
        sourceName: String?,
        affectedDeviceName: String?
    )
        -> SettingsDestination {
        switch SourcePermissionTapRoute.resolve(
            affectedDeviceId: affectedDeviceId,
            currentDeviceId: store.pairing?.deviceId
        ) {
        case .local: .permissions(sourceId: sourceId)
        case .remote:
            .remotePermissions(
                sourceId: sourceId,
                deviceId: affectedDeviceId ?? "unknown-device",
                sourceName: sourceName ?? "Mobile source",
                deviceName: affectedDeviceName
                    ?? affectedDeviceId.flatMap { store.deviceNamesById[$0] }
                    ?? "Another paired device"
            )
        }
    }

    /// Apply one automatic foreground destination. Explicit push/capture
    /// routing already queued at this point wins; a destination arriving
    /// later wins through its existing onChange handler and the coordinator's
    /// explicit-session generation.
    private func consumeForegroundConversationRequest() {
        #if DEBUG
        // Store-artwork and landing-page automation intentionally chooses a
        // section. The normal cold-launch conversation arbiter must not race
        // that explicit DEBUG-only route back to Agent.
        if ProcessInfo.processInfo.environment["DEMO_INITIAL_TAB"] != nil {
            return
        }
        #endif
        guard let request = store.foregroundConversationRequest,
              request.id > consumedForegroundRequest else { return }
        consumedForegroundRequest = request.id
        guard let action = ForegroundNavigationArbiter.automaticAction(
            request.action,
            pushPending: !router.allowsAutomaticNavigation(since: request.navigationRevision),
            capturePending: showCapture || unifiedCapture || captureRouter.isFresh()
        ) else { return }

        switch action {
        case .preserve:
            return
        case .resume(let id):
            selection = .agent
            automaticForegroundTask?.cancel()
            automaticForegroundTask = Task { @MainActor in
                await Task.yield()
                guard !Task.isCancelled,
                      router.allowsAutomaticNavigation(since: request.navigationRevision),
                      !showCapture, !unifiedCapture,
                      !captureRouter.isFresh() else { return }
                await store.agent.resumeConversation(id: id)
            }
        case .fresh:
            selection = .agent
            store.agent.newConversation()
            // A focused composer raises the keyboard, so it waits its turn.
            requestDeferred(.composerFocus)
        }
    }

    /// Judge freshness when Home first sees a request. Fresh requests wait through setup;
    /// pre-pairing requests first seen minutes later are ignored.
    private func consumeCaptureRequests() {
        guard captureRouter.requestCount > consumedCaptureRequests else { return }
        consumedCaptureRequests = captureRouter.requestCount
        handleCaptureRequest(isFresh: captureRouter.isFresh(), surface: NoteSurface(rawValue: captureRouter.lastSurfaceSlug) ?? .app)
    }

    /// Offer a waiting privacy decision on foreground entry or an approval invalidation.
    /// `PrivacyApprovalAutoOpenPolicy` carries the rule. The gate is re-checked
    /// after the ledger read because a notification tap can land while that
    /// request is in flight — and can be consumed by its destination before
    /// the read returns, which is why the router's consumption trace is read
    /// against the moment the lookup began rather than only what is pending.
    private func consumePendingPrivacyApproval() {
        if privacyApprovalDiscovery.inFlight {
            _ = privacyApprovalDiscovery.request()
            return
        }
        if settingsDestination != nil {
            _ = startPrivacyApprovalLookup()
        } else {
            requestDeferred(.privacyApproval)
        }
    }

    /// Starts looking up a waiting decision to offer. Returns whether the
    /// lookup started; it presents the decision when one is confirmed open.
    private func startPrivacyApprovalLookup() -> Bool {
        if let pendingAutomaticApproval {
            self.pendingAutomaticApproval = nil
            guard pendingAutomaticApproval.isCurrent(
                pairing: store.pairing, navigationRevision: router.navigationRevision,
                capturePending: showCapture || unifiedCapture || captureRouter.isFresh()
            ), !store.phoneSetup.isGateActive else { return false }
            privacyApprovalOffers.offered.insert(pendingAutomaticApproval.approvalId)
            privacyApprovalPresentation = PrivacyApprovalPresentation(id: pendingAutomaticApproval.approvalId)
            return true
        }
        #if DEBUG
        // Store-artwork and landing-page automation intentionally chooses what
        // is on screen. A decision that opens itself must not race that.
        if ProcessInfo.processInfo.environment["DEMO_INITIAL_TAB"] != nil {
            return false
        }
        #endif
        // How many are waiting is not known until the ledger is read, so the
        // pre-check asks the rest of the question — is this app in a state
        // where a waiting decision could be offered at all — and stands in a
        // count of one until the real number arrives.
        let lookupStartedAt = Date()
        guard scenePhase == .active, !privacyApprovalDiscovery.inFlight,
              autoOpenPrivacyApprovalAllowed(pendingCount: 1, since: lookupStartedAt),
              let client = store.privacy else { return false }
        guard let generation = privacyApprovalDiscovery.request() else { return false }
        privacyApprovalLookupTask = Task { @MainActor in
            defer {
                if privacyApprovalDiscovery.finish(generation) == true { consumePendingPrivacyApproval() }
            }
            // A read that failed says nothing about the backlog, so the next
            // foreground tries again.
            guard let page = try? await client.listApprovals(status: "pending", limit: 50),
                  let waiting = privacyApprovalOffers.next(in: page.approvals)
            else { return }
            guard !Task.isCancelled, scenePhase == .active,
                  privacyApprovalDiscovery.owns(generation), store.privacy === client,
                  autoOpenPrivacyApprovalAllowed(pendingCount: page.totalCount, since: lookupStartedAt)
            else { return }
            let presentation = PrivacyApprovalPresentation(id: waiting.id)
            if settingsDestination != nil, let pairing = store.pairing {
                pendingAutomaticApproval = PrivacyApprovalHandoff(
                    approvalId: waiting.id, pairing: pairing, navigationRevision: router.navigationRevision
                )
                store.phoneSetup.requestDeferredPresentation(.privacyApproval)
                awaitingApprovalSheetDismissal = true
                settingsDestination = nil
                return
            }
            privacyApprovalOffers.offered.insert(waiting.id)
            privacyApprovalPresentation = presentation
            store.phoneSetup.markDeferredPresenting(.privacyApproval)
            scheduleStalledPresentationCheck()
        }
        return true
    }

    /// `since` is when the current lookup began: a push target consumed after
    /// that moment counts as an explicit destination even though nothing is
    /// pending any more.
    private func autoOpenPrivacyApprovalAllowed(pendingCount: Int, since lookupStartedAt: Date) -> Bool {
        PrivacyApprovalAutoOpenPolicy.shouldPresent(
            pendingCount: pendingCount,
            paired: store.pairing != nil,
            occupancy: PrivacyApprovalAutoOpenPolicy.Occupancy(
                alreadyPresenting: privacyApprovalPresentation != nil
                    || accessAuthorizationPresentation != nil
                    || store.phoneSetup.isGateActive,
                pushPending: router.pendingTarget != nil,
                pushRoutedMeanwhile: router.consumedSince(lookupStartedAt),
                capturePending: showCapture || unifiedCapture || captureRouter.isFresh()
            )
        )
    }

    /// Reveal capture for its control URL; ignore unrelated deep links.
    private func handleCaptureURL(_ url: URL) {
        guard CaptureRequestHandling.accepts(url) else { return }
        invalidateAutomaticForegroundWork()
        let slug = URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "surface" })?.value
        handleCaptureRequest(isFresh: true, surface: slug.flatMap(NoteSurface.init(rawValue:)) ?? .control)
    }

    /// Reveal capture when it is already open; otherwise queue it on `surface`.
    private func handleCaptureRequest(isFresh: Bool, surface: NoteSurface) {
        CaptureRequestHandling.handle(isFresh: isFresh, isPresented: unifiedCapture, reveal: revealCapture) {
            pendingCaptureSurface = surface
            requestDeferred(.capture)
        }
    }

    private func revealCapture() {
        menuOpen = false
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }

    private func invalidateAutomaticForegroundWork() {
        pendingAutomaticApproval = nil
        privacyApprovalLookupTask?.cancel()
        privacyApprovalDiscovery.cancel()
        automaticForegroundTask?.cancel()
        automaticForegroundTask = nil
        agentComposerFocusRequest = 0
    }

    @ViewBuilder
    private var sectionContent: some View {
        switch selection {
        case .agent: AgentView(
                menuOpen: $menuOpen,
                composerFocusRequest: agentComposerFocusRequest
            )
        case .search: SearchView(menuOpen: $menuOpen)
        case .sources: SourcesView(menuOpen: $menuOpen)
        case .people: PeopleView(menuOpen: $menuOpen)
        case .notes: NotesHistoryView(menuOpen: $menuOpen)
        // A standard section, reached from its drawer row or a push deep-link.
        // It mounts without consulting the app's mirror of /status so a queued
        // target lands even while that mirror is unresolved; against a gateway
        // without the routes it renders its own fetch error.
        case .privacy: PrivacyView(menuOpen: $menuOpen)
        // Available on every gateway that serves /tasks; the drawer row is
        // what reads the /status gate.
        case .tasks: TasksView(menuOpen: $menuOpen)
        // Ungated here even though the drawer row that browses to it is
        // experimental: a push deep-link must land while the app's mirror of
        // /status is unresolved, so the section has to mount to consume the
        // queued target.
        case .watches: WatchesView(menuOpen: $menuOpen)
        }
    }
}
#endif

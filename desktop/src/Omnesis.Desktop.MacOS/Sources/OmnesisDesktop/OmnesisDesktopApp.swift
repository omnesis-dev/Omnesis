// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

@main
struct OmnesisDesktopApp: App {
    @NSApplicationDelegateAdaptor(DesktopApplicationDelegate.self) private var applicationDelegate
    @State private var store = DesktopStore()
    @Environment(\.openWindow) private var openWindow

    /// Allow room for the title bar on small displays. Restored windows keep their saved size.
    static func initialSize(visible: CGSize?) -> CGSize {
        let preferred = CGSize(width: 1080, height: 740)
        guard let visible else { return preferred }
        return CGSize(
            width: min(preferred.width, max(860, visible.width - 32)),
            height: min(preferred.height, max(600, visible.height - 64))
        )
    }

    var body: some Scene {
        let initial = Self.initialSize(visible: NSScreen.main?.visibleFrame.size)
        let mainAction = openWindow
        let model = store
        // `openWindow` exists only inside a scene's body, so the actions are handed over here. The
        // delegate takes the first set and ignores every later evaluation of this body.
        let _ = applicationDelegate.configure(store: store, actions: DesktopStatusMenu.Actions(
            openMain: { mainAction(id: "main")
                NSApp.activate()
            },
            openSettings: { model.openSettings()
                mainAction(id: "main")
                NSApp.activate()
            },
            quit: { NSApp.terminate(nil) }
        ), router: DesktopActionRouter.shared)
        // One window: everything, Settings included, opens inside it.
        Window("Omnesis", id: "main") {
            DesktopRootView().environment(store).id(store.apiContextEpoch)
                .frame(minWidth: 860, minHeight: 600)
                .omnesisTheme(sceneManaged: true)
        }
            .defaultSize(width: initial.width, height: initial.height)
            .commands {
                CommandGroup(replacing: .appSettings) {
                    Button("Settings…") {
                        store.openSettings()
                        openWindow(id: "main")
                        NSApp.activate()
                    }.keyboardShortcut(",")
                }
                CommandGroup(replacing: .newItem) {
                    Button("New Conversation") {
                        DesktopActionRouter.shared.enqueue(question: nil)
                        openWindow(id: "main")
                    }.keyboardShortcut("n")
                }
            }
    }
}

struct DesktopRootView: View {
    @Environment(DesktopStore.self) private var store
    /// The person asked not to be reminded on every page that this Mac sleeps; Setup still says so.
    @AppStorage(DesktopSetupRepair.powerReminderKey) private var powerReminderOff = false
    private var accessHealth: DesktopSourceHealthMonitor {
        store.collectionHealth
    }

    private var accessIssues: [DesktopCollectionAccessIssue] {
        DesktopCollectionAccessIssue.resolve(
            sources: store.sources,
            devices: store.devices,
            statuses: accessHealth.statuses,
            catalog: store.sourceArtwork.catalog,
            localId: store.api?.connection.collectorDeviceId
        )
    }

    var body: some View {
        @Bindable var store = store
        Group {
            if store.awaitingUpdateRelaunch {
                VStack {
                    Text("Restart Omnesis to finish the update").font(.title2)
                    Button("Restart Omnesis") { store.reopenAsNewVersion() }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .disabled(store.reopeningUpdate)
                        .accessibilityIdentifier("update-relaunch")
                    if let failure = store.failure { DesktopInlineNotice(tone: .error, text: failure) }
                }.padding().navigationTitle("Omnesis")
            } else if store.installingAutomatically {
                VStack {
                    Text("Updating Omnesis").font(.title2)
                    DesktopUpdateProgressRow()
                }.frame(maxWidth: DesktopDesignTokens.Layout.readingWidth).padding().navigationTitle("Omnesis")
            } else if let restore = store.activeRestore {
                NavigationStack {
                    DesktopRestoreBackupView(flow: restore, atRoot: true)
                }.id(ObjectIdentifier(restore))
            } else if store.state.canOpenLibrary { libraryNavigation }
            else if store.showsStartingScreen { DesktopStartingView() }
            else {
                NavigationStack {
                    // Before the library opens, the setup screen shows its own state and failures.
                    DesktopOnboardingView()
                        // A page opened over setup names the window; this names it again afterwards.
                        .navigationTitle("Omnesis")
                        .modifier(DesktopRootPages())
                        .desktopPage(isPresented: $store.presentSettings) { DesktopSettingsView() }
                        .desktopPage(isPresented: $store.presentRestore) { DesktopRestoreBackupView(flow: DesktopRestoreBackupFlow(of: store)) }
                }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) { if !store.state.canOpenLibrary { DesktopHeldQuestionNotice() } }
        .onChange(of: DesktopActionRouter.shared.pending?.id, initial: true) {
            if DesktopActionRouter.shared.pending != nil { store.destination = .ask }
        }
        .onChange(of: store.state.canOpenLibrary) { if store.state.canOpenLibrary, store.presentSettings {
            store.presentSettings = false
            store.destination = .settings
        } }
        .onChange(of: store.state.canOpenLibrary) { if store.state.canOpenLibrary { store.presentRestore = false } }
        .omnesisTheme().omnesisWindowChrome()
    }

    private var availableUpdate: String? {
        guard store.destination != .setup, store.destination != .settings || store.settingsTab != "updates",
              store.failure == nil, !store.busy else { return nil }
        return store.updateSchedule?.notice(store.update)
    }

    // While an update owns the bridge, storage and route observations can expire.
    // The update itself still checks capacity before switching.
    private var showsSetupStrip: Bool {
        store.state.canOpenLibrary && store.destination != .setup &&
            !store.applyingUpdate && store.requiredSetupNeedsAction && !store.requiredSetupReady &&
            !(powerReminderOff && DesktopSetupRepair.first(in: store) == .power)
    }

    /// At most one calm strip above a page, and only when something needs the person. Setup itself
    /// shows the full checklist, so the strip stays off it.
    @ViewBuilder private var prerequisiteBanners: some View {
        if store.state.canOpenLibrary, store.destination != .setup {
            if showsSetupStrip {
                let power = DesktopSetupRepair.first(in: store) == .power
                DesktopStatusStrip(
                    kind: .attention,
                    text: DesktopSetupRepair.attentionTitle(in: store),
                    actionTitle: "Open Setup",
                    identifier: "required-setup",
                    dismissTitle: power ? "Don’t Remind Me" : nil,
                    dismiss: { powerReminderOff = true }
                ) { store.destination = .setup }
            } else if let issue = accessIssues.first {
                DesktopStatusStrip(
                    kind: .attention,
                    text: issue.message,
                    actionTitle: issue.target == nil ? "Open Sources" : "Give Access",
                    identifier: "access-issue"
                ) {
                    if let target = issue.target { store.accessFocus = target
                        store.presentAccess = true
                    } else { store.destination = .sources }
                }
            }
        }
    }

    private var libraryNavigation: some View {
        DesktopLibrarySplit(place: store.destination ?? DesktopStore.Destination.ask) {
            DesktopSidebar()
                .navigationSplitViewColumnWidth(min: 180, ideal: 216, max: 276)
                .background(DesktopTheme.sidebar)
        } detail: {
            VStack(spacing: 0) {
                // The strips have a row of their own above the page, so no column of a page ever starts or
                // scrolls under them.
                VStack(spacing: 0) {
                    prerequisiteBanners
                    failureBanner
                }
                .padding(.bottom, showsStrips ? DesktopDesignTokens.Space.medium : 0)
                .zIndex(1)
                page.frame(maxWidth: .infinity, maxHeight: .infinity).clipped()
            }.frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(DesktopTheme.canvas)
                .overlay(alignment: .bottomTrailing) {
                    if let version = availableUpdate, !showsStrips {
                        DesktopUpdateNotice(version: version) { review in
                            store.updateSchedule?.acknowledge(version)
                            if review { store.openSettings("updates") }
                        }
                        .padding(DesktopDesignTokens.Space.regular)
                    }
                }
                .modifier(DesktopRootPages())
                // Choosing another sidebar place starts that place fresh: its root is a new page,
                // and the pages pushed over the previous place go with it. The stack itself, the
                // split view's detail column, stays the same.
                .id(store.destination ?? .ask)
        }
        .navigationTitle("Omnesis")
        // Ask before the first approval arrives.
        .task {
            if store.approvals.pollsAutomatically { store.approvals.notifier.requestAuthorizationIfNeeded() }
        }
    }

    /// Whether any strip shows above the page.
    private var showsStrips: Bool {
        guard store.state.canOpenLibrary else { return false }
        let destination = store.destination ?? .ask
        let setup = showsSetupStrip || (destination != .setup && !accessIssues.isEmpty)
        return setup || store.failure != nil
    }

    /// The page of the place in front; a missing place shows Ask.
    @ViewBuilder private var page: some View {
        switch store.destination ?? .ask {
        case .approvals: DesktopApprovalsPage()
        case .ask: DesktopAskView()
        case .search: DesktopSearchView(context: store.apiContext).id(store.apiContextEpoch)
        case .sources: DesktopSourcesView(context: store.apiContext).id(store.apiContextEpoch)
        case .devices: DesktopDevicesView()
        case .assistants: DesktopAssistantsView(context: store.apiContext).id(store.apiContextEpoch)
        case .people: DesktopPeopleView()
        case .notes: DesktopNotesView(context: store.apiContext)
        case .audit: DesktopAuditView()
        case .setup: DesktopSetupChecklist()
        case .settings: DesktopSettingsView()
        }
    }

    /// A failure once the library is open: one plain sentence and OK. The raw text goes to the log.
    @ViewBuilder
    private var failureBanner: some View {
        if store.state.canOpenLibrary, let failure = store.failure {
            DesktopStatusStrip(
                kind: .failed,
                text: DesktopFailureNotice.message(for: failure, libraryOpen: true),
                actionTitle: store.canReopenRuntime ? "Try Again" : "OK",
                identifier: "runtime-error"
            ) { store.dismissFailure() }
                .onChange(of: failure, initial: true) { DesktopFailureNotice.record(failure) }
        }
    }
}

/// Keep native list selection and keyboard navigation, drawing the same highlight with or without focus.
struct DesktopSidebarLabel: View {
    let title: String
    let symbol: String
    let selected: Bool

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).frame(width: 18)
                .foregroundStyle(selected ? DesktopTheme.accent : DesktopTheme.tertiary)
                .accessibilityHidden(true)
            // "Approvals waiting" with its count only just fits the sidebar's usual width.
            Text(title).fontWeight(selected ? .semibold : .regular)
                .lineLimit(1).allowsTightening(true).minimumScaleFactor(0.9)
                .foregroundStyle(selected ? DesktopTheme.ink : DesktopTheme.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(DesktopDesignTokens.Typography.body)
        .padding(.leading, 11).padding(.trailing, 2)
    }
}

/// Pages any place in the app can open: access, recovery protection, removal and runtime questions.
private struct DesktopRootPages: ViewModifier {
    @Environment(DesktopStore.self) private var store

    func body(content: Content) -> some View {
        @Bindable var store = store
        content
            .desktopPage(isPresented: $store.presentAccess) {
                DesktopAccessCoach().environment(store)
            }
            .onChange(of: store.presentAccess) { if !store.presentAccess { store.accessFocus = nil } }
            .desktopPage(isPresented: $store.presentRecovery) { DesktopRecoveryView().environment(store) }
            .desktopPage(isPresented: $store.presentRemoval) { DesktopRemovalView().environment(store) }
            // Setup shows its questions on the page; only an open library asks on a page of its own.
            .desktopPage(item: store.state.canOpenLibrary ? $store.questionOnPage : .constant(nil)) { interaction in
                RuntimeInteractionView(interaction: interaction).environment(store)
            }
    }
}

#Preview("Welcome") { DesktopRootView().environment(DesktopStore.preview()).frame(width: 1080, height: 740) }
#Preview("Waiting") { DesktopRootView().environment(DesktopStore.preview(phase: .waiting)).frame(width: 1080, height: 740) }
#Preview("Preparing") { DesktopRootView().environment(DesktopStore.preview(phase: .preparing)).frame(width: 1080, height: 740) }

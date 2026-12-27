// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import AppKit
import SwiftUI

@main
struct OmnesisDesktopApp: App {
    @NSApplicationDelegateAdaptor(DesktopApplicationDelegate.self) private var applicationDelegate
    @State private var store = DesktopStore()
    @Environment(\.openWindow) private var openWindow

    var body: some Scene {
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
            .defaultSize(width: 1080, height: 740)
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
    @State private var columns = NavigationSplitViewVisibility.all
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
                }.padding()
            } else if store.installingAutomatically {
                VStack {
                    Text("Updating Omnesis").font(.title2)
                    DesktopUpdateProgressRow()
                }.frame(maxWidth: DesktopDesignTokens.Layout.readingWidth).padding()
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
                        .modifier(DesktopRootPages())
                        .desktopPage(isPresented: $store.presentSettings) { DesktopSettingsView() }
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
        NavigationSplitView(columnVisibility: $columns) {
            DesktopSidebar()
                .navigationSplitViewColumnWidth(min: 180, ideal: 216, max: 276)
                .background(DesktopTheme.sidebar)
        } detail: {
            DesktopLibraryStack(place: store.destination ?? .ask) {
                VStack(spacing: 0) {
                    // The strips have a row of their own above the page, so no column of a page ever starts or
                    // scrolls under them.
                    VStack(spacing: 0) {
                        prerequisiteBanners
                        DesktopApprovalStrip()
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
        }.navigationSplitViewStyle(.balanced).navigationTitle("Omnesis")
    }

    /// Whether any strip shows above the page.
    private var showsStrips: Bool {
        guard store.state.canOpenLibrary else { return false }
        let destination = store.destination ?? .ask
        let setup = showsSetupStrip || (destination != .setup && !accessIssues.isEmpty)
        return setup || store.failure != nil || store.approvals.waiting.contains { $0.kind.destination != destination }
    }

    /// The page of the place in front; a missing place shows Ask.
    @ViewBuilder private var page: some View {
        switch store.destination ?? .ask {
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
                actionTitle: "OK",
                identifier: "runtime-error"
            ) { store.failure = nil }
                .onChange(of: failure, initial: true) { DesktopFailureNotice.record(failure) }
        }
    }
}

/// A sidebar place in neutral colours, like Finder's and Mail's: the label in the primary text colour and
/// the symbol in the secondary one. Selection is the list's own highlight, which turns both white when it
/// is emphasised.
struct DesktopSidebarLabel: View {
    @Environment(\.backgroundProminence) private var prominence
    let title: String
    let symbol: String

    var body: some View {
        let selected = prominence == .increased
        Label {
            Text(title).foregroundStyle(selected ? Color.white : Color(nsColor: .labelColor))
        } icon: {
            Image(systemName: symbol).foregroundStyle(selected ? Color.white : Color(nsColor: .secondaryLabelColor))
        }
        .font(DesktopDesignTokens.Typography.navigation)
    }
}

/// Pages any place in the app can open: access, recovery protection, removal and runtime questions.
private struct DesktopRootPages: ViewModifier {
    @Environment(\.desktopLibraryNavigator) private var navigator
    @Environment(DesktopStore.self) private var store

    func body(content: Content) -> some View {
        @Bindable var store = store
        content
            .desktopPage(isPresented: $store.presentAccess, navigator: navigator) {
                DesktopAccessCoach().environment(store)
            }
            .onChange(of: store.presentAccess) { if !store.presentAccess { store.accessFocus = nil } }
            .desktopPage(isPresented: $store.presentRecovery, navigator: navigator) { DesktopRecoveryView().environment(store) }
            .desktopPage(isPresented: $store.presentRemoval, navigator: navigator) { DesktopRemovalView().environment(store) }
            // Setup shows its questions on the page; only an open library asks on a page of its own.
            .desktopPage(item: store.state.canOpenLibrary ? $store.interaction : .constant(nil)) { interaction in
                RuntimeInteractionView(interaction: interaction).environment(store)
            }
    }
}

#Preview("Welcome") { DesktopRootView().environment(DesktopStore.preview()).frame(width: 1080, height: 740) }
#Preview("Waiting") { DesktopRootView().environment(DesktopStore.preview(phase: .waiting)).frame(width: 1080, height: 740) }
#Preview("Preparing") { DesktopRootView().environment(DesktopStore.preview(phase: .preparing)).frame(width: 1080, height: 740) }

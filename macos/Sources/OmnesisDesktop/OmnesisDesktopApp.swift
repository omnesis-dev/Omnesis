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
        let _ = applicationDelegate.configure(store: store, actions: DesktopStatusMenu.Actions(
            openMain: { mainAction(id: "main")
                NSApp.activate()
            },
            openSettings: { model.openSettings()
                mainAction(id: "main")
                NSApp.activate()
            },
            quit: { NSApp.terminate(nil) }
        ))
        // One window: everything, Settings included, opens inside it.
        Window("Omnesis", id: "main") {
            DesktopRootView().environment(store).id(store.apiContextEpoch).frame(minWidth: 860, minHeight: 600)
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
                CommandGroup(after: .appSettings) {
                    Button("Remove Omnesis from This Mac…") {
                        store.removalPlan = nil
                        store.removalOutcome = nil
                        store.presentRemoval = true
                        openWindow(id: "main")
                        NSApp.activate(ignoringOtherApps: true)
                    }.disabled(store.busy)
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
    @State private var hadVerifiedSetup = false
    private var accessHealth: DesktopSourceHealthMonitor {
        store.collectionHealth
    }

    private var accessIssues: [DesktopCollectionAccessIssue] {
        DesktopCollectionAccessIssue.resolve(sources: store.sources, devices: store.devices, statuses: accessHealth.statuses)
    }

    var body: some View {
        @Bindable var store = store
        Group {
            if store.state.canOpenLibrary { libraryNavigation }
            else {
                NavigationStack {
                    VStack(spacing: 0) {
                        prerequisiteBanners
                        failureBanner
                        DesktopOnboardingView()
                    }
                    .modifier(DesktopRootPages())
                    .desktopPage(isPresented: $store.presentSettings) { DesktopSettingsView() }
                }
            }
        }
        .onChange(of: DesktopActionRouter.shared.pending?.id, initial: true) {
            if DesktopActionRouter.shared.pending != nil { store.destination = .ask }
        }
        .onChange(of: store.requiredSetupReady) { if store.requiredSetupReady { hadVerifiedSetup = true } }
        .onChange(of: store.state.canOpenLibrary) { if store.state.canOpenLibrary, store.presentSettings {
            store.presentSettings = false
            store.destination = .settings
        } }
        .omnesisTheme().omnesisWindowChrome()
    }

    private var prerequisiteBanners: some View {
        VStack(spacing: 0) {
            if store.state.canOpenLibrary, !store.requiredSetupReady, store.requiredSetupNeedsAction || !hadVerifiedSetup {
                HStack(alignment: .center, spacing: DesktopDesignTokens.Space.medium) {
                    Label(DesktopSetupRepair.bannerTitle(in: store), systemImage: "checklist")
                        .font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("required-setup-label")
                    Spacer(minLength: DesktopDesignTokens.Space.small)
                    Button("Review setup") { store.destination = .setup }.buttonStyle(DesktopButtonStyle())
                        .accessibilityIdentifier("required-setup-review")
                }.padding(.horizontal, DesktopDesignTokens.Layout.pageMargin).padding(.vertical, DesktopDesignTokens.Space.small)
                    .background(DesktopTheme.surface)
                    .accessibilityElement(children: .contain).accessibilityIdentifier("required-setup-banner")
            }
            if let issue = accessIssues.first {
                HStack(alignment: .top, spacing: DesktopDesignTokens.Space.medium) {
                    Image(systemName: "lock.trianglebadge.exclamationmark").foregroundStyle(DesktopTheme.warning)
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text("\(issue.account) needs attention on \(issue.computer)")
                            .font(DesktopDesignTokens.Typography.secondary.weight(.medium))
                        Text(accessHealth
                            .failure == nil ?
                            "Your indexed information is kept. Review the affected source and computer before collecting again." :
                            "The last collection reported an access problem. Its current status could not be refreshed.")
                            .font(DesktopDesignTokens.Typography.secondary).foregroundStyle(DesktopTheme.secondary)
                    }
                    Spacer()
                    Button(issue.target == nil ? "Review sources" : "Review access") {
                        if let target = issue.target { store.accessFocus = target
                            store.presentAccess = true
                        } else { store.destination = .sources }
                    }.buttonStyle(DesktopButtonStyle())
                }.padding(.horizontal, DesktopDesignTokens.Layout.pageMargin).padding(.vertical, DesktopDesignTokens.Space.medium)
                    .background(DesktopTheme.surface)
            }
        }
    }

    private var libraryNavigation: some View {
        @Bindable var store = store
        return NavigationSplitView(columnVisibility: $columns) {
            VStack(alignment: .leading, spacing: DesktopDesignTokens.Space.small) {
                HStack(spacing: DesktopDesignTokens.Space.small) {
                    DesktopBrandMark(size: 24)
                    Text("Omnesis").font(DesktopDesignTokens.Typography.body.weight(.semibold))
                        .accessibilityIdentifier("library-brand-title")
                    Spacer()
                }.padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.top, DesktopDesignTokens.Space.regular)
                List(selection: $store.destination) {
                    ForEach(DesktopStore.Destination.allCases.filter { $0 != .settings }) { item in sidebarRow(item) }
                    Section { sidebarRow(.settings) }
                }.listStyle(.sidebar).scrollContentBackground(.hidden)
                HStack(spacing: 6) {
                    Circle().fill(store.state.canOpenLibrary ? DesktopTheme.success : DesktopTheme.warning)
                        .frame(width: 7, height: 7).accessibilityHidden(true)
                    Text(store.state.statusLabel)
                }
                .font(DesktopDesignTokens.Typography.caption).foregroundStyle(DesktopTheme.secondary)
                .padding(.horizontal, DesktopDesignTokens.Space.medium).padding(.bottom, DesktopDesignTokens.Space.medium)
                .frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxHeight: .infinity)
                .navigationSplitViewColumnWidth(min: 180, ideal: 216, max: 276)
                .background(DesktopTheme.sidebar)
        } detail: {
            NavigationStack {
                VStack(spacing: 0) {
                    prerequisiteBanners
                    failureBanner
                    switch store.destination ?? .ask {
                    case .ask: DesktopAskView()
                    case .search: DesktopSearchView(context: store.apiContext).id(store.apiContextEpoch)
                    case .sources: DesktopSourcesView(context: store.apiContext).id(store.apiContextEpoch)
                    case .devices: DesktopDevicesView()
                    case .assistants: DesktopAssistantsView(context: store.apiContext).id(store.apiContextEpoch)
                    case .people: DesktopPeopleView()
                    case .notes: DesktopNotesView()
                    case .audit: DesktopAuditView()
                    case .setup: DesktopSetupChecklist()
                    case .settings: DesktopSettingsView()
                    }
                }.frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(DesktopTheme.canvas)
                    .modifier(DesktopRootPages())
            }
            // Choosing another sidebar place starts that place fresh instead of under a pushed page.
            .id(store.destination ?? .ask)
        }.navigationSplitViewStyle(.balanced).navigationTitle("Omnesis")
            .task(id: store.apiContextEpoch) { await store.approvals.watch(store.apiContext) }
    }

    private func sidebarRow(_ item: DesktopStore.Destination) -> some View {
        Label(item.rawValue, systemImage: item.symbol)
            .badge(item == .assistants ? store.pendingApprovals : 0)
            .font(DesktopDesignTokens.Typography.navigation)
            .foregroundStyle(store.destination == item ? DesktopTheme.ink : DesktopTheme.secondary)
            .frame(minHeight: 34).tag(item)
            .listRowInsets(EdgeInsets(top: 0, leading: 12, bottom: 0, trailing: 12))
            .listRowSeparator(.hidden)
            .listRowBackground(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium)
                .fill(store.destination == item ? DesktopTheme.selected : .clear))
    }

    @ViewBuilder
    private var failureBanner: some View {
        if let failure = store.failure {
            HStack {
                Image(systemName: "exclamationmark.triangle").foregroundStyle(DesktopTheme.danger).accessibilityHidden(true)
                Text(failure).textSelection(.enabled).accessibilityIdentifier("runtime-error")
                Spacer()
                Button("Retry") { store.start() }
            }.font(DesktopDesignTokens.Typography.secondary)
                .padding(.horizontal, DesktopDesignTokens.Layout.pageMargin).padding(.vertical, DesktopDesignTokens.Space.medium)
                .background(DesktopTheme.surface)
        }
    }
}

/// Pages any place in the app can open: access, recovery protection, removal and runtime questions.
private struct DesktopRootPages: ViewModifier {
    @Environment(DesktopStore.self) private var store

    func body(content: Content) -> some View {
        @Bindable var store = store
        content
            .desktopPage(isPresented: $store.presentAccess, onDismiss: { store.accessFocus = nil }) {
                DesktopAccessCoach().environment(store)
            }
            .desktopPage(isPresented: $store.presentRecovery) { DesktopRecoveryView().environment(store) }
            .desktopPage(isPresented: $store.presentRemoval) { DesktopRemovalView().environment(store) }
            // Setup shows its questions on the page; only an open library asks on a page of its own.
            .desktopPage(item: store.state.canOpenLibrary ? $store.interaction : .constant(nil)) { interaction in
                RuntimeInteractionView(interaction: interaction).environment(store)
            }
    }
}

#Preview("Welcome") { DesktopRootView().environment(DesktopStore.preview()).frame(width: 1080, height: 740) }
#Preview("Waiting") { DesktopRootView().environment(DesktopStore.preview(phase: .waiting)).frame(width: 1080, height: 740) }
#Preview("Preparing") { DesktopRootView().environment(DesktopStore.preview(phase: .preparing)).frame(width: 1080, height: 740) }

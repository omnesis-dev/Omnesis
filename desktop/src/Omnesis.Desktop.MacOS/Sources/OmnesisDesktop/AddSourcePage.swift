// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import CryptoKit
import DesktopCore
import Observation
import SwiftUI

/// Only the search in the catalog may resume when the library comes back. No client, setup
/// form, credential, selected account or pending action survives a connection replacement.
/// The one exception is a new library giving this application its own credential, which leaves the
/// person and the library the same: the source being set up stays open then.
@Observable
final class DesktopSourceCatalogSelection: Identifiable {
    /// What a tile opens, by how many sources of its type there are.
    struct Choice: Identifiable {
        let descriptor: DesktopDescriptor
        let added: [DesktopSource]
        var id: String {
            descriptor.id
        }
    }

    /// Names the page that `chosen` opens, however often the catalog is drawn anew under it.
    var setupPage: AnyHashable {
        ObjectIdentifier(self)
    }

    var query: String
    var chosen: Choice?
    private var interrupted: SuspendingClock.Instant?
    private var scope: Scope?

    init(query: String = "") {
        self.query = query
    }

    /// The joined library's identity stays the same across changes to the local proxy port
    /// or the list of network addresses where that library can be reached.
    private struct Scope: Equatable {
        let installation: String
        let library: URL
        let fingerprint: String
        let key: String?
        let app: String
        let collector: String
        let credential: SHA256.Digest

        init?(_ state: DesktopState) {
            guard state.canOpenLibrary, state.mode == "joined", !state.usesLibraryOnly,
                  let id = state.installationId, let connection = state.connection, let route = connection.capture,
                  let device = connection.deviceId, let local = connection.collectorDeviceId else { return nil }
            installation = id
            library = route.url
            fingerprint = route.fingerprint
            key = route.spkiFingerprint
            app = device
            collector = local
            credential = SHA256.hash(data: Data(connection.token.utf8))
        }
    }

    func follows(_ next: DesktopState, from previous: DesktopState, at now: SuspendingClock.Instant = .now) -> Bool {
        guard next.stopped != true, next.retired != true, next.pending == nil, next.pendingSignIn == nil,
              next.pairingRepairRequired != true, next.encrypted != false, !next.usesLibraryOnly else { return false }
        if let interrupted, now - interrupted >= .seconds(45) { return false }
        if next.phase == .waiting, next.mode == "joined" {
            if interrupted == nil {
                scope = Scope(previous)
                interrupted = now
            }
            guard let scope else { return false }
            return next.installationId == nil || next.installationId == scope.installation
        }
        guard next.canOpenLibrary else { return false }
        if interrupted != nil {
            defer {
                self.interrupted = nil
                scope = nil
            }
            return scope != nil && Scope(next) == scope
        }
        guard previous.canOpenLibrary, previous.installationId == next.installationId, previous.mode == next.mode,
              let old = previous.connection, let current = next.connection else { return false }
        if old == current || current.refreshesInPlace(of: old) { return true }
        if next.mode == "home", current.replacesFirstCredential(of: old) { return true }
        guard let original = Scope(previous) else { return false }
        return Scope(next) == original
    }
}

/// A gateway can list its own sources before the first computer sends its catalog.
struct DesktopFindingSources: View {
    @Environment(DesktopStore.self) private var store

    var body: some View {
        Group {
            if store.collectorRefused {
                DesktopStatusCard(
                    kind: .attention, title: "This Mac needs to reconnect",
                    message: "Your library no longer accepts what it collects, so its sources can’t be added."
                ) {
                    Button("Reconnect…") { store.openCollecting() }
                        .buttonStyle(DesktopButtonStyle(primary: true))
                        .accessibilityIdentifier("finding-sources-reconnect")
                }
            } else {
                DesktopStatusCard(
                    kind: .working,
                    title: "Finding available sources",
                    message: "They appear here as soon as a computer that collects is on."
                )
            }
        }
        .task(id: store.apiContextEpoch) {
            // Coalesce with the metadata monitor. Leaving this page stops the faster polling.
            guard let api = store.api else { return }
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                guard !Task.isCancelled, store.api === api, store.findingSources else { return }
                await store.refreshPrerequisiteMetadata()
            }
        }
    }
}

/// Which source types a person can add, and how the Add a source page groups them. Groups follow
/// what each descriptor declares, never a source's name.
enum DesktopAddSourceCatalog {
    enum Group: String, CaseIterable, Identifiable {
        case thisMac = "On your computer"
        case accounts = "Online accounts"
        case apps = "Apps and devices"
        case experimental = "Experimental"
        var id: Self {
            self
        }
    }

    /// Push-based types appear only when they carry a guide that explains how to connect them.
    /// Types come in the order their descriptors ask for (what most people have first), then by name.
    static func choices(_ descriptors: [DesktopDescriptor]) -> [DesktopDescriptor] {
        descriptors.filter { $0.hasCompanionGuide || $0.pushBased != true }.sorted { lhs, rhs in
            switch (lhs.catalogRank, rhs.catalogRank) {
            case (let left?, let right?) where left != right: left < right
            case (.some, nil): true
            case (nil, .some): false
            default: lhs.name.localizedStandardCompare(rhs.name) == .orderedAscending
            }
        }
    }

    /// Prefer the library’s ranked suggestions. Without ranks, put sources that can be
    /// connected with just a QR scan ahead of the alphabetical list.
    static func suggestions(_ descriptors: [DesktopDescriptor], limit: Int = 8) -> [DesktopDescriptor] {
        let stable = choices(descriptors).filter { $0.experimental != true }
        let ranked = stable.filter { $0.catalogRank != nil }
        if !ranked.isEmpty { return Array(ranked.prefix(limit)) }
        func quickPair(_ source: DesktopDescriptor) -> Bool {
            source.authType == "qr" && source.hasAuthFlow && source.credentials == nil
        }
        return Array((stable.filter(quickPair) + stable.filter { !quickPair($0) }).prefix(limit))
    }

    /// The type whose own guide pairs a browser extension, read from what the descriptor declares.
    static func browserCapture(_ descriptors: [DesktopDescriptor]) -> DesktopDescriptor? {
        descriptors.first { SourceCompanionGuide.read($0)?.pairing?.deviceKind == "browser" }
    }

    static func group(_ descriptor: DesktopDescriptor) -> Group {
        if descriptor.experimental == true { return .experimental }
        if descriptor.hasCompanionGuide || descriptor.pushBased == true { return .apps }
        if descriptor.hasAuthFlow || descriptor.credentials != nil { return .accounts }
        return .thisMac
    }

    static func matches(_ descriptor: DesktopDescriptor, query: String) -> Bool {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !needle.isEmpty else { return true }
        return [descriptor.name, descriptor.description, descriptor.provider?.name ?? ""]
            .contains { $0.localizedCaseInsensitiveContains(needle) }
    }
}

/// What connecting a type that is there already once more adds.
enum DesktopNextSetup {
    case account, device

    var title: String {
        switch self {
        case .account: "Add Another Account"
        case .device: "Set Up on Another Device"
        }
    }

    /// `joinable` are the computers that can start collecting the source there is, which its page offers by name.
    init?(_ descriptor: DesktopDescriptor, sources: [DesktopSource], joinable: [String] = []) {
        if descriptor.hasCompanionGuide {
            self = .device
        } else if descriptor.pushBased == true {
            return nil
        } else if descriptor.singleInstance != true {
            self = .account
        } else {
            let added = descriptor.added(among: sources)
            let taken = Set(joinable + added.flatMap { [$0.deviceId] + ($0.members ?? []) })
            guard descriptor.devices?.contains(where: { !taken.contains($0.id) }) == true else { return nil }
            self = .device
        }
    }
}

extension DesktopDescriptor {
    /// The sources of this type there are, without those kept only as history.
    func added(among sources: [DesktopSource]) -> [DesktopSource] {
        sources.filter { $0.type == id && $0.archived != true }
    }

    /// Whether a computer has something to ask before it can collect a source others collect.
    var asksToJoin: Bool {
        hasAuthFlow || credentials != nil || permissionRequirements?.isEmpty == false
            || !memberParamNames.isEmpty
    }

    /// The settings each computer keeps for itself.
    var memberParamNames: Set<String> {
        Set(memberScopedParamNames ?? []).union((params ?? []).filter { $0.scope == "member" }.map(\.name))
    }
}

/// A searchable grid of every source type with its icon; each tile includes its setup status.
struct DesktopAddSourcePage: View {
    @Environment(DesktopStore.self) private var store
    @State private var selection: DesktopSourceCatalogSelection
    @FocusState private var searchFocused: Bool
    private let health: DesktopSourceHealthMonitor?
    private let live: DesktopSourcesLive?

    init(
        selection: DesktopSourceCatalogSelection = DesktopSourceCatalogSelection(),
        health: DesktopSourceHealthMonitor? = nil,
        live: DesktopSourcesLive? = nil
    ) {
        _selection = State(initialValue: selection)
        self.health = health
        self.live = live
    }

    private var visible: [DesktopDescriptor] {
        DesktopAddSourceCatalog.choices(store.descriptors).filter { DesktopAddSourceCatalog.matches($0, query: selection.query) }
    }

    var body: some View {
        @Bindable var selection = selection
        DesktopPage(title: "Add a source", subtitle: "Choose what Omnesis should collect. Your originals stay where they are.") {
            searchField
            if store.findingSources {
                DesktopFindingSources().accessibilityIdentifier("add-source-loading")
            }
            if visible.isEmpty, !store.findingSources {
                DesktopEmptyState(symbol: "magnifyingglass", title: "No source matches “\(selection.query)”", message: "Try another name.")
            } else {
                ForEach(DesktopAddSourceCatalog.Group.allCases) { group in
                    let members = visible.filter { DesktopAddSourceCatalog.group($0) == group }
                    if !members.isEmpty {
                        DesktopSection(title: group.rawValue) {
                            LazyVGrid(columns: [GridItem(.adaptive(minimum: 140), spacing: 8)], spacing: 8) {
                                ForEach(members) { descriptor in tile(descriptor) }
                            }
                        }
                    }
                }
            }
            if !store.descriptors.isEmpty { more }
        }
        .onAppear { searchFocused = true }
        .desktopPage(item: $selection.chosen, key: selection.setupPage) { choice in
            if choice.added.count > 1 {
                DesktopAddedSourcesPage(descriptor: choice.descriptor, health: health, live: live).environment(store)
            } else if let source = choice.added.first {
                DesktopSourceDetailDestination(source: source, health: health, live: live).environment(store)
            } else if let api = store.api {
                SourceSetupView(flow: store.sourceDraft(choice.descriptor, api: api), catalogPage: selection.setupPage)
                    .environment(store).id(ObjectIdentifier(api))
            }
        }
    }

    /// Some kinds live on systems this library has no device of.
    private var more: some View {
        DesktopRowGroup {
            DesktopListRow(
                title: "Looking for something else?",
                detail: "Some sources are only on a Mac, an iPhone or an Android phone. Connect one, and what it can collect appears here.",
                art: DesktopIdentityArt(symbol: "laptopcomputer.and.iphone"),
                action: { store.destination = .devices }
            ).accessibilityIdentifier("add-source-devices")
        }
    }

    @ViewBuilder private var searchField: some View {
        @Bindable var selection = selection
        HStack(spacing: DesktopDesignTokens.Space.small) {
            Image(systemName: "magnifyingglass").foregroundStyle(DesktopTheme.secondary).accessibilityHidden(true)
            TextField("Search sources", text: $selection.query)
                .textFieldStyle(.plain).font(DesktopDesignTokens.Typography.body)
                .focused($searchFocused)
                .accessibilityIdentifier("add-source-search")
            if !selection.query.isEmpty {
                Button { selection.query = "" } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.plain).foregroundStyle(DesktopTheme.decorative).accessibilityLabel("Clear search")
            }
        }
        .padding(.horizontal, DesktopDesignTokens.Space.medium).frame(height: 36)
        .background(DesktopTheme.elevated, in: RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium))
        .overlay(RoundedRectangle(cornerRadius: DesktopDesignTokens.Radius.medium)
            .strokeBorder(searchFocused ? DesktopTheme.accent : DesktopTheme.border, lineWidth: searchFocused ? 1.5 : 1))
    }

    private func tile(_ descriptor: DesktopDescriptor) -> some View {
        let added = descriptor.added(among: store.sources)
        return DesktopSourceTile(descriptor: descriptor, added: added) {
            selection.chosen = DesktopSourceCatalogSelection.Choice(descriptor: descriptor, added: added)
        }
    }
}

/// The sources of one type that has several, each opening its page, and what another setup would add.
struct DesktopAddedSourcesPage: View {
    @Environment(DesktopStore.self) private var store
    let descriptor: DesktopDescriptor
    var health: DesktopSourceHealthMonitor?
    var live: DesktopSourcesLive?
    @State private var opened: DesktopSource?
    @State private var settingUp = false

    var body: some View {
        DesktopPage(
            title: descriptor.name,
            icon: AnyView(DesktopIdentityIcon(art: descriptor.art, size: 40)),
            width: DesktopDesignTokens.Layout.formWidth
        ) {
            DesktopSection(title: "Accounts") {
                DesktopRowList(items: descriptor.added(among: store.sources)) { source in row(source) }
            }
            if let next = DesktopNextSetup(descriptor, sources: store.sources) {
                Button(next.title, systemImage: "plus") { settingUp = true }.accessibilityIdentifier("added-sources-another")
            }
        }
        .desktopPage(item: $opened) { source in
            DesktopSourceDetailDestination(source: source, health: health, live: live).environment(store)
        }
        .desktopPage(isPresented: $settingUp) {
            if let api = store.api {
                SourceSetupView(flow: store.sourceDraft(descriptor, api: api)).environment(store).id(ObjectIdentifier(api))
            }
        }
    }

    private func row(_ source: DesktopSource) -> some View {
        let identity = store.sourceIdentity(source.id, sourceType: source.type)
        let members = DesktopSourceActionPolicy(source: source, devices: store.devices).members
        let status = DesktopSourceStatus.make(source: source, health: health?.statuses[source.id], devices: store.devices)
        let computer = DesktopSourceText.computer(
            members.first, devices: store.devices, localId: store.api?.connection.collectorDeviceId
        )
        return DesktopListRow(
            // An account may have a name of its own, such as the bank behind a connection.
            title: identity.name == store.sourceIdentity(type: descriptor.id).name
                ? store.sourceAccount(source) ?? identity.name : identity.name,
            detail: members.count > 1 ? "\(members.count) computers" : computer,
            art: identity.art,
            status: status.map { ($0.kind, $0.label) },
            action: { opened = source }
        )
        .accessibilityIdentifier("added-source-\(source.id)")
    }
}

private struct DesktopSourceTile: View {
    let descriptor: DesktopDescriptor
    let added: [DesktopSource]
    let choose: () -> Void
    @State private var hovered = false

    private var status: String {
        if added.isEmpty { return "Add" }
        if !added.contains(where: \.enabled) { return "Paused" }
        return added.count == 1 ? "Added" : "\(added.count.formatted()) accounts added"
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 6)
        Button(action: choose) {
            VStack(spacing: 6) {
                DesktopIdentityIcon(art: descriptor.art, size: 28).frame(height: 32)
                Text(descriptor.name).font(.system(size: 12, weight: .medium)).lineLimit(2)
                Text(status).font(.system(size: 10)).foregroundStyle(DesktopTheme.secondary)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 8).padding(.top, 12).padding(.bottom, 10)
            .frame(maxWidth: .infinity, minHeight: 108, alignment: .top)
            .background(hovered ? DesktopTheme.hover : DesktopTheme.surface, in: shape)
            .overlay(shape.strokeBorder(hovered ? DesktopTheme.accent : DesktopTheme.border))
            .contentShape(shape)
        }
        .buttonStyle(.plain)
        .onHover { hovered = $0 }
        .help(descriptor.name + " — " + descriptor.description)
        .accessibilityIdentifier("add-source-\(descriptor.id)")
        .accessibilityLabel(added.isEmpty ? descriptor.name : "\(descriptor.name), added")
        .accessibilityValue(status)
    }
}

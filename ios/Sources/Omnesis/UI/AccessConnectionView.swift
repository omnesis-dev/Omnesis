// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// One connected agent: when it signed in and was last used, its access level, and what the owner can do with it.
@available(iOS 17.0, *)
struct AccessConnectionView: View {
    enum Dialog: Equatable { case remove(AccessLevelSummary?) }

    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let connectionId: String
    /// Reads the Access page again after a change here.
    let changed: () async -> Void
    @State private var overview: AccessOverview
    @State private var hosts: AccessHostIdentity?
    @State private var renaming = false
    @State private var moving = false
    @State private var dialog: Dialog?
    @State private var alsoDeleteLevel = true
    @State private var busy = false
    @State private var problem: String?
    @State private var hostOpen = false
    @State private var binding = false
    private let previewLogo: UIImage?

    init(
        connectionId: String,
        overview: AccessOverview,
        previewHosts: AccessHostIdentity? = nil,
        previewDialog: Dialog? = nil,
        previewLogo: UIImage? = nil,
        changed: @escaping () async -> Void = {}
    ) {
        self.connectionId = connectionId
        self.changed = changed
        self.previewLogo = previewLogo
        _overview = State(initialValue: overview)
        _hosts = State(initialValue: previewHosts)
        _dialog = State(initialValue: previewDialog)
    }

    private var detail: AccessConnectionDetail? {
        AccessConnectionDetail(id: connectionId, overview: overview, nowMillis: Int64(Date().timeIntervalSince1970 * 1000))
    }

    var body: some View {
        AccessFrame {
            AccessTopBar(title: String(localized: "Connection")) { AccessBarButton(String(localized: "Back")) { dismiss() } }
        } content: {
            if let detail {
                AccessScroll { page(detail) }.refreshable { await reload() }.disabled(busy)
            } else {
                AccessScroll { AccessBanner(message: problem ?? AccessConnectionManagementCopy.gone) }
            }
        } footer: { EmptyView() }
            .overlay { if let dialog, let detail { removal(dialog, detail: detail) } }
            .task { await loadHosts() }
            .sheet(isPresented: $renaming) {
                if let detail { AccessRenameConnectionSheet(connection: detail) { await reload() } }
            }
            .sheet(isPresented: $moving) {
                if let detail { AccessMoveConnectionSheet(connection: detail, overview: overview) { await reload() } }
            }
            .sheet(isPresented: $binding) {
                if let detail, let hosts {
                    AccessHostBindingSheet(connection: detail, binding: nil, audiences: hosts.audiences) {
                        await loadHosts()
                        hostOpen = true
                    }
                }
            }
            .navigationDestination(isPresented: $hostOpen) {
                if let detail, let hosts {
                    AccessHostView(connection: detail, overview: overview, identity: hosts) { await loadHosts() }
                }
            }
    }

    @ViewBuilder private func page(_ detail: AccessConnectionDetail) -> some View {
        HStack(alignment: .center, spacing: 14) {
            AgentSetupLogo(name: detail.clientName ?? "", preview: previewLogo, size: 36)
            VStack(alignment: .leading, spacing: 4) {
                Text(detail.name).accessText(.title).fixedSize(horizontal: false, vertical: true)
                if let app = detail.clientName {
                    Text(AccessConnectionCopy.signedInFrom(app)).accessText(.subtitle, color: AccessUI.secondary)
                }
            }
            Spacer(minLength: 0)
            if let label = detail.state.label { AccessPill(text: label, tone: detail.state == .pending ? .neutral : .danger) }
        }
        .padding(.bottom, AccessUI.headerGap)
        if let problem { AccessBanner(message: problem) }
        facts(detail)
        if detail.signIns.count > 1 { signIns(detail) }
        AccessSectionHeading(AccessConnectionCopy.levelSection)
        level(detail)
        actions(detail)
    }

    @ViewBuilder private func facts(_ detail: AccessConnectionDetail) -> some View {
        fact(String(localized: "Signed in"), signedIn(detail))
        fact(String(localized: "Last used"), detail.lastUsedAt.map { formatUnixMillisAgo($0) } ?? AccessConnectionCopy.neverUsed)
        if let expiresAt = detail.grant.expiresAt {
            fact(String(localized: "Access expires"), day(expiresAt))
        }
        AccessRow(last: true) {
            VStack(alignment: .leading, spacing: 4) {
                Text(String(localized: "Connection ID")).accessText(.rowSecondary, color: AccessUI.secondary)
                HStack {
                    Text(verbatim: detail.id).scaledFont(size: 13, design: .monospaced).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 12)
                    Button { UIPasteboard.general.string = detail.id } label: {
                        Image(systemName: "doc.on.doc")
                            .foregroundStyle(Theme.accent)
                            .frame(minWidth: 44, minHeight: 28, alignment: .trailing)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(String(localized: "Copy connection ID"))
                }
            }
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        AccessRow {
            HStack(alignment: .firstTextBaseline, spacing: 16) {
                Text(label).accessText(.rowSecondary, color: AccessUI.secondary)
                Spacer(minLength: 0)
                Text(value).accessText(.rowSecondary).multilineTextAlignment(.trailing)
            }
        }
    }

    @ViewBuilder private func signIns(_ detail: AccessConnectionDetail) -> some View {
        AccessSectionHeading(String(localized: "Sign-ins"))
        ForEach(Array(detail.signIns.enumerated()), id: \.element.id) { index, signIn in
            AccessRow(last: index == detail.signIns.count - 1) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(signIn.clientName.flatMap(accessConnectionTrimmedName) ?? signIn.label).accessText(.rowTitle)
                    let facts = [signIn.createdAt.map(day), AccessConnectionCopy.lastUsed(signIn.lastUsedAt)]
                    Text(facts.compactMap(\.self).joined(separator: " · "))
                        .accessText(.rowSecondary, color: AccessUI.secondary)
                }
            }
        }
    }

    private func level(_ detail: AccessConnectionDetail) -> some View {
        AccessRow(last: true) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(detail.level?.name ?? String(localized: "Its own permissions")).accessText(.rowTitle)
                    AccessCapabilityPills(holdings: accessCapabilityHoldings(rules: detail.grant.rules))
                }
                Spacer(minLength: 0)
                if detail.isLive, store.takesOwnerActions {
                    AccessChangeButton(label: String(localized: "Move to another access level")) { moving = true }
                }
            }
        }
    }

    private func actions(_ detail: AccessConnectionDetail) -> some View {
        VStack(spacing: 10) {
            Button(String(localized: "Rename")) { renaming = true }.buttonStyle(AccessSecondaryButtonStyle())
            if store.takesOwnerActions {
                // Only a gateway that answered about agent hosts can bind one.
                if hosts != nil, detail.isLive || isBound {
                    Button(isBound ? String(localized: "Agent host and its agents") : String(localized: "Agent host…")) {
                        if isBound { hostOpen = true } else { binding = true }
                    }
                    .buttonStyle(AccessSecondaryButtonStyle())
                }
                Button(String(localized: "Remove"), role: .destructive) { askRemoval(detail) }.buttonStyle(AccessDestructiveButtonStyle())
            } else {
                Text(String(localized: "Update this gateway to move or remove connections from this phone."))
                    .accessText(.rowSecondary, color: AccessUI.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.top, AccessUI.sectionGap)
    }

    private var isBound: Bool {
        hosts?.bindings.contains { $0.connectionId == connectionId } == true
    }

    private func signedIn(_ detail: AccessConnectionDetail) -> String {
        if let newest = detail.signIns.first { return newest.createdAt.map(day) ?? "–" }
        return detail.state == .signedOut ? String(localized: "No active sign-in") : String(localized: "No sign-in yet")
    }

    private func day(_ millis: Int64) -> String {
        Date(timeIntervalSince1970: Double(millis) / 1000).formatted(date: .abbreviated, time: .shortened)
    }

    // MARK: Removing

    private func askRemoval(_ detail: AccessConnectionDetail) {
        alsoDeleteLevel = true
        dialog = .remove(detail.levelLeftUnused(hostUses: hosts?.levelUses ?? [:]))
    }

    private func removal(_ dialog: Dialog, detail: AccessConnectionDetail) -> some View {
        let level: AccessLevelSummary? = switch dialog {
        case .remove(let level): level
        }
        return AccessChoiceDialog(
            title: String(localized: "Remove “\(detail.name)”?"),
            message: String(localized: "Its sign-in stops working immediately."),
            option: level.map { String(localized: "Also delete the access level “\($0.name)”") },
            isOn: $alsoDeleteLevel,
            confirm: String(localized: "Remove"),
            cancel: { self.dialog = nil },
            perform: {
                self.dialog = nil
                Task { await remove(detail, deleting: alsoDeleteLevel ? level : nil) }
            }
        )
    }

    /// Ends the connection, then deletes its level when the owner kept that box ticked. A level the gateway still
    /// finds in use is kept, and the page says so before it closes.
    private func remove(_ detail: AccessConnectionDetail, deleting level: AccessLevelSummary?) async {
        guard let client = store.access, !busy else { return }
        busy = true
        defer { busy = false }
        do {
            _ = try await client.removeConnection(id: detail.id)
        } catch {
            problem = accessActionFailure(error, fallback: AccessConnectionManagementCopy.removeFailed)
            await reload()
            return
        }
        if let level {
            do {
                try await client.deleteLevel(id: level.id)
            } catch {
                problem = accessLevelMutationCode(error) == "level-in-use"
                    ? String(localized: """
                    The access level “\(level.name)” is still used by another connection or an integration, so it was kept.
                    """)
                    : String(localized: "“\(detail.name)” removed. Its access level “\(level.name)” could not be deleted.")
                await reload()
                return
            }
        }
        await changed()
        dismiss()
    }

    // MARK: Loading

    private func reload() async {
        guard let client = store.access else { return }
        await changed()
        guard let fresh = try? await client.overview(), client.isCurrent(store.access) else { return }
        overview = fresh
        await loadHosts()
    }

    private func loadHosts() async {
        guard let client = store.access, let fresh = try? await client.hostIdentity(), client.isCurrent(store.access) else { return }
        hosts = fresh
    }
}

extension AppStore {
    /// Whether this gateway takes the owner's decisions about connections from the phone.
    var takesOwnerActions: Bool {
        statusSnapshot?.capabilities.supportsOwnerActions == true
    }
}

/// The outlined button of an action that ends something.
struct AccessDestructiveButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .accessText(.button, color: enabled ? Theme.danger : AccessUI.muted)
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: 44)
            .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(AccessUI.divider, lineWidth: 1) }
            .contentShape(.rect(cornerRadius: 12))
            .opacity(enabled && configuration.isPressed ? 0.6 : 1)
    }
}

/// A destructive confirmation with one thing the owner can also ask for.
@available(iOS 17.0, *)
struct AccessChoiceDialog: View {
    let title: String
    let message: String
    let option: String?
    @Binding var isOn: Bool
    let confirm: String
    let cancel: () -> Void
    let perform: () -> Void

    var body: some View {
        ZStack {
            Color.black.opacity(0.4).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 12) {
                Text(title).accessText(.dialogTitle).accessibilityAddTraits(.isHeader)
                Text(message).accessText(.subtitle, color: AccessUI.secondary)
                if let option { Toggle(isOn: $isOn) { Text(option).accessText(.subtitle) }.tint(Theme.accent) }
                HStack(spacing: 28) {
                    Spacer(minLength: 0)
                    Button(action: cancel) {
                        Text(String(localized: "Cancel")).accessText(.button, color: Theme.accent).frame(minHeight: 44)
                    }
                    Button(action: perform) { Text(confirm).accessText(.button, color: Theme.danger).frame(minHeight: 44) }
                }
                .buttonStyle(.plain)
            }
            .fixedSize(horizontal: false, vertical: true)
            .padding([.top, .horizontal], 24)
            .padding(.bottom, 12)
            .frame(maxWidth: 320)
            .background(AccessUI.surface, in: .rect(cornerRadius: 20))
            .padding(.horizontal, 32)
            .accessibilityAddTraits(.isModal)
        }
    }
}
#endif

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import SwiftUI

/// Presentation priority only; readiness and collection admission remain in the store.
@MainActor
enum DesktopSetupRepair: Equatable {
    case installation, background, connection, startup, power, storage, route, access, sources, devices

    /// Set once the person chooses not to be reminded on every page about this Mac's power and restart.
    static let powerReminderKey = "desktop.powerReminderDismissed"

    static func first(in store: DesktopStore) -> Self? {
        if store.applicationOwnership?.installation == .recoveredVersionInstallNeeded { return .installation }
        if store.backgroundStartupBlock != nil { return .background }
        if !store.installationIdentityReady || !store.nativeOwnerReady { return .connection }
        if !store.automaticStartup.ready { return .startup }
        if store.state.mode == "home" {
            if !store.serverPower.satisfied { return .power }
            if [.blocked, .unavailable].contains(store.homeServices.storage) { return .storage }
            if [.blocked, .unavailable].contains(store.homeServices.route) { return .route }
        }
        if store.sourceMetadataFailure != nil { return .sources }
        if store.collectorRefused { return .devices }
        if !store.sourceAccessReady, !store.localCollectionSources.isEmpty { return .access }
        if !store.sourceConnectionsReady { return .sources }
        if !store.localCollectionIdentityReady { return .devices }
        return nil
    }

    /// What to say where something needs the person: the first repair, unless that one is still being
    /// checked, in which case a later row is what needs them.
    static func attentionTitle(in store: DesktopStore) -> String {
        let title = bannerTitle(in: store)
        guard store.requiredSetupNeedsAction, title.hasSuffix("…") else { return title }
        guard store.installationIdentityReady, store.nativeOwnerReady else { return "Review setup on this Mac" }
        // A pending check should not hide a confirmed problem further down the list.
        if store.state.mode == "home" {
            if store.homeServices.storage == .blocked { return "Collection is paused to protect storage" }
            if store.homeServices.storage == .unavailable { return "Free space couldn’t be checked" }
            if store.homeServices.route == .unavailable { return "Check remote access" }
        }
        if store.awaitsOtherComputer { return outOfReach(store) }
        if store.sourceCheckFailed { return "Couldn’t check your sources" }
        return "Review setup on this Mac"
    }

    /// Which computer does not answer.
    static func outOfReach(_ store: DesktopStore) -> String {
        "Can’t reach \(store.state.homeName ?? "the computer that keeps your library")"
    }

    /// The first repair in plain words, including while it is still being checked.
    static func bannerTitle(in store: DesktopStore) -> String {
        guard let repair = first(in: store) else {
            return store.requiredSetupNeedsAction ? "Review setup on this Mac" : "Checking this Mac…"
        }
        switch repair {
        case .installation: return "Finish installing Omnesis"
        case .background: return "Omnesis can’t run in the background"
        case .connection: return "Checking this Mac…"
        case .startup:
            if store.automaticStartup.working { return "Turning on Open at Login…" }
            switch store.automaticStartup.status {
            case .needsCheck, .enabled: return "Checking Open at Login…"
            case .disabled: return "Turn on Open at Login"
            case .approvalRequired: return "Allow Omnesis in Login Items"
            case .unavailable: return "Open Omnesis from your Applications folder"
            }
        case .power:
            switch store.serverPower.status {
            case .ready: return store.serverPower.restart?.title ?? "Checking sleep settings…"
            case .needed, .checking: return "Checking sleep settings…"
            case .sleepEnabled: return "Keep this Mac awake"
            case .onBattery: return "Plug this Mac into power"
            case .unavailable: return "Sleep settings couldn’t be checked"
            }
        case .storage:
            return store.homeServices.storage == .blocked ? "Collection is paused to protect storage" : "Free space couldn’t be checked"
        case .route: return "Check remote access"
        case .access:
            guard store.collectionAccess.context == store.permissionContext else { return "Checking permissions…" }
            let observations = store.collectionAccess.flows.values
            if observations.contains(where: { $0.memberAccessProblem || $0.unresolvedDenial || $0.shownState == .denied }) {
                return "Omnesis needs your permission"
            }
            if observations.contains(where: { [.unavailable, .unsupported].contains($0.shownState) }) {
                return "Permissions couldn’t be checked"
            }
            return "Checking permissions…"
        case .sources:
            if store.awaitsOtherComputer { return outOfReach(store) }
            if store.sourceCheckFailed { return "Couldn’t check your sources" }
            return store.sourceConnections == .needsAction
                ? store.sourcesNeedingYou : "Checking your sources…"
        case .devices:
            if !store.sourcesLoaded || (store.awaitingCollectorIdentity && !store.collectorPairingDelayed) { return "Checking this Mac…" }
            return "This Mac needs to reconnect"
        }
    }
}

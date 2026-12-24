// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What picking a source in the catalogue leads to, from the sources the
/// gateway lists and the devices paired with it.
enum SourceTileState: Equatable {
    /// Nothing of the type exists yet.
    case add
    /// Some exist and another can be set up, on `hosts` when only some
    /// computers are still free.
    case accounts(count: Int, paused: Int, hosts: [SourceOffer.Host]?)
    /// The one there is, is paused; it is resumed rather than added again.
    case paused(ListedSource, hostName: String)
    /// Another computer can collect the one there is as well.
    case join(ListedSource, hostName: String, candidates: [HostDevice], members: [HostDevice])
    /// The type allows several computers now, and the source has not taken that on.
    case enable(ListedSource, hostName: String, mode: String)
    /// Only one computer collects it at a time, and another could take it over.
    case exclusive(ListedSource, hostName: String)
    /// Each of its computers keeps settings of its own.
    case configure(ListedSource, hostName: String, members: [HostDevice])
    /// Set up, with nothing left to do here.
    case configured(ListedSource, hostName: String)

    /// The line under the source's name; nil when adding it is all there is.
    var label: String? {
        switch self {
        case .add: nil
        case .accounts(let count, _, .some): AddSourceCopy.tileSingle(String(count))
        case .accounts(let count, let paused, nil):
            if paused > 0 {
                AddSourceCopy.tileAccountsPaused(String(count), String(paused))
            } else {
                AddSourceCopy.tileAccounts(String(count))
            }
        case .paused(_, let host): AddSourceCopy.tilePaused(host)
        case .join(_, let host, _, _): AddSourceCopy.tileJoin(host)
        case .enable(_, _, let mode): AddSourceCopy.tileEnable(mode)
        case .exclusive(_, let host), .configure(_, let host, _), .configured(_, let host):
            AddSourceCopy.tileConfigured(host)
        }
    }

    var isConfigured: Bool {
        if case .configured = self { return true }
        return false
    }
}

/// The catalogue: what can be added, and what is already there.
struct SourceCatalogue: Equatable {
    struct Tile: Equatable, Identifiable {
        let offer: SourceOffer
        let state: SourceTileState

        var id: String {
            offer.id
        }
    }

    var offers: [SourceOffer] = []
    var sources: [ListedSource] = []
    var devices: [HostDevice] = []

    /// The sources that match `filter`, by name. One fed from outside a
    /// computer is listed only when it brings its own setup guide.
    func tiles(matching filter: String = "") -> [Tile] {
        let query = filter.trimmingCharacters(in: .whitespacesAndNewlines)
        return offers
            .filter { $0.hasSetupGuide || !($0.pushBased || $0.execution == "external") }
            .filter { offer in
                query.isEmpty || [offer.name, offer.id, offer.summary, offer.provider.name].contains {
                    $0.localizedCaseInsensitiveContains(query)
                }
            }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            .map { Tile(offer: $0, state: $0.hasSetupGuide ? .add : state(of: $0)) }
    }

    func deviceName(_ id: String) -> String {
        devices.first { $0.id == id }?.name ?? String(id.prefix(8))
    }

    /// The source of this type for an account, on any computer.
    func source(_ offer: SourceOffer, account: String) -> ListedSource? {
        sources.first { $0.type == offer.id && $0.accountId == account }
    }

    func state(of offer: SourceOffer) -> SourceTileState {
        let rows = sources.filter { $0.type == offer.id }
        guard let first = rows.first else { return .add }
        let paused = rows.filter { !$0.enabled }
        guard offer.singleInstance else { return .accounts(count: rows.count, paused: paused.count, hosts: nil) }
        let free = offer.hosts.filter { host in
            guard let device = devices.first(where: { $0.id == host.id }) else { return false }
            return isAvailableCollector(device) && !rows.contains { $0.isHosted(by: host.id) }
        }
        if !free.isEmpty { return .accounts(count: rows.count, paused: paused.count, hosts: free) }
        if paused.count == rows.count { return .paused(first, hostName: deviceName(first.deviceId)) }
        let live = rows.filter(\.enabled)
        for source in live {
            let candidates = joinCandidates(for: source)
            if !candidates.isEmpty {
                return .join(
                    source,
                    hostName: deviceName(source.deviceId),
                    candidates: candidates,
                    members: offer.memberParams.isEmpty ? [] : members(of: source)
                )
            }
        }
        return settledState(of: offer, source: live[0], isExclusive: live.allSatisfy { $0.multiDeviceMode == "exclusive" })
    }

    /// The state of a source no other computer can join.
    private func settledState(of offer: SourceOffer, source: ListedSource, isExclusive: Bool) -> SourceTileState {
        let hostName = deviceName(source.deviceId)
        if isExclusive, offer.multiDeviceMode != "exclusive" {
            return .enable(source, hostName: hostName, mode: offer.multiDeviceMode)
        }
        if isExclusive, canMove(source, offer: offer) { return .exclusive(source, hostName: hostName) }
        let members = members(of: source)
        if !offer.memberParams.isEmpty, !members.isEmpty {
            return .configure(source, hostName: hostName, members: members)
        }
        return .configured(source, hostName: hostName)
    }

    /// The devices that could collect `source` as well. A gateway that names
    /// them is taken at its word; otherwise its own rule is applied here.
    func joinCandidates(for source: ListedSource) -> [HostDevice] {
        guard source.multiDeviceMode != "exclusive" else { return [] }
        if let named = source.joinCandidates {
            return named.compactMap { id in devices.first { $0.id == id && $0.online != false } }
        }
        return devices.filter { device in
            device.online != false && !device.isRevoked && !source.isHosted(by: device.id)
                && !["cli", "portal", "agent"].contains(device.kind)
                && device.hostableSourceTypes?.contains(source.type) != false
        }
    }

    private func members(of source: ListedSource) -> [HostDevice] {
        devices.filter { source.isHosted(by: $0.id) && isAvailableCollector($0) }
    }

    private func canMove(_ source: ListedSource, offer: SourceOffer) -> Bool {
        !offer.pushBased && devices.contains {
            isAvailableCollector($0) && $0.id != source.deviceId
                && $0.hostableSourceTypes?.contains(source.type) != false
        }
    }

    private func isAvailableCollector(_ device: HostDevice) -> Bool {
        device.kind == "collector" && device.online != false && !device.isRevoked
    }
}

/// What an account the gateway already lists means for the computer an add targets.
enum ExistingAccountChoice: Equatable {
    case member
    case join
    case refused(String)

    init(_ source: ListedSource, deviceId: String, catalogue: SourceCatalogue) {
        let device = catalogue.deviceName(deviceId)
        let host = catalogue.deviceName(source.deviceId)
        if source.isHosted(by: deviceId) {
            self = source.enabled ? .member : .refused(AddSourceCopy.refusedMemberPaused(device))
        } else if !source.enabled {
            self = .refused(AddSourceCopy.refusedPaused(host, device))
        } else {
            self = source.multiDeviceMode == "exclusive" ? .refused(AddSourceCopy.refusedExclusive(host)) : .join
        }
    }
}

/// The accounts offered to add, from a computer or from one sign-in.
struct AccountOffer: Equatable {
    var fresh: [String]
    var alreadyAdded: [String]
    var isFromSignIn: Bool

    /// What a sign-in that covers `accounts` goes on with: a choice when
    /// several are new, otherwise the one account there is to settle.
    static func afterSignIn(
        _ accounts: [String],
        offer: SourceOffer,
        catalogue: SourceCatalogue
    )
        -> (add: [String], choose: Self?) {
        let fresh = accounts.filter { catalogue.source(offer, account: $0) == nil }
        if accounts.count > 1, fresh.count > 1 {
            let added = accounts.filter { !fresh.contains($0) }
            return ([], Self(fresh: fresh, alreadyAdded: added, isFromSignIn: true))
        }
        return (fresh.isEmpty ? Array(accounts.prefix(1)) : fresh, nil)
    }
}

/// When a provider's credentials are asked for before signing in.
enum CredentialsNeed {
    static func isNeeded(
        _ spec: SourceCredentialsSpec?,
        entry: SourceCredentialsEntry?,
        isAdded: (String) -> Bool
    )
        -> Bool {
        guard let spec, let entry, spec.required == true || spec.perAccount == true else { return false }
        // An account whose credentials another service holds is connected without pasting any.
        if entry.brokeredAccounts?.contains(where: { !isAdded($0) }) == true { return false }
        return spec.perAccount == true || !entry.configured
    }
}

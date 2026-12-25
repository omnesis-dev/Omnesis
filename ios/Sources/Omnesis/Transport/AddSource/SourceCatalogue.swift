// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// What setting up a source comes to, from the sources the gateway lists and
/// the devices paired with it.
enum SourceSetupState: Equatable {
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
    /// Set up, with nothing left to do.
    case configured(ListedSource, hostName: String)
}

/// The catalogue: what can be added, and what is already there.
struct SourceCatalogue: Equatable {
    /// One type in the catalogue, with the `sources` of it there are.
    struct Tile: Equatable, Identifiable {
        let offer: SourceOffer
        let sources: [ListedSource]

        var id: String {
            offer.id
        }

        /// The line under the type's name; nil when there is none of it yet.
        var label: String? {
            if sources.isEmpty { return nil }
            if !sources.contains(where: \.enabled) { return AddSourceCopy.paused }
            return sources.count == 1 ? AddSourceCopy.added : AddSourceCopy.accountsAdded(sources.count)
        }
    }

    var offers: [SourceOffer] = []
    var sources: [ListedSource] = []
    var devices: [HostDevice] = []

    /// The types that match `filter`, by name.
    func tiles(matching filter: String = "") -> [Tile] {
        let query = filter.trimmingCharacters(in: .whitespacesAndNewlines)
        return offers
            .filter(\.isInCatalogue)
            .filter { offer in
                query.isEmpty || [offer.name, offer.id, offer.summary, offer.provider.name].contains {
                    $0.localizedCaseInsensitiveContains(query)
                }
            }
            .sorted { $0.name.localizedCaseInsensitiveCompare($1.name) == .orderedAscending }
            .map { Tile(offer: $0, sources: added($0)) }
    }

    /// The sources of this type there are, those kept only as history left out.
    func added(_ offer: SourceOffer) -> [ListedSource] {
        sources.filter { $0.type == offer.id && !$0.archived }
    }

    /// What setting `offer` up once more adds, or nil when that is not possible.
    func nextSetup(of offer: SourceOffer) -> NextSetup? {
        guard offer.isInCatalogue else { return nil }
        if offer.hasSetupGuide { return .device }
        guard case .accounts = state(of: offer) else { return nil }
        return offer.singleInstance ? .device : .account
    }

    /// What the page of a source of `type` leaves to its setup, given what the
    /// page does itself.
    func pageSetup(type: String, canMove: Bool, hasSettings: Bool) -> SourcePageSetup {
        guard let offer = offers.first(where: { $0.id == type }) else { return SourcePageSetup() }
        if let next = nextSetup(of: offer) { return SourcePageSetup(next: next, coversJoin: next == .device) }
        switch state(of: offer) {
        case .enable: return SourcePageSetup(next: .device, coversJoin: true)
        // Another device brings values of its own, which only the setup asks for.
        case .join where !offer.memberParams.isEmpty: return SourcePageSetup(next: .device, coversJoin: true)
        case .exclusive where !canMove: return SourcePageSetup(next: .device)
        case .configure: return SourcePageSetup(coversSettings: !hasSettings)
        default: return SourcePageSetup()
        }
    }

    func deviceName(_ id: String) -> String {
        devices.first { $0.id == id }?.name ?? String(id.prefix(8))
    }

    /// The source of this type for an account, on any computer.
    func source(_ offer: SourceOffer, account: String) -> ListedSource? {
        sources.first { $0.type == offer.id && $0.accountId == account }
    }

    func state(of offer: SourceOffer) -> SourceSetupState {
        let rows = added(offer)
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
    private func settledState(of offer: SourceOffer, source: ListedSource, isExclusive: Bool) -> SourceSetupState {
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

extension SourceOffer {
    /// One fed from outside a computer can be set up here only when it brings
    /// its own guide.
    fileprivate var isInCatalogue: Bool {
        hasSetupGuide || !(pushBased || execution == "external")
    }
}

/// What another setup of a type that is there already adds.
enum NextSetup: Equatable {
    case account, device

    var label: String {
        switch self {
        case .account: AddSourceCopy.anotherAccount
        case .device: AddSourceCopy.anotherDevice
        }
    }
}

/// What a source's page opens its type's setup for.
struct SourcePageSetup: Equatable {
    var next: NextSetup?
    /// Whether `next` also adds a device to the source, so that the page needs
    /// no action of its own for it.
    var coversJoin = false
    /// Whether the settings each device keeps are changed there, for want of a
    /// settings page.
    var coversSettings = false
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

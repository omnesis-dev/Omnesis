// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// An agent host's people, agents and levels, as pure state. A host runs many agents and calls through one
// connection for all of them; each agent has its own access level for the person it acts for.

/// One person a binding names, with the agents granted for them and the level their other agents get.
struct AccessHostPerson: Equatable, Identifiable {
    let person: String
    var agents: [AccessHostBinding.Agent] = []
    var other: AccessHostBinding.Default?

    var id: String {
        person
    }

    /// A default is only set for an email address; one that exists can always be cleared.
    var offersDefault: Bool {
        other != nil || accessIsPersonEmail(person)
    }
}

extension AccessHostBinding {
    var people: [AccessHostPerson] {
        var byName: [String: AccessHostPerson] = [:]
        for agent in agents ?? [] {
            byName[agent.person, default: .init(person: agent.person)].agents.append(agent)
        }
        for entry in defaults ?? [] {
            byName[entry.person, default: .init(person: entry.person)].other = entry
        }
        return byName.values.sorted { left, right in
            let order = left.person.localizedCaseInsensitiveCompare(right.person)
            return order == .orderedSame ? left.person < right.person : order == .orderedAscending
        }
    }

    /// The levels a choice offers. An expired connection only narrows, so it keeps the one already chosen and
    /// offers no other.
    func offeredLevels(_ levels: [AccessLevelSummary], current: String?) -> [AccessLevelSummary] {
        isExpired ? levels.filter { $0.id == current } : levels
    }
}

extension AccessHostIdentity {
    /// How many agents and defaults of any host get each level, which keeps the gateway from deleting it.
    var levelUses: [String: Int] {
        bindings
            .flatMap { ($0.agents ?? []).compactMap(\.levelId) + ($0.defaults ?? []).map(\.levelId) }
            .reduce(into: [:]) { $0[$1, default: 0] += 1 }
    }
}

/// The gateway's rule for a person a default is set for, once lower-cased.
func accessIsPersonEmail(_ value: String) -> Bool {
    value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased().range(
        of: #"^[a-z0-9.!#$%&'+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$"#,
        options: .regularExpression
    ) != nil
}

/// The agent's name as the gateway saves it, with or without its `instance:` typed, or nil when it would refuse it.
func accessHostAgentName(_ value: String) -> String? {
    let typed = value.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    let agent = typed.hasPrefix("instance:") ? typed : "instance:\(typed)"
    return agent.range(of: "^instance:[a-z][a-z0-9-]{1,40}$", options: .regularExpression) != nil ? agent : nil
}

/// The agent as its owner knows it: its id on the host, without the prefix the gateway saves it under.
func accessHostAgentShortName(_ agent: String) -> String {
    let prefix = "instance:"
    return agent.hasPrefix(prefix) ? String(agent.dropFirst(prefix.count)) : agent
}

/// The issuer as the gateway saves it, its origin, so another spelling of the same host is not a change.
func accessIssuerOrigin(_ value: String) -> String {
    let typed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let parts = URLComponents(string: typed), let scheme = parts.scheme?.lowercased(),
          let host = parts.host?.lowercased(), !host.isEmpty else { return typed }
    let standard = scheme == "https" ? 443 : 80
    return "\(scheme)://\(host)" + (parts.port.flatMap { $0 == standard ? nil : ":\($0)" } ?? "")
}

enum AccessAgentHostCopy {
    static let issuerForm =
        String(
            localized: """
            Enter the host's address as https://…, or as http://localhost, 127.0.0.1 or [::1] for a host on this machine, with no \
            path.
            """
        )
    static let bindingRefusals = [
        "audience-not-served": String(localized: "That address is not one of this gateway's MCP addresses."),
        "invalid-selection": issuerForm,
        "not-found": String(localized: "This connection no longer exists, or its access has expired."),
    ]
    static let agentRefusals = [
        "inactive-grant": String(localized: "That access level no longer exists."),
        "host-not-bound": String(localized: "This connection is no longer bound to an agent host."),
        "invalid-selection": String(
            localized: """
            Check the person and the agent: a default is set only for an email address, and an agent is named by its id on the host.
            """
        ),
        "not-found": String(localized: "This connection or its entry no longer exists. The list has been refreshed."),
    ]
}

extension AccessHostCheck {
    var message: String {
        if ok {
            return keys == 1
                ? String(localized: "The host answers and publishes 1 signing key.")
                : String(localized: "The host answers and publishes \(String(keys ?? 0)) signing keys.")
        }
        return switch reason {
        case "invalid-issuer": AccessAgentHostCopy.issuerForm
        case "not-found": String(localized: "The host answers but publishes no keys at /.well-known/jwks.json.")
        case "not-a-key-set": String(localized: "The host's /.well-known/jwks.json is not a key set.")
        case "no-signing-keys": String(localized: "The host publishes keys, but none it could sign calls with (P-256 keys with an id).")
        default: String(localized: "The gateway could not reach the host.")
        }
    }
}

extension AccessConnectionHook {
    var displayHost: String {
        host ?? URLComponents(string: url)?.host ?? url
    }

    /// Its state, its last delivery and its last error, one fact a line.
    func facts(ago: (Int64) -> String) -> [String] {
        var facts: [String] = []
        if suspended == true { facts.append(String(localized: "Suspended after a day of failed deliveries. Save it again to resume.")) }
        facts.append(lastDeliveryAt.map { String(localized: "Last delivery \(ago($0))") } ?? String(localized: "Nothing delivered yet"))
        if let lastError { facts.append(String(localized: "Last error: \(lastError)")) }
        if previousSecretSigning == true {
            facts.append(String(localized: "The previous secret also signs until a day after it was replaced."))
        }
        return facts
    }
}

extension AccessConnectionHookTest {
    func message(fallbackHost: String) -> String {
        let host = host ?? fallbackHost
        if delivered { return String(localized: "\(host) accepted the test firing.") }
        let why = if let status {
            String(localized: "it answered HTTP \(String(status))")
        } else {
            failure?.replacingOccurrences(of: "_", with: " ") ?? String(localized: "it could not be reached")
        }
        return String(localized: "\(host) did not accept the test firing: \(why).")
    }
}

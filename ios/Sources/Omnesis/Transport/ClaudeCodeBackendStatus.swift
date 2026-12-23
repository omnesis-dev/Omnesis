// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

/// Claude Code on the gateway's computer, run under the sign-in its owner made there.
public struct ClaudeCodeBackendStatus: Decodable, Equatable, Hashable, Sendable {
    public struct Account: Decodable, Equatable, Hashable, Sendable {
        public var subscriptionType: String?
    }

    public struct Runtime: Decodable, Equatable, Hashable, Sendable {
        public var version: String?
        public var supported: Bool?
        public var reason: String?
    }

    public struct Model: Decodable, Equatable, Hashable, Sendable {
        public var id: String
        public var name: String?
    }

    public enum State: Equatable, Sendable {
        case ready, checking, notInstalled, outdated, signedOut, unavailable
    }

    public var installed: Bool?
    /// `ok`, `unreachable` or `probing`.
    public var status: String
    public var loggedIn: Bool?
    public var account: Account?
    public var runtime: Runtime?
    public var models: [String]?
    public var modelDetails: [Model]?
    public var modelRoles: [String: [String]]?
    public var reason: String?

    public var state: State {
        if status == "ok", loggedIn == true { return .ready }
        if status == "probing" { return .checking }
        if installed != true { return .notInstalled }
        if runtime?.supported == false { return .outdated }
        return loggedIn == true ? .unavailable : .signedOut
    }

    /// The models that can serve a capability, in the order Claude Code lists them.
    public func models(for role: String) -> [Model] {
        guard state == .ready else { return [] }
        let details = modelDetails?.isEmpty == false ? modelDetails ?? [] : (models ?? []).map { Model(id: $0, name: nil) }
        return details.filter { modelRoles?[$0.id]?.contains(role) == true }
    }
}

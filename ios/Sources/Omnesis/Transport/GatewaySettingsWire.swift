// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

// What the gateway's settings routes answer. States and reasons stay strings, and fields the
// screens can do without are optional, so a gateway that says more or less than this app knows
// still decodes.

/// `GET /admin/instructions`: the owner's OMNESIS.md. `updatedAt` identifies the version read,
/// in epoch milliseconds.
public struct StandingInstructions: Decodable, Equatable, Sendable {
    public var exists: Bool
    public var content: String?
    public var bytes: Int?
    public var updatedAt: Double?
    public var truncated: Bool?
    /// Why the content is not served: `too-large`, or anything else for a file that cannot be read.
    public var problem: String?
    public var maxBytes: Int?
}

/// What a one-off clean-up removes.
public enum StorageCleanupTarget: String, CaseIterable, Identifiable, Sendable {
    case backups
    case conversations
    case brainTranscripts = "brain-transcripts"

    public var id: String {
        rawValue
    }
}

/// `GET /admin/storage`.
public struct StorageSnapshot: Decodable, Equatable, Sendable {
    public struct Policy: Decodable, Equatable, Sendable {
        public var maxBytes: Int64?
        public var maxDiskUsedPercent: Double?
        public var minFreeBytes: Int64?
    }

    public struct Volume: Decodable, Equatable, Sendable {
        public var totalBytes: Int64
        public var availableBytes: Int64
    }

    public struct Pressure: Decodable, Equatable, Sendable {
        /// `normal`, `warning`, `blocked` or `unknown`.
        public var state: String
        public var reasons: [String]?
        public var usageBytes: Int64?
        public var volumes: [Volume]?
        public var policy: Policy?
    }

    public struct Store: Decodable, Equatable, Sendable {
        public var id: String
        public var label: String?
        public var bytes: Int64?
    }

    public struct Physical: Decodable, Equatable, Sendable {
        public var totalBytes: Int64?
        public var stores: [Store]?
    }

    public struct StoredMonth: Decodable, Equatable, Sendable {
        public var month: String
        public var payloadBytes: Int64
    }

    public struct StoredSource: Decodable, Equatable, Sendable {
        public var sourceId: String
        public var payloadBytes: Int64
        public var months: [StoredMonth]?
    }

    public struct Logical: Decodable, Equatable, Sendable {
        public var sources: [StoredSource]
    }

    public struct IndexedSource: Decodable, Equatable, Sendable {
        public var sourceId: String
        public var month: String
        public var textBytes: Int64
        public var embeddingBytes: Int64
    }

    public struct Index: Decodable, Equatable, Sendable {
        public var lexicalBytes: Int64?
        public var sources: [IndexedSource]
    }

    public struct Retention: Decodable, Equatable, Sendable {
        public var sourceId: String
        public var maxAgeDays: Int?
    }

    public struct TrimJob: Decodable, Equatable, Sendable, Identifiable {
        public var id: String
        public var sourceId: String
        /// `queued`, `running`, `completed`, `cancelled` or `failed`.
        public var state: String
        public var deleted: Int?
        public var cleanupPending: Bool?
        public var error: String?
        public var updatedAt: Double?

        public var active: Bool {
            state == "queued" || state == "running"
        }
    }

    public struct CleanupJob: Decodable, Equatable, Sendable, Identifiable {
        public var id: String
        public var target: String
        public var state: String
        public var scanned: Int?
        public var removed: Int?
        public var protected: Int?
        public var removedBytesEstimate: Int64?
        public var cancelRequested: Bool?
        public var hasPendingRemoval: Bool?
        public var error: String?
        public var updatedAt: Double?

        /// A failed clean-up with something left to remove is tried again by the gateway.
        public var active: Bool {
            state == "queued" || state == "running" || (state == "failed" && hasPendingRemoval == true)
        }
    }

    public struct Accounting: Decodable, Equatable, Sendable {
        public var refreshing: Bool?
        public var error: String?
    }

    public var physical: Physical?
    public var logical: Logical?
    public var index: Index?
    public var pressure: Pressure
    public var policy: Policy?
    public var retention: [Retention]?
    public var trimJobs: [TrimJob]?
    public var cleanupJobs: [CleanupJob]?
    public var accounting: Accounting?

    /// The gateway takes cutoffs as UTC instants with milliseconds.
    static func instant(_ date: Date) -> String {
        date.formatted(Date.ISO8601FormatStyle(includingFractionalSeconds: true, timeZone: .gmt))
    }
}

/// `GET /admin/fleet/host-update`: what an update would do, and the one running or last run.
public struct HostUpdateSnapshot: Decodable, Equatable, Sendable {
    public struct Plan: Decodable, Equatable, Sendable {
        public var id: String
        public var currentVersion: String
        public var targetVersion: String
        public var supported: Bool?
        public var unsupportedReason: String?
    }

    public struct Operation: Decodable, Equatable, Sendable {
        public var id: String?
        public var currentVersion: String?
        public var targetVersion: String
        /// `queued`, `running`, `succeeded` or `failed`.
        public var state: String
        public var detail: String?

        public var active: Bool {
            state == "queued" || state == "running"
        }
    }

    public var plan: Plan?
    public var operation: Operation?
}

/// `GET /admin/telemetry`.
public struct InstallationStatistics: Decodable, Equatable, Sendable {
    /// Whether the gateway reports now.
    public var enabled: Bool
    /// What the configuration says, which the gateway's environment can overrule.
    public var configuredEnabled: Bool?
    public var forcedDisabled: Bool?
}

/// The parts of `GET /index/stats` the search index screen shows.
public struct SearchIndexStatus: Decodable, Equatable, Sendable {
    public struct Model: Decodable, Equatable, Sendable {
        public var name: String?
    }

    public struct Building: Decodable, Equatable, Sendable {
        public var embedModel: String?
        public var docsBuilt: Int?
        public var docsTotal: Int?
        public var percent: Double?
    }

    public struct Versions: Decodable, Equatable, Sendable {
        public var building: Building?
    }

    public struct LexicalProgress: Decodable, Equatable, Sendable {
        public var percent: Double?
    }

    public struct Lexical: Decodable, Equatable, Sendable {
        public var building: LexicalProgress?
    }

    public var enabled: Bool?
    public var state: String?
    public var totalIndexed: Int?
    public var totalIndexErrors: Int?
    public var totalGatewayDocs: Int?
    public var totalChunks: Int?
    public var totalDegraded: Int?
    public var etaSeconds: Double?
    public var watermark: String?
    public var model: Model?
    public var indexVersions: Versions?
    public var lexical: Lexical?
}

/// `GET /admin/brain/sweeps`, and the answer to every change to one.
public struct SweepList: Decodable, Equatable, Sendable {
    public struct Stats: Decodable, Equatable, Sendable {
        public var runs: Int?
        public var observationsNoted: Int?
        public var loopsCreated: Int?
        public var loopsTouched: Int?
        public var annotationsCreated: Int?
        public var promptTokens: Int?
        public var completionTokens: Int?
        public var lastRunAt: String?
    }

    public struct Sweep: Decodable, Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var enabled: Bool
        public var cadenceHours: Double
        public var at: String?
        public var anchorExplicit: Bool?
        public var hasSystemVersion: Bool?
        public var modified: Bool?
        public var steeringPrompt: String?
        public var temporalAnnotationPrimeDays: Double?
        public var stats: Stats?

        /// Whether the owner's file holds this sweep's wording, so it can be edited here.
        public var editable: Bool {
            modified == true || hasSystemVersion != true
        }

        /// The scheduler counts whole days.
        public var days: Int {
            max(1, Int((cadenceHours / 24).rounded()))
        }
    }

    public struct Issue: Decodable, Equatable, Sendable {
        public var file: String
        public var message: String
    }

    public struct Conflict: Decodable, Equatable, Sendable {
        public var id: String
    }

    public var items: [Sweep]
    public var laneEnabled: Bool?
    public var issues: [Issue]?
    public var digestWindowConflicts: [Conflict]?
}

/// `GET /admin/config`: the owner's overrides. A setting left at its default is absent.
public struct GatewayConfiguration: Decodable, Equatable, Sendable {
    public var config: JSONValue?
    public var version: Int?
}

/// One node of `GET /admin/config/schema`.
public struct ConfigNode: Decodable, Equatable, Sendable {
    public struct Constraints: Decodable, Equatable, Sendable {
        public var int: Bool?
        public var min: Double?
        public var exclusiveMin: Double?
        public var max: Double?
    }

    public struct Ownership: Decodable, Equatable, Sendable {
        public var page: String?
        public var reason: String?
    }

    public var key: String?
    public var path: [String]
    /// `object`, `record`, or the kind of a single setting.
    public var kind: String
    public var description: String?
    /// Set where another screen owns the setting, so the editor leaves it alone.
    public var ownedBy: Ownership?
    public var children: [ConfigNode]?
    /// What each entry of a record holds.
    public var value: [ConfigNode]?
    public var constraints: Constraints?
    public var options: [String]?
    public var defaultValue: JSONValue?
    public var unsetDescription: String?

    private enum CodingKeys: String, CodingKey {
        case key, path, kind, description, ownedBy, children, value, constraints, options, unsetDescription
        case defaultValue = "default"
    }

    public init(
        key: String? = nil, path: [String], kind: String, description: String? = nil, ownedBy: Ownership? = nil,
        children: [ConfigNode]? = nil, value: ConfigNode? = nil, constraints: Constraints? = nil,
        options: [String]? = nil, defaultValue: JSONValue? = nil, unsetDescription: String? = nil
    ) {
        self.key = key
        self.path = path
        self.kind = kind
        self.description = description
        self.ownedBy = ownedBy
        self.children = children
        self.value = value.map { [$0] }
        self.constraints = constraints
        self.options = options
        self.defaultValue = defaultValue
        self.unsetDescription = unsetDescription
    }

    public init(from decoder: Decoder) throws {
        let box = try decoder.container(keyedBy: CodingKeys.self)
        key = try box.decodeIfPresent(String.self, forKey: .key)
        path = try box.decodeIfPresent([String].self, forKey: .path) ?? []
        kind = try box.decode(String.self, forKey: .kind)
        description = try box.decodeIfPresent(String.self, forKey: .description)
        ownedBy = try box.decodeIfPresent(Ownership.self, forKey: .ownedBy)
        children = try box.decodeIfPresent([ConfigNode].self, forKey: .children)
        value = try box.decodeIfPresent(ConfigNode.self, forKey: .value).map { [$0] }
        constraints = try box.decodeIfPresent(Constraints.self, forKey: .constraints)
        options = try? box.decodeIfPresent([String].self, forKey: .options)
        defaultValue = try box.decodeIfPresent(JSONValue.self, forKey: .defaultValue)
        unsetDescription = try box.decodeIfPresent(String.self, forKey: .unsetDescription)
    }
}

/// `GET /admin/remote-access`.
public struct RemoteAccess: Decodable, Equatable, Sendable {
    public struct Features: Decodable, Equatable, Sendable {
        /// The gateway can join the owner's Tailscale network as a device of its own.
        public var tailscaleEmbed: Bool?
    }

    public struct PublicAddress: Decodable, Equatable, Sendable {
        public var configured: String?
        /// The gateway's environment fixes the address, so it cannot be changed here.
        public var setByEnvironment: Bool?
        /// Which way in the address belongs to: `relay`, `tailnet`, `host`, or none of them.
        public var way: String?
    }

    public struct McpAddress: Decodable, Equatable, Sendable, Identifiable {
        /// `home`, `relay`, `tailnet`, `host` or `domain`.
        public var id: String
        public var url: String?
        public var urls: [String]?
        /// `off`, `private`, `public` or `on`.
        public var reach: String
        public var choices: [String]?
        public var available: Bool?
        /// Tailscale has not opened the public address yet.
        public var opening: Bool?
    }

    public struct Refusal: Decodable, Equatable, Sendable {
        public var reason: String?
        /// What to run on the gateway's computer when Omnesis could not make the change itself.
        public var command: String?
    }

    public var first: String?
    public var features: Features?
    public var publicBaseUrl: PublicAddress?
    public var mcpAddresses: [McpAddress]?
    /// Set when the gateway kept the old choice, with why.
    public var mcpRefusal: Refusal?
}

/// `POST /admin/remote-access/check-address`.
public struct AddressCheck: Decodable, Equatable, Sendable {
    public struct Step: Decodable, Equatable, Sendable, Identifiable {
        /// `resolves`, `certificate` or `answers`.
        public var id: String
        public var ok: Bool
        public var detail: String?
    }

    public var url: String
    public var ok: Bool
    public var steps: [Step]?
}

/// `GET /admin/remote-access/host-tailscale`: the Tailscale app on the gateway's computer.
public struct HostTailscale: Decodable, Equatable, Sendable {
    public struct Taken: Decodable, Equatable, Sendable {
        public var port: Int
    }

    public var state: String
    public var reason: String?
    public var dnsName: String?
    public var url: String?
    public var port: Int?
    /// It carries this gateway's address now.
    public var servesGateway: Bool?
    /// The portal and devices without Tailscale reach the gateway from the Internet through it.
    public var publicGateway: Bool?
    public var publicMcp: Bool?
    public var taken: [Taken]?
    public var blocked: String?

    public var available: Bool {
        state == "available"
    }
}

/// The answer to starting or stopping it. Not `ok`: the command to run on that computer instead.
public struct HostTailscaleResult: Decodable, Equatable, Sendable {
    public var ok: Bool
    public var url: String?
    public var reason: String?
    public var command: String?
}

/// `GET /admin/tailscale`: the gateway's own device on the owner's Tailscale network.
public struct TailscaleDevice: Decodable, Equatable, Sendable {
    public struct Helper: Decodable, Equatable, Sendable {
        public var state: String?
        public var reason: String?
    }

    public struct Node: Decodable, Equatable, Sendable {
        public var name: String?
        public var dnsName: String?
        /// `taken`, `renamed` or `pending` while the device is not called what was asked for.
        public var naming: String?
    }

    public struct Owner: Decodable, Equatable, Sendable {
        public var displayName: String?
        public var login: String?
    }

    public struct Certificate: Decodable, Equatable, Sendable {
        public var source: String?
        /// `pending`, `https-disabled` or `magicdns-disabled`.
        public var reason: String?
        public var error: String?
    }

    public struct PublicMcp: Decodable, Equatable, Sendable {
        public var wanted: Bool?
        /// `off`, `starting`, `needs-enable`, `on` or `unavailable`.
        public var state: String?
        public var url: String?
        public var enableUrl: String?
        public var reason: String?
    }

    public var enabled: Bool
    public var helper: Helper?
    public var connection: String?
    public var deviceName: String?
    public var node: Node?
    public var url: String?
    public var owner: Owner?
    public var certificate: Certificate?
    public var signInUrl: String?
    public var `public`: PublicMcp?
    public var joinPolicy: String?
}

/// One change to the gateway's own Tailscale device.
public enum TailscaleDeviceChange: Equatable, Sendable {
    case enable(Bool)
    case signIn
    case signOut
    case name(String)

    var method: String {
        if case .name = self { "PATCH" } else { "POST" }
    }

    var route: String {
        switch self {
        case .enable: "enable"
        case .signIn: "sign-in"
        case .signOut: "sign-out"
        case .name: "settings"
        }
    }

    var body: JSONValue {
        switch self {
        case .enable(let enabled): .object(["enabled": .bool(enabled)])
        case .signIn, .signOut: .object([:])
        case .name(let name): .object(["deviceName": .string(name)])
        }
    }
}

/// `GET /admin/inference/codex/runtime/update`.
public struct CodexRuntimeUpdate: Decodable, Equatable, Sendable {
    public struct Plan: Decodable, Equatable, Sendable {
        /// `none`, `update`, `repair` or `external`.
        public var action: String?
        public var currentVersion: String?
        public var targetVersion: String?
        public var canUpdate: Bool?
        public var reason: String?
    }

    public struct Operation: Decodable, Equatable, Sendable {
        public var state: String
        public var toVersion: String?
        public var activeTurns: Int?
        public var reason: String?
        public var newModels: [String]?

        public var finished: Bool {
            ["complete", "failed", "rolled-back", "canceled"].contains(state)
        }

        /// The gateway stops an update only before the new runtime takes over.
        public var cancellable: Bool {
            ["checking", "downloading", "verifying"].contains(state)
        }
    }

    public var plan: Plan?
    public var operation: Operation?
}

/// `GET /admin/inference/backends/:key/attestation`: what the gateway checked about a
/// confidential backend's enclave.
public struct BackendAttestation: Decodable, Equatable, Sendable {
    public struct Step: Decodable, Equatable, Sendable {
        /// `success`, `failed` or `pending`.
        public var status: String?
        public var error: String?
    }

    public struct Verifier: Decodable, Equatable, Sendable {
        public var name: String?
        public var version: String?
    }

    /// `verified`, `failed` or `pending`.
    public var state: String
    public var enclaveHost: String?
    public var configRepo: String?
    public var releaseTag: String?
    public var releaseDigest: String?
    public var enclaveFingerprint: String?
    public var verifiedAt: String?
    public var steps: [String: Step]?
    public var error: String?
    public var verifier: Verifier?
    /// The provider's verification document, kept whole for the owner to save.
    public var report: JSONValue?
}

extension SearchIndexStatus {
    /// The share of documents the index is done with, 0 to 1. Never 1 before the last one.
    public var completion: Double? {
        guard let total = totalGatewayDocs, total > 0 else { return nil }
        let done = (totalIndexed ?? 0) + (totalIndexErrors ?? 0)
        return min(1, (Double(done) / Double(total) * 100).rounded(.down) / 100)
    }
}

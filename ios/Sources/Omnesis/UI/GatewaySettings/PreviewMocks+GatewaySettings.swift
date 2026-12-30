// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// Invented fixtures for the gateway settings screens, written as the gateway sends them.
@available(iOS 17.0, *)
@MainActor
extension PreviewMocks {
    static func gatewayFixture<T: Decodable>(_ json: String, as _: T.Type = T.self) -> T {
        do {
            return try JSONDecoder().decode(T.self, from: Data(json.utf8))
        } catch {
            fatalError("Gateway settings fixture: \(error)")
        }
    }

    static func gatewayResource<T: Decodable & Sendable>(_ json: String, as _: T.Type = T.self) -> GatewaySettingsResource<T> {
        GatewaySettingsResource(value: gatewayFixture(json), frozen: true)
    }

    static func gatewayMissing<T: Sendable>(_: T.Type = T.self) -> GatewaySettingsResource<T> {
        GatewaySettingsResource(loadError: GatewayClient.Error.notFound, frozen: true)
    }

    /// The gateway is almost out of storage and can be updated.
    static var statusNeedingAttention: StatusSnapshot {
        var status = statusSnapshot
        status.storagePressure = .init(state: "warning")
        status.release = .init(latestVersion: "1.5.0", updateAvailable: true)
        return status
    }

    // MARK: Standing instructions

    static let instructionsConflict = StandingInstructionsEditor(
        latest: gatewayFixture(##"""
        {"exists":true,"content":"# OMNESIS.md\n\nAnswer in French.","updatedAt":1777712400000,"maxBytes":32768}
        """##),
        draft: """
        # OMNESIS.md

        ## About me

        I train for a marathon and run a small design studio.

        ## How I want answers

        Short, with dates written in full.
        """,
        conflicted: true,
        frozen: true
    )

    static let instructionsNone = StandingInstructionsEditor(latest: gatewayFixture(#"{"exists":false,"maxBytes":32768}"#), frozen: true)

    // MARK: Storage

    static func storage(pressure: String = "normal", working: Bool = false) -> GatewaySettingsResource<StorageSnapshot> {
        let reasons = pressure == "blocked" ? #"["quota","disk-used"]"# : "[]"
        let disk = pressure == "blocked" ? #"21474836480,"bytesToFree":16106127360"# : "268435456000"
        let trims = working ? #"[{"id":"t1","sourceId":"gmail:maya@example.com","state":"running","deleted":1240}]"# : "[]"
        let cleanups = working
            ? #"[{"id":"c1","target":"backups","state":"running","scanned":14,"removed":6,"protected":2,"#
            + #""removedBytesEstimate":8053063680}]"#
            : #"[{"id":"c0","target":"conversations","state":"completed","scanned":210,"removed":88,"protected":4,"#
            + #""removedBytesEstimate":7340032}]"#
        return gatewayResource(#"""
        {"physical":{"totalBytes":48318382080,"stores":[
           {"id":"documents","label":"Documents","bytes":21474836480},{"id":"index","label":"Search index","bytes":16106127360},
           {"id":"backups","label":"Backups","bytes":10200547328},{"id":"conversations","label":"Chat history","bytes":536870912}]},
         "logical":{"sources":[
           {"sourceId":"gmail:maya@example.com","payloadBytes":14495514624,"months":[
             {"month":"2025-11","payloadBytes":3221225472},{"month":"2025-12","payloadBytes":2147483648},
             {"month":"2026-01","payloadBytes":1073741824},{"month":"2026-02","payloadBytes":4294967296},
             {"month":"2026-03","payloadBytes":2684354560},{"month":"2026-04","payloadBytes":1073741824}]},
           {"sourceId":"whatsapp-messages:local","payloadBytes":5368709120,"months":[{"month":"2026-04","payloadBytes":5368709120}]},
           {"sourceId":"apple-notes:local","payloadBytes":536870912,"months":[{"month":"2026-03","payloadBytes":536870912}]}]},
         "pressure":{"state":"\#(pressure)","reasons":\#(reasons),"usageBytes":48318382080,
           "volumes":[{"totalBytes":536870912000,"availableBytes":\#(disk)}]},
         "policy":{"maxBytes":60000000000,"maxDiskUsedPercent":95},
         "retention":[{"sourceId":"whatsapp-messages:local","maxAgeDays":365}],
         "trimJobs":\#(trims),"cleanupJobs":\#(cleanups)}
        """#)
    }

    // MARK: Updating the host

    static let hostUpdatePlan = HostUpdateSnapshot.Plan(id: "p1", currentVersion: "1.4.0", targetVersion: "1.5.0", supported: true)

    // MARK: Search index, statistics, sweeps

    static let searchIndexWorking = gatewayResource(#"""
    {"enabled":true,"state":"running","totalIndexed":18240,"totalIndexErrors":3,"totalGatewayDocs":24610,"totalChunks":96200,
     "etaSeconds":1260,"model":{"name":"example-embedder"}}
    """#, as: SearchIndexStatus.self)

    static let sweeps = gatewayResource(#"""
    {"laneEnabled":true,"items":[
      {"id":"weekly-review","name":"Weekly review","enabled":true,"cadenceHours":168,"at":"09:30","anchorExplicit":true,
       "hasSystemVersion":true,"modified":false,"steeringPrompt":"Look back at the week and note what was promised and not done.",
       "stats":{"runs":12,"observationsNoted":31,"loopsCreated":4,"lastRunAt":"2026-04-26T09:31:00.000Z"}},
      {"id":"invoices","name":"Unpaid invoices","enabled":false,"cadenceHours":24,"at":"08:00","anchorExplicit":false,
       "hasSystemVersion":false,"modified":false,"steeringPrompt":"Find invoices from suppliers that have no payment yet."}],
     "issues":[{"file":"travel.md","message":"The rhythm is missing."}]}
    """#, as: SweepList.self)

    // MARK: Configuration

    private static let configurationSchema: ConfigNode = gatewayFixture(#"""
    {"kind":"object","path":[],"children":[
      {"key":"search","path":["search"],"kind":"object","description":"How searches are run and answered.","children":[
        {"key":"maxResults","path":["search","maxResults"],"kind":"number","description":"The most results one search returns.",
         "constraints":{"int":true,"min":1,"max":100},"default":10},
        {"key":"cacheTtl","path":["search","cacheTtl"],"kind":"duration","description":"How long an answer is kept.","default":"5m"},
        {"key":"rerank","path":["search","rerank"],"kind":"boolean","description":"Reorder results with a model.","default":true}]},
      {"key":"backups","path":["backups"],"kind":"object","description":"When backups are made and how many are kept.","children":[
        {"key":"keep","path":["backups","keep"],"kind":"number","default":7}]},
      {"key":"logLevel","path":["logLevel"],"kind":"enum","options":["debug","info","warn"],"default":"info"}]}
    """#)

    static func configuration(problem: Bool = false) -> ConfigurationModel {
        var draft = ConfigDraft(gatewayFixture(#"{"config":{"search":{"maxResults":20}},"version":4}"#))
        draft.set(.int(50), at: ["search", "maxResults"])
        draft.set(.string("debug"), at: ["logLevel"])
        return ConfigurationModel(
            schema: configurationSchema,
            draft: draft,
            problems: problem ? [["search", "maxResults"]: "The model in use takes at most 40 results."] : [:],
            frozen: true
        )
    }

    // MARK: Connectivity

    static func connectivity(device: String = "connected") -> GatewaySettingsResource<Connectivity> {
        let extra = device == "needs-sign-in"
            ? #""signInUrl":"https://login.tailscale.com/a/example","# : #""url":"https://\#(tailnetGatewayHost)","#
        return GatewaySettingsResource(value: Connectivity(
            remote: gatewayFixture(#"""
            {"first":"tailscale","features":{"tailscaleEmbed":true},"publicBaseUrl":{"configured":"https://omnesis.example.org"},
             "mcpAddresses":[
               {"id":"home","reach":"off","choices":["off","on"],"available":true,"urls":["https://192.0.2.4:7600"]},
               {"id":"relay","reach":"public","choices":["off","public"],"available":true,"url":"https://g-0001.relay.example.test"},
               {"id":"tailnet","reach":"private","choices":["off","private","public"],"available":true,"url":"https://\#(
                   tailnetGatewayHost
               )"}]}
            """#),
            relay: cloudRelayConnected,
            tailscale: gatewayFixture(#"""
            {"enabled":true,"helper":{"state":"running"},"connection":"\#(device)","deviceName":"omnesis-gateway",\#(extra)
             "node":{"name":"omnesis-gateway","dnsName":"\#(
                 tailnetGatewayHost
             )"},"owner":{"displayName":"Maya Reeves","login":"maya@example.com"},
             "certificate":{"source":"tailscale"},"public":{"wanted":false,"state":"off"},"joinPolicy":"ask"}
            """#),
            host: gatewayFixture(#"{"state":"available","dnsName":"studio.tail0a1b2c.ts.net","servesGateway":false}"#)
        ), frozen: true)
    }

    static let addressCheck: AddressCheck = gatewayFixture(#"""
    {"url":"https://omnesis.example.org","ok":false,"steps":[{"id":"resolves","ok":true},
     {"id":"certificate","ok":false,"detail":"it expired on 1 May 2026"}]}
    """#)

    // MARK: Model providers

    static let codexRuntime = gatewayResource(#"""
    {"plan":{"action":"update","currentVersion":"0.120.0","targetVersion":"0.124.0","canUpdate":true}}
    """#, as: CodexRuntimeUpdate.self)

    static let claudeCodeSignedOut: ClaudeCodeBackendStatus =
        gatewayFixture(#"{"installed":true,"status":"unreachable","loggedIn":false,"models":[]}"#)

    static let attestation = gatewayResource(#"""
    {"state":"verified","enclaveHost":"inference.example.org","configRepo":"example/enclave","releaseTag":"v1.8.2",
     "releaseDigest":"4f9a1c70bd","enclaveFingerprint":"a91e33d07c","verifiedAt":"2026-05-02T08:12:00.000Z",
     "steps":{"envelope":{"status":"success"},"provenance":{"status":"success"},"quote":{"status":"success"},"policy":{"status":"success"}},
     "verifier":{"name":"example-verifier","version":"0.9"},"report":{"format":"example"}}
    """#, as: BackendAttestation.self)
}
#endif

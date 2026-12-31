// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import Omnesis
import Observation

/// What the AI tab and the pages it opens share: the library's models, saved keys, and the actions
/// that change them. Every request goes through one API context, so a replaced connection can never
/// receive a write meant for the old one.
@MainActor
@Observable
final class DesktopAISettingsModel: Identifiable {
    let context: DesktopAPIContext?
    private(set) var overview: ModelsOverview?
    private(set) var credentials: [ModelCredentialEntry] = []
    /// Private models the library is setting up on its own, by role.
    private(set) var localSetup: [String: DesktopLocalModelSetup] = [:]
    /// The services offered for a role that has its own instead of the general list, by role.
    private(set) var roleProviders: [String: [ProviderPreset]] = [:]
    /// Finding pictures by what they show; nil until read, and from a library without it.
    private(set) var imageSearch: DesktopImageSearch?
    /// Describing pictures in words; nil until read, and from a library without it.
    private(set) var imageDescriptions: ImageCaptionsStatus?
    /// The work waiting for each model; empty from a library that does not report it.
    let pending = ModelPendingFeed()
    /// One sentence when the library could not be read; the last good overview stays shown.
    private(set) var loadProblem: String?
    private var generation = UUID()
    /// When each kind of work last got another model.
    private var chosen: [String: Date] = [:]
    /// The private models being downloaded for a kind of work, by role.
    var awaited: [String: DesktopModelChoice] = [:]
    /// How long a model just chosen may take to load before it counts as not responding.
    private static let startLimit: TimeInterval = 60
    /// Called with every fresh overview, so the rest of the app learns about the change.
    var observe: (ModelsOverview) -> Void = { _ in }

    init(
        context: DesktopAPIContext?,
        overview: ModelsOverview? = nil,
        credentials: [ModelCredentialEntry] = [],
        localSetup: [String: DesktopLocalModelSetup] = [:],
        roleProviders: [String: [ProviderPreset]] = [:],
        imageSearch: DesktopImageSearch? = nil,
        imageDescriptions: ImageCaptionsStatus? = nil
    ) {
        self.context = context
        self.overview = overview
        self.credentials = credentials
        self.localSetup = localSetup
        self.roleProviders = roleProviders
        self.imageSearch = imageSearch
        self.imageDescriptions = imageDescriptions
    }

    /// The services offered for one kind of work alone, whichever it is.
    var servicesOfOneWork: [ProviderPreset] {
        roleProviders.sorted { $0.key < $1.key }.flatMap(\.value)
    }

    /// The sources whose older pictures can be fetched.
    var olderPictures: [OlderPictures]? {
        imageSearch?.olderPictures
    }

    /// Whether pictures are being read, described or fetched right now.
    private var picturesMoving: Bool {
        imageSearch?.status.state == .indexing || imageDescriptions?.state == .describing
            || olderPictures?.contains { $0.state.underway } == true
    }

    /// What the library is doing to set up a private model for `role`, while the role is unassigned.
    func setupLine(for role: String) -> (setup: DesktopLocalModelSetup, line: String)? {
        guard let setup = localSetup[role], overview?.assignmentDisplays[role]?.configured != true else { return nil }
        return (setup, setup.line(downloads: overview?.activeDownloads ?? []))
    }

    var readiness: DesktopAIReadiness? {
        overview.map(DesktopAIReadiness.resolve)
    }

    /// Whether the model just chosen for `role` is still loading.
    func starting(_ role: String) -> Bool {
        guard let since = chosen[role], let display = overview?.assignmentDisplays[role] else { return false }
        return display.configured && !display.available && Date().timeIntervalSince(since) < Self.startLimit
    }

    var hasDownloads: Bool {
        overview?.activeDownloads.isEmpty == false
    }

    /// How often to read again: often while something is moving.
    var refreshInterval: Duration {
        if hasDownloads || chosen.keys.contains(where: starting) { return .seconds(1) }
        return picturesMoving ? .seconds(3) : .seconds(30)
    }

    func load() async {
        let mark = UUID()
        generation = mark
        guard let context, context.isCurrent else {
            overview = nil
            credentials = []
            imageSearch = nil
            imageDescriptions = nil
            return
        }
        do {
            async let models: DesktopModelsRead = context.request("GET", "admin/models")
            async let keys = context.perform { try await $0.admin.listModelCredentials() }
            let result = try await (models, keys)
            guard generation == mark, context.isCurrent else { return }
            overview = result.0.overview
            localSetup = result.0.localSetup
            roleProviders = result.0.roleProviders
            credentials = result.1
            loadProblem = nil
            observe(result.0.overview)
            await useDownloaded()
            await loadPictures()
        } catch is CancellationError {} catch {
            guard generation == mark, context.isCurrent else { return }
            loadProblem = DesktopSettingsError.sentence(error, "Omnesis couldn’t read your AI settings. It will try again shortly.")
        }
    }

    // MARK: - Choosing models

    /// Uses `choice` for `role`, or nothing when `choice` is nil. Choices that leave the library's
    /// computer turn on sending to AI services first; the caller asks the person before that.
    /// `describeExisting` says whether a model that describes pictures starts with those already kept.
    func apply(_ choice: DesktopModelChoice?, for role: String, describeExisting: Bool? = nil) async throws {
        guard let context else { throw CancellationError() }
        awaited[role] = nil
        if let choice {
            let allows = !choice.onHost && overview?.inference.allowRemoteInference != true
            switch choice.apply {
            case .assign(let value):
                // In one change, so the permission is not left behind when the library refuses the model.
                var inference: [String: Any] = ["assignments": [role: value]]
                if allows { inference["allowRemoteInference"] = true }
                if let describeExisting { inference["imageCaptions"] = ["describeExisting": describeExisting] }
                // The library shows a model that describes pictures a test picture before it answers.
                try await context.mutate("PATCH", "admin/config", body: ["inference": inference], timeout: 120)
            case .activate(let id, let catalogRole):
                if allows { try await allowRemoteServices() }
                try await context.perform { try await $0.admin.activateModel(catalogId: id, role: catalogRole, capability: role) }
            }
        } else {
            try await context.perform { try await $0.admin.assignCapability(role: role, assignment: nil) }
        }
        chosen[role] = choice == nil ? nil : Date()
        await reloadAfterWrite()
    }

    /// Reads the overview again after a write; a failed read leaves the write in place.
    func reloadAfterWrite() async {
        guard let context, context.isCurrent else { return }
        do {
            let fresh: DesktopModelsRead = try await context.request("GET", "admin/models")
            guard context.isCurrent else { return }
            // Discard an older poll which may still be reading credentials.
            let mark = UUID()
            generation = mark
            overview = fresh.overview
            localSetup = fresh.localSetup
            observe(fresh.overview)
            await useDownloaded()
            if let keys = try? await context.perform({ try await $0.admin.listModelCredentials() }), generation == mark, context.isCurrent {
                credentials = keys
            }
            await loadPictures()
            await pending.refresh()
        } catch {
            DesktopSettingsError.record(error, "Reading AI settings after a change failed")
        }
    }

    // MARK: - Pictures

    private func loadPictures() async {
        await loadImageSearch()
        await loadImageDescriptions()
    }

    private func loadImageDescriptions() async {
        guard overview?.capabilities.contains(where: { $0.role == DesktopImageDescriptions.role }) == true else {
            imageDescriptions = nil
            return
        }
        guard let context, context.isCurrent,
              let fresh = try? await context.perform({ try await $0.admin.imageCaptions() }), context.isCurrent
        else { return }
        imageDescriptions = fresh
    }

    /// Has the chosen model describe the pictures kept before it was chosen as well.
    func describeExistingImages() async throws {
        guard let context else { throw CancellationError() }
        try await context.perform { try await $0.admin.setDescribeExistingImages(true) }
        imageDescriptions = try await context.perform { try await $0.admin.imageCaptions() }
    }

    /// Has the chosen model write every description again.
    func describeImagesAgain() async throws {
        guard let context else { throw CancellationError() }
        imageDescriptions = try await context.perform { try await $0.admin.describeImagesAgain() }
    }

    /// Has the chosen model try the pictures it failed on again, and no others.
    func retryFailedDescriptions() async throws {
        guard let context else { throw CancellationError() }
        imageDescriptions = try await context.perform { try await $0.admin.retryFailedImages() }
    }

    /// Fetches one source's pictures from before copies were kept. Nothing is deleted.
    func includeOlderPictures(sourceId: String) async throws {
        guard let context else { throw CancellationError() }
        try await context.perform { _ = try await $0.admin.resyncSource(sourceId: sourceId, content: .pictures) }
        await loadImageSearch()
    }

    func stopOlderPictures(sourceId: String) async throws {
        guard let context else { throw CancellationError() }
        try await context.perform { try await $0.admin.stopContentPass(sourceId: sourceId, content: .pictures) }
        await loadImageSearch()
    }

    /// Reads how far image search is. A failed read keeps what was read before; the next one follows on its own.
    private func loadImageSearch() async {
        guard overview?.capabilities.contains(where: { $0.role == DesktopImageSearch.role }) == true else {
            imageSearch = nil
            return
        }
        guard let context, context.isCurrent,
              let fresh: DesktopImageSearch = try? await context.request("GET", "admin/image-search"), context.isCurrent
        else { return }
        imageSearch = fresh
    }

    /// Has the chosen model read every small copy from the beginning.
    func readImagesAgain() async throws {
        guard let context else { throw CancellationError() }
        try await context.mutate("POST", "admin/image-search/reembed")
        await loadImageSearch()
    }

    /// Deletes the small copies kept for one source. Its items and their text stay.
    func deleteImageCopies(sourceId: String) async throws {
        guard let context else { throw CancellationError() }
        try await context.mutate("DELETE", "documents/previews?sourceId=" + pathPart(sourceId))
        await loadImageSearch()
    }

    // MARK: - Services

    enum ConnectFailure: Error, Equatable {
        /// The service refused the key.
        case keyRefused
        /// The service did not answer.
        case unreachable
        /// The key worked but the service offers no model that answers questions.
        case noModels
    }

    /// Whether a model already answers questions. Connecting a service never replaces it.
    var answersWithAModel: Bool {
        overview?.assignmentDisplays["agent"]?.configured == true
    }

    /// Whether the owner must first let the library reach services outside its own computer. Without that
    /// permission even checking a key fails.
    func needsPermission(toReach address: String?) -> Bool {
        overview?.inference.allowRemoteInference != true && !DesktopModelSelection.isOnHost(address)
    }

    func allowRemoteServices(_ allowed: Bool = true) async throws {
        try await context?.mutate("PATCH", "admin/config", body: ["inference": ["allowRemoteInference": allowed]])
    }

    /// Saves a service with `change`, then has the library reach it. One that does not work and was not there
    /// before is taken away again, with the permission `allowing` gave it.
    private func reach(
        _ key: String, existed: Bool, allowing: Bool, change: @escaping @MainActor (DesktopAPI) async throws -> Void
    ) async throws
        -> ProbeResult {
        guard let context else { throw CancellationError() }
        if allowing { try await allowRemoteServices() }
        try await context.perform(change)
        let probe = try await context.perform { try await $0.admin.probeBackend(key: key) }
        if !probe.ok, !existed {
            _ = try? await context.perform { try await $0.admin.removeHttpBackend(key: key) }
            if allowing { try? await allowRemoteServices(false) }
        }
        await reloadAfterWrite()
        guard probe.ok else { throw Self.failure(probe.reason) }
        return probe
    }

    /// Why a service that was reached did not work: only a refusal is about the key.
    static func failure(_ reason: String?) -> ConnectFailure {
        let refusal = #"\b40[13]\b|key|auth|forbidden|denied"#
        return reason?.range(of: refusal, options: [.regularExpression, .caseInsensitive]) == nil ? .unreachable : .keyRefused
    }

    /// Replaces the key of a connected service, leaving the rest of it as it is.
    func replaceKey(of key: String, with apiKey: String, allowing: Bool = false) async throws {
        _ = try await reach(key, existed: true, allowing: allowing) {
            try await $0.mutate("PATCH", "admin/config", body: ["inference": ["backends": [key: ["apiKey": apiKey]]]])
        }
    }

    /// Connects an OpenAI-compatible service with `apiKey`. Returns the models it offers for answers;
    /// the backend is removed again when the service refuses the key. `allowing` saves the permission
    /// the owner just gave, before the library reaches the service.
    func connect(preset: ProviderPreset, apiKey: String, allowing: Bool = false) async throws -> [String] {
        guard let url = preset.defaultUrl else { throw CancellationError() }
        let key = overview.flatMap { DesktopAIProviderCatalog.backendKey(for: preset, in: $0) } ?? preset.id
        let existed = overview?.inference.backends[key] != nil
        let probe = try await reach(key, existed: existed, allowing: allowing) {
            try await $0.admin.addHttpBackend(NewHttpBackend(
                key: key, url: url, apiKey: apiKey, apiPathPrefix: preset.apiPathPrefix, preset: preset.id
            ))
        }
        let models = DesktopAIProviderCatalog.answerModels(backend: overview?.inference.backends[key], preset: preset)
        let offered = models.isEmpty ? probe.models : models
        guard !offered.isEmpty else { throw ConnectFailure.noModels }
        return offered
    }

    /// Connects a server whose models the person then chooses for a kind of work; nothing is assigned.
    /// A server that does not answer is not kept; one that lists no models is, since a model's name can be typed.
    func connectServer(name: String, address: String, apiKey: String, preset: ProviderPreset?, allowing: Bool = false) async throws {
        _ = try await reach(name, existed: false, allowing: allowing) {
            try await $0.admin.addHttpBackend(NewHttpBackend(
                key: name, url: address, apiKey: apiKey.isEmpty ? nil : apiKey, apiPathPrefix: preset?.apiPathPrefix, preset: preset?.id
            ))
        }
    }

    /// Uses `model` of the connected service `key` for answers.
    func useForAnswers(backend key: String, model: String) async throws {
        let choice = DesktopModelChoice(
            id: key + "/" + model, title: model,
            onHost: DesktopModelSelection.isOnHost(overview?.inference.backends[key]?.url), apply: .assign(key + "/" + model)
        )
        try await apply(choice, for: "agent")
    }

    /// Saves a key Omnesis keeps in its credential store, then confirms it was saved.
    func saveCredential(_ entry: ModelCredentialEntry, fields: [String: String]) async throws {
        guard let context else { throw CancellationError() }
        try await context.perform { try await $0.admin.setModelCredentials(fileKey: entry.fileKey, fields: fields) }
        let current = try await context.perform { try await $0.admin.listModelCredentials() }
        guard context.isCurrent else { throw CancellationError() }
        credentials = current
        guard current.first(where: { $0.fileKey == entry.fileKey })?.configured == true else {
            throw DesktopAPIError.message("The key was not saved.")
        }
        await reloadAfterWrite()
    }

    func removeCredential(_ entry: ModelCredentialEntry) async throws {
        guard let context else { throw CancellationError() }
        try await context.perform { try await $0.admin.clearModelCredentials(fileKey: entry.fileKey) }
        await reloadAfterWrite()
    }

    /// Forgets a service, and every choice of one of its models with it.
    func removeBackend(key: String) async throws {
        guard let context else { throw CancellationError() }
        var inference: [String: Any] = ["backends": [key: NSNull()]]
        let roles = (overview?.inference.assignments ?? [:]).filter { $0.value.backendKey == key }.keys
        if !roles.isEmpty { inference["assignments"] = Dictionary(uniqueKeysWithValues: roles.map { ($0, NSNull()) }) }
        try await context.mutate("PATCH", "admin/config", body: ["inference": inference])
        await reloadAfterWrite()
    }

    func signOutOfChatGPT() async throws {
        guard let context else { throw CancellationError() }
        _ = try await context.perform { try await $0.admin.removeCodexBackend() }
        await reloadAfterWrite()
    }

    /// Starts a private model's download on the library's computer.
    func download(_ entry: CatalogEntry) async throws {
        guard let context else { throw CancellationError() }
        _ = try await context.perform { try await $0.admin.installModel(id: entry.id) }
        await reloadAfterWrite()
    }

    // MARK: - ChatGPT sign-in

    func startChatGPTSignIn() async throws -> CodexLoginFlow {
        guard let context else { throw CancellationError() }
        return try await context.perform { try await $0.admin.startCodexLogin() }
    }

    func chatGPTSignIn() async throws -> CodexLoginFlow? {
        guard let context else { throw CancellationError() }
        return try await context.perform { try await $0.admin.getCodexLogin() }
    }

    enum ChatGPTSignInEnd: Equatable {
        case signedIn
        /// Another sign-in took this one's place.
        case replaced
        case ended(reason: String?)
    }

    /// Waits until the sign-in `id` ends; it happens in the browser. A check that fails says nothing about
    /// it, so the next one follows.
    func chatGPTSignInEnd(_ id: String, checking interval: Duration = .seconds(3)) async throws -> ChatGPTSignInEnd {
        while true {
            try await Task.sleep(for: interval)
            let current: CodexLoginFlow?
            do { current = try await chatGPTSignIn() } catch is CancellationError { throw CancellationError() } catch { continue }
            try Task.checkCancellation()
            if let current, current.id != id { return .replaced }
            switch current?.status {
            case "pending": continue
            case "complete": return .signedIn
            default: return .ended(reason: current?.reason)
            }
        }
    }

    func cancelChatGPTSignIn() async {
        guard let context else { return }
        _ = try? await context.perform { try await $0.admin.cancelCodexLogin() }
    }

    var chatGPTRecommendation: String? {
        guard let codex = overview?.inference.codex else { return nil }
        return DesktopModelSelection.recommendedChatGPTModel(codex)
    }

    /// The resolved assignment distinguishes a ChatGPT plan from an OpenAI API key.
    var chatGPTAnswerModel: String? {
        guard let overview, overview.inference.allowRemoteInference == true,
              let display = overview.assignmentDisplays["agent"], display.configured, display.available,
              let assignment = overview.inference.assignments["agent"], assignment.kind == "codex",
              let id = assignment.model, let codex = overview.inference.codex,
              chatGPTRecommendation != nil, codex.models.contains(id), codex.modelRoles?[id]?.contains("agent") == true
        else { return nil }
        return id
    }

    /// Sign-in may fill an empty role, but can never replace an existing answer model.
    func finishChatGPTSignIn() async throws {
        guard let context else { throw CancellationError() }
        let status = try await context.perform { try await $0.admin.refreshCodexBackend() }
        if overview?.assignmentDisplays["agent"]?.configured != true,
           let model = DesktopModelSelection.recommendedChatGPTModel(status) {
            try await assignFirstChatGPTModel(model, context: context)
        } else {
            await reloadAfterWrite()
        }
    }

    private func assignFirstChatGPTModel(_ model: String, context: DesktopAPIContext) async throws {
        do {
            try await context.mutate("POST", "admin/inference/codex/agent", body: ["model": model])
        } catch DesktopAPIError.refusal(status: 409, code: _, message: _) {
            // Another device chose a model during sign-in. Keep it and show the actual choice.
        }
        await reloadAfterWrite()
    }

    /// Only the switch confirmation supplies a replacement. Keep initial setup conditional
    /// on the gateway so a stale empty screen cannot overwrite a choice made elsewhere.
    func useChatGPT(confirmedReplacement: String? = nil) async throws {
        guard let context else { throw CancellationError() }
        guard let model = chatGPTRecommendation else { throw ConnectFailure.noModels }
        if let confirmedReplacement {
            guard confirmedReplacement == model else { throw ConnectFailure.noModels }
            let inference: [String: Any] = ["allowRemoteInference": true, "assignments": ["agent": "codex/" + model]]
            try await context.mutate("PATCH", "admin/config", body: ["inference": inference])
            await reloadAfterWrite()
        } else {
            try await assignFirstChatGPTModel(model, context: context)
        }
        try context.check()
        guard chatGPTAnswerModel == model else { throw DesktopAPIError.message("Check the current answer model and try again.") }
    }
}

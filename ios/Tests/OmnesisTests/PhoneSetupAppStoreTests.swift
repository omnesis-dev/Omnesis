// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

#if canImport(UIKit)
/// Phone setup as the running app sees it: offered once a pairing's gateway
/// client exists, skipped for a device that already hosts a source, and never
/// preceded by an automatic notification prompt.
@MainActor
final class PhoneSetupAppStoreTests: XCTestCase {
    private let deviceId = "11111111-1111-4111-8111-111111111111"
    /// Nothing listens here. A connection to it usually fails at once, but on
    /// a loaded simulator it can hang until the request times out, so an
    /// operation a test awaits never reaches it: unpair's self-revocation
    /// goes to `UnavailableGateway` instead.
    private let gatewayURL = "https://127.0.0.1:9"
    /// Movement and Places keep their switches in the shared defaults.
    private let sharedKeys = [ActivitySegmentsSettings.Keys.enabled, CoreLocationVisitsSettings.Keys.enabled]
    private var savedSharedValues: [String: Any] = [:]

    override func setUp() {
        super.setUp()
        savedSharedValues = [:]
        for key in sharedKeys {
            if let value = UserDefaults.standard.object(forKey: key) {
                savedSharedValues[key] = value
            }
            UserDefaults.standard.removeObject(forKey: key)
        }
    }

    override func tearDown() {
        for key in sharedKeys {
            if let value = savedSharedValues[key] {
                UserDefaults.standard.set(value, forKey: key)
            } else {
                UserDefaults.standard.removeObject(forKey: key)
            }
        }
        super.tearDown()
    }

    func testFreshPairingOffersPhoneSetupOnceTheGatewayClientExists() async throws {
        let progress = DictionaryDefaults()
        let store = try makeStore(progress: progress)

        await store.awaitPairingRuntimeForTesting()

        XCTAssertNotNil(store.admin)
        XCTAssertEqual(store.phoneSetup.presentation, .firstRun)
        XCTAssertTrue(store.phoneSetup.isGateActive)
        XCTAssertEqual(store.phoneSetup.flow.screen, .connected)
        XCTAssertNil(PhoneSetupProgressStore(defaults: progress).completedForDeviceId)
    }

    func testDeviceAlreadyHostingASourceIsMarkedSetUpWithoutShowing() async throws {
        let progress = DictionaryDefaults()
        let health = HealthSettings(defaults: DictionaryDefaults(values: [HealthSettings.Keys.appleHealthEnabled: true]))
        let store = try makeStore(health: health, progress: progress)
        XCTAssertTrue(store.phoneSetup.isGateActive, "the gate holds while setup may still appear")

        await store.awaitPairingRuntimeForTesting()

        XCTAssertNil(store.phoneSetup.presentation)
        XCTAssertFalse(store.phoneSetup.isGateActive)
        XCTAssertEqual(PhoneSetupProgressStore(defaults: progress).completedForDeviceId, deviceId)
    }

    func testForegroundAndLaunchNeverShowTheNotificationPrompt() async throws {
        let center = RecordingNotificationPermissionCenter(health: .notDetermined)
        let store = try makeStore(progress: DictionaryDefaults(), notifications: center)
        await store.awaitPairingRuntimeForTesting()
        installStubAdmin(on: store)

        store.bindAppDelegate(OmnesisAppDelegate())
        await store.onActive()

        let requests = await center.requests
        XCTAssertEqual(requests, 0)
    }

    func testRegistrationProceedsOnceNotificationsAreAllowed() async throws {
        let center = RecordingNotificationPermissionCenter(health: .ok)
        let store = try makeStore(progress: DictionaryDefaults(), notifications: center)
        await store.awaitPairingRuntimeForTesting()
        installStubAdmin(on: store)

        await store.requestPushAndRegister()

        let requests = await center.requests
        XCTAssertEqual(requests, 0)
        XCTAssertTrue(store.acceptPushTokenCallback(), "a token callback is expected after registering")
    }

    func testUnpairKeepsSetupProgressForTheDeviceAndForgetsSourceIssues() async throws {
        let progress = DictionaryDefaults()
        let progressStore = PhoneSetupProgressStore(defaults: progress)
        progressStore.completedForDeviceId = deviceId
        progressStore.saveProgress(savedRun(), deviceId: deviceId)
        let store = try makeStore(progress: progress)
        await store.awaitPairingRuntimeForTesting()
        installStubAdmin(on: store)
        store.localSourceActivator.installPreviewIssues([PhotosSetupStep.sourceId: "Something went wrong."])

        await store.unpair()

        XCTAssertEqual(progressStore.completedForDeviceId, deviceId)
        XCTAssertNotNil(progressStore.progress(for: deviceId))
        XCTAssertTrue(store.localSourceEnableIssues.isEmpty)
        XCTAssertNil(store.phoneSetup.presentation)
        XCTAssertFalse(store.phoneSetup.isGateActive)
    }

    func testPairingTheSameDeviceAgainAfterSetupNeitherHoldsNorPresents() async throws {
        let progress = DictionaryDefaults()
        PhoneSetupProgressStore(defaults: progress).completedForDeviceId = deviceId
        let exchange = StubExchange()
        exchange.response = .success(DevicePairResponse(
            device: .init(id: deviceId, name: "Fictional iPhone", kind: "ios"),
            tokenId: "generation_fictional",
            token: "omn_fictional",
            scopes: ["admin"]
        ))
        let store = try makeStore(progress: progress, exchange: exchange)
        await store.awaitPairingRuntimeForTesting()
        XCTAssertFalse(store.phoneSetup.isGateActive)

        await store.pairAsync(raw: "{\"v\":2,\"gatewayUrl\":\"\(gatewayURL)\",\"pairingCode\":\"AA-BB\"}")
        XCTAssertFalse(store.phoneSetup.isGateActive, "a device that has been through setup is never held")
        await store.awaitPairingRuntimeForTesting()

        XCTAssertEqual(store.pairing?.deviceId, deviceId)
        XCTAssertNil(store.phoneSetup.presentation)
        XCTAssertFalse(store.phoneSetup.isGateActive)
    }

    func testASavedRunResumesEvenThoughItTurnedASourceOn() async throws {
        let progress = DictionaryDefaults()
        PhoneSetupProgressStore(defaults: progress).saveProgress(savedRun(), deviceId: deviceId)
        let health = HealthSettings(defaults: DictionaryDefaults(values: [HealthSettings.Keys.appleHealthEnabled: true]))
        let store = try makeStore(health: health, progress: progress)

        await store.awaitPairingRuntimeForTesting()

        XCTAssertEqual(store.phoneSetup.presentation, .firstRun)
        XCTAssertEqual(store.phoneSetup.flow.selection, [AppleHealthSetupStep.sourceId])
        XCTAssertNil(PhoneSetupProgressStore(defaults: progress).completedForDeviceId)
    }

    // MARK: - A new pairing starts clean

    private var otherDeviceId: String {
        "22222222-2222-4222-8222-222222222222"
    }

    private func exchangeIssuing(_ id: String) -> StubExchange {
        let exchange = StubExchange()
        exchange.response = .success(DevicePairResponse(
            device: .init(id: id, name: "Fictional iPhone", kind: "ios"),
            tokenId: "generation_fictional",
            token: "omn_fictional",
            scopes: ["admin"]
        ))
        return exchange
    }

    private var pairingPayload: String {
        "{\"v\":2,\"gatewayUrl\":\"\(gatewayURL)\",\"pairingCode\":\"AA-BB\"}"
    }

    func testPairingANewDeviceClearsSwitchesLeftFromAnotherPairing() async throws {
        let progress = DictionaryDefaults()
        PhoneSetupProgressStore(defaults: progress).completedForDeviceId = otherDeviceId
        let owner = DictionaryDefaults(values: [LocalSourceOwnerRecord.key: otherDeviceId])
        let health = HealthSettings(defaults: DictionaryDefaults(values: [HealthSettings.Keys.appleHealthEnabled: true]))
        UserDefaults.standard.set(true, forKey: ActivitySegmentsSettings.Keys.enabled)
        let store = try makeStore(
            health: health,
            progress: progress,
            exchange: exchangeIssuing(deviceId),
            owner: owner,
            paired: false
        )
        await store.awaitPairingRuntimeForTesting()
        XCTAssertTrue(store.appleHealthEnabled, "nothing changes while unpaired")

        await store.pairAsync(raw: pairingPayload)

        XCTAssertFalse(store.appleHealthEnabled)
        XCTAssertFalse(store.activitySegmentsEnabled)
        XCTAssertTrue(store.enabledLocalSourceIds().isEmpty)
        XCTAssertTrue(store.localSourceActivator.pendingRegistrations.isEmpty, "nothing is registered")
        XCTAssertEqual(LocalSourceOwnerRecord(defaults: owner).deviceId, deviceId)
        XCTAssertNil(PhoneSetupProgressStore(defaults: progress).completedForDeviceId)
        XCTAssertEqual(store.phoneSetup.presentation, .firstRun, "setup shows as on a fresh app")
    }

    func testUnpairingThenPairingTheSameDeviceAgainKeepsSetupFinished() async throws {
        let progress = DictionaryDefaults()
        let store = try makeStore(progress: progress, exchange: exchangeIssuing(deviceId))
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }
        XCTAssertEqual(store.phoneSetup.presentation, .firstRun)
        store.phoneSetup.complete()
        XCTAssertEqual(PhoneSetupProgressStore(defaults: progress).completedForDeviceId, deviceId)
        installStubAdmin(on: store)

        try await bounded(.seconds(20)) { await store.unpair() }
        try await bounded(.seconds(20)) { await store.pairAsync(raw: self.pairingPayload) }
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }

        XCTAssertEqual(store.pairing?.deviceId, deviceId, "the gateway gives this install its device back")
        XCTAssertNil(store.phoneSetup.presentation, "the device already finished setup")
        XCTAssertEqual(PhoneSetupProgressStore(defaults: progress).completedForDeviceId, deviceId)
        XCTAssertEqual(
            RootScreen.choose(isPaired: store.pairing != nil, setupPresentation: store.phoneSetup.presentation),
            .home
        )
    }

    func testRepairingTheSameDeviceKeepsSetupFinished() async throws {
        let progress = DictionaryDefaults()
        let store = try makeStore(progress: progress, exchange: exchangeIssuing(deviceId))
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }
        store.phoneSetup.complete()
        installStubAdmin(on: store)

        try await bounded(.seconds(20)) { await store.beginRepair() }
        try await bounded(.seconds(20)) { await store.pairAsync(raw: self.pairingPayload) }
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }

        XCTAssertEqual(store.pairing?.deviceId, deviceId)
        XCTAssertNil(store.phoneSetup.presentation)
        XCTAssertEqual(PhoneSetupProgressStore(defaults: progress).completedForDeviceId, deviceId)
        XCTAssertEqual(
            RootScreen.choose(isPaired: store.pairing != nil, setupPresentation: store.phoneSetup.presentation),
            .home
        )
    }

    func testSwitchesWithNoRecordedPairingAreClearedWhenPairing() async throws {
        let health = HealthSettings(defaults: DictionaryDefaults(values: [HealthSettings.Keys.appleHealthEnabled: true]))
        let owner = DictionaryDefaults()
        let store = try makeStore(
            health: health,
            progress: DictionaryDefaults(),
            exchange: exchangeIssuing(deviceId),
            owner: owner,
            paired: false
        )
        await store.awaitPairingRuntimeForTesting()

        await store.pairAsync(raw: pairingPayload)

        XCTAssertFalse(store.appleHealthEnabled)
        XCTAssertEqual(LocalSourceOwnerRecord(defaults: owner).deviceId, deviceId)
    }

    func testPairingTheSameDeviceAgainKeepsItsSwitches() async throws {
        let health = HealthSettings(defaults: DictionaryDefaults(values: [HealthSettings.Keys.appleHealthEnabled: true]))
        let owner = DictionaryDefaults(values: [LocalSourceOwnerRecord.key: deviceId])
        let store = try makeStore(
            health: health,
            progress: DictionaryDefaults(),
            exchange: exchangeIssuing(deviceId),
            owner: owner,
            paired: false
        )
        await store.awaitPairingRuntimeForTesting()

        await store.pairAsync(raw: pairingPayload)

        XCTAssertTrue(store.appleHealthEnabled)
        XCTAssertEqual(LocalSourceOwnerRecord(defaults: owner).deviceId, deviceId)
    }

    func testALaunchWithAPairingKeepsItsSwitchesAndRecordsTheirOwner() async throws {
        let health = HealthSettings(defaults: DictionaryDefaults(values: [HealthSettings.Keys.appleHealthEnabled: true]))
        let owner = DictionaryDefaults()
        let store = try makeStore(health: health, progress: DictionaryDefaults(), owner: owner)

        await store.awaitPairingRuntimeForTesting()

        XCTAssertTrue(store.appleHealthEnabled)
        XCTAssertEqual(LocalSourceOwnerRecord(defaults: owner).deviceId, deviceId)
    }

    // MARK: - Decided permissions show no prompt

    func testTurningOnNotificationsThatAreAlreadyAllowedShowsNoPrompt() async throws {
        let center = RecordingNotificationPermissionCenter(health: .ok)
        let store = try makeStore(progress: DictionaryDefaults(), notifications: center)
        await store.awaitPairingRuntimeForTesting()
        installStubAdmin(on: store)
        let step = try XCTUnwrap(store.phoneSetup.step(id: NotificationsSetupStep.stepId))
        let promptsBefore = SystemPromptActivity.shared.promptsShown

        let outcome = await step.enable(choice: nil)

        XCTAssertEqual(outcome, .on)
        XCTAssertEqual(SystemPromptActivity.shared.promptsShown, promptsBefore, "a decided permission never waits on a prompt")
    }

    func testGrantingNotificationsInSetupStartsPushRegistrationStraightAway() async throws {
        let center = RecordingNotificationPermissionCenter(health: .notDetermined, afterRequest: .ok)
        let store = try makeStore(progress: DictionaryDefaults(), notifications: center)
        await store.awaitPairingRuntimeForTesting()
        installStubAdmin(on: store)
        let step = try XCTUnwrap(store.phoneSetup.step(id: NotificationsSetupStep.stepId))

        _ = await step.enable(choice: nil)

        XCTAssertTrue(
            store.acceptPushTokenCallback(),
            "registration starts with the grant, so a relay request can arrive before Finish"
        )
    }

    func testTurningOnUndecidedNotificationsCountsItsPrompt() async throws {
        let center = RecordingNotificationPermissionCenter(health: .notDetermined, afterRequest: .ok)
        let store = try makeStore(progress: DictionaryDefaults(), notifications: center)
        await store.awaitPairingRuntimeForTesting()
        installStubAdmin(on: store)
        let step = try XCTUnwrap(store.phoneSetup.step(id: NotificationsSetupStep.stepId))
        let promptsBefore = SystemPromptActivity.shared.promptsShown

        let outcome = await step.enable(choice: nil)

        XCTAssertEqual(outcome, .on)
        XCTAssertEqual(SystemPromptActivity.shared.promptsShown, promptsBefore + 1)
    }

    func testRegisteringForPushesNeverShowsTheNotificationPrompt() async throws {
        let center = RecordingNotificationPermissionCenter(health: .notDetermined)
        let store = try makeStore(progress: DictionaryDefaults(), notifications: center)
        await store.awaitPairingRuntimeForTesting()

        await store.requestPushAndRegister()

        let requests = await center.requests
        XCTAssertEqual(requests, 0)
        XCTAssertEqual(store.pushDeliveryHealth, .notDetermined)
        XCTAssertEqual(store.notificationPermission, .notDetermined)
    }

    func testALaunchOpensAConversationOnlyIfNoDestinationWasChosenFirst() async throws {
        let untouched = try makeStore(progress: DictionaryDefaults())
        await untouched.awaitPairingRuntimeForTesting()
        await untouched.onActive()
        XCTAssertNotNil(untouched.foregroundConversationRequest)

        // The menu was used before the scene became active.
        let chosen = try makeStore(progress: DictionaryDefaults())
        await chosen.awaitPairingRuntimeForTesting()
        chosen.homeDestinationChosen()
        await chosen.onActive()
        XCTAssertNil(chosen.foregroundConversationRequest)

        // The choice holds for that visit only.
        await chosen.onBackground()
        await chosen.onActive()
        XCTAssertNotNil(chosen.foregroundConversationRequest)
    }

    func testAskingForNotificationsShowsThePromptOnceAndReadsTheAnswer() async throws {
        let center = RecordingNotificationPermissionCenter(health: .notDetermined, afterRequest: .ok)
        let store = try makeStore(progress: DictionaryDefaults(), notifications: center)
        await store.awaitPairingRuntimeForTesting()

        let allowed = await store.requestNotificationPermission()

        let requests = await center.requests
        XCTAssertTrue(allowed)
        XCTAssertEqual(requests, 1)
        XCTAssertEqual(store.notificationPermission, .authorized)
    }

    /// A run that chose Apple Health and turned it on.
    private func savedRun() -> PhoneSetupFlow {
        var flow = PhoneSetupFlow(includesConnected: true)
        flow.showChoose()
        flow.toggle(AppleHealthSetupStep.sourceId, order: [AppleHealthSetupStep.sourceId])
        flow.startSteps()
        flow.record(.on, for: AppleHealthSetupStep.sourceId)
        return flow
    }

    private func installStubAdmin(on store: AppStore) {
        guard let url = URL(string: gatewayURL) else { return }
        store.injectAdminClientForTesting(AdminClient(baseURL: url, token: "omn_fictional", session: UnavailableGateway()))
    }

    private func makeStore(
        health: HealthSettings = HealthSettings(defaults: DictionaryDefaults()),
        photos: PhotosSettings = PhotosSettings(defaults: DictionaryDefaults()),
        progress: DictionaryDefaults,
        notifications: RecordingNotificationPermissionCenter = RecordingNotificationPermissionCenter(),
        exchange: StubExchange = StubExchange(),
        owner: DictionaryDefaults = DictionaryDefaults(),
        paired: Bool = true
    ) throws
        -> AppStore {
        let keychain = InMemoryStore()
        let credential = PairingCredentialBundle(
            url: gatewayURL,
            token: "omn_fictional",
            accountId: "local",
            deviceId: deviceId,
            name: "Fictional Gateway",
            scopes: ["admin"],
            tlsMode: PairingTlsMode.system.rawValue,
            fingerprint: nil
        )
        if paired {
            try keychain.set(credential.encoded(), forKey: PairingCredentialBundle.key)
        }
        let store = AppStore(
            service: PairingService(store: keychain, exchange: exchange, pinnedExchangeBuilder: { _ in nil }),
            healthSettings: health,
            photosSettings: photos,
            foregroundConversationStore: ForegroundConversationStore(),
            phoneSetupProgress: PhoneSetupProgressStore(defaults: progress),
            notificationPermissions: notifications,
            localSourceActivator: LocalSourceActivator(defaults: DictionaryDefaults()),
            localSourceOwner: LocalSourceOwnerRecord(defaults: owner),
            revocationSession: UnavailableGateway()
        )
        // Pairing starts a device socket and an agent event stream that
        // retry independently of the test. Keep the store alive until both
        // are stopped, even when the test throws during setup.
        addTeardownBlock {
            try await bounded(.seconds(20)) {
                await store.awaitPairingRuntimeForTesting()
                if store.pairing != nil {
                    await store.unpair()
                }
                XCTAssertFalse(store.pairingTransportRuntimeActiveForTesting)
                XCTAssertFalse(store.localCollectionActiveForTesting)
            }
        }
        return store
    }
}

// MARK: - Unpairing keeps what the same device resumes

/// Unpairing stops collection but keeps each source's switch, the Health
/// categories and the Photos access epoch for the device id they belong to.
/// The gateway keeps that device's sources and cursors, so a pairing that
/// lands on the same id carries on from them; one that lands on another id,
/// as an older gateway's new device row does, starts clean.
@MainActor
extension PhoneSetupAppStoreTests {
    private struct OptedInPhone {
        let health = HealthSettings(defaults: DictionaryDefaults())
        let photos = PhotosSettings(defaults: DictionaryDefaults())
        let progress = DictionaryDefaults()
        let owner = DictionaryDefaults()
        let categories: Set<HealthCategory> = [.sleep, .vitals, .mood]
    }

    /// A phone paired as `deviceId` that finished setup with Apple Health on
    /// for a chosen set of categories and Photos on in its first epoch.
    private func optedInPhone() -> OptedInPhone {
        let phone = OptedInPhone()
        phone.health.appleHealthEnabled = true
        phone.health.hasRequestedHealthKitAuthorization = true
        phone.health.enabledCategories = phone.categories
        phone.photos.enable()
        PhoneSetupProgressStore(defaults: phone.progress).completedForDeviceId = deviceId
        phone.owner.set(deviceId, forKey: LocalSourceOwnerRecord.key)
        return phone
    }

    private func makeStore(_ phone: OptedInPhone, issuing id: String) throws -> AppStore {
        try makeStore(
            health: phone.health,
            photos: phone.photos,
            progress: phone.progress,
            exchange: exchangeIssuing(id),
            owner: phone.owner
        )
    }

    func testUnpairStopsCollectionAndKeepsTheDevicesSourceState() async throws {
        let phone = optedInPhone()
        let epoch = phone.photos.accessEpoch
        let store = try makeStore(phone, issuing: deviceId)
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }
        installStubAdmin(on: store)
        XCTAssertTrue(store.localCollectionActiveForTesting)

        try await bounded(.seconds(20)) { await store.unpair() }

        XCTAssertNil(store.pairing)
        XCTAssertFalse(store.localCollectionActiveForTesting, "nothing collects once unpaired")
        XCTAssertFalse(store.pairingTransportRuntimeActiveForTesting, "no client keeps the old credentials")
        XCTAssertTrue(phone.health.appleHealthEnabled)
        XCTAssertEqual(phone.health.enabledCategories, phone.categories)
        XCTAssertTrue(phone.photos.enabled)
        XCTAssertEqual(phone.photos.accessEpoch, epoch)
        XCTAssertEqual(LocalSourceOwnerRecord(defaults: phone.owner).deviceId, deviceId)
    }

    func testUnpairThenPairingTheSameDeviceResumesWhereItStopped() async throws {
        let phone = optedInPhone()
        let epoch = phone.photos.accessEpoch
        let store = try makeStore(phone, issuing: deviceId)
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }
        installStubAdmin(on: store)

        try await bounded(.seconds(20)) { await store.unpair() }
        try await bounded(.seconds(20)) { await store.pairAsync(raw: self.pairingPayload) }
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }

        XCTAssertEqual(store.pairing?.deviceId, deviceId)
        XCTAssertTrue(store.appleHealthEnabled)
        XCTAssertEqual(store.enabledCategories, phone.categories, "the chosen categories, not the defaults")
        XCTAssertTrue(store.photosEnabled)
        XCTAssertEqual(
            phone.photos.accessEpoch,
            epoch,
            "the same epoch, so assets already delivered to this device are not sent again"
        )
        XCTAssertEqual(store.enabledLocalSourceIds(), ["apple-health:local", "photos:local"])
        XCTAssertTrue(store.localCollectionActiveForTesting, "collection resumes")
        XCTAssertNil(store.phoneSetup.presentation, "setup does not ask again")
    }

    func testUnpairThenPairingAnotherDeviceStartsClean() async throws {
        let phone = optedInPhone()
        let store = try makeStore(phone, issuing: otherDeviceId)
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }
        installStubAdmin(on: store)

        try await bounded(.seconds(20)) { await store.unpair() }
        try await bounded(.seconds(20)) { await store.pairAsync(raw: self.pairingPayload) }
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }

        XCTAssertEqual(store.pairing?.deviceId, otherDeviceId)
        XCTAssertFalse(store.appleHealthEnabled)
        XCTAssertEqual(store.enabledCategories, HealthSettings.defaultEnabledCategories)
        XCTAssertFalse(phone.health.appleHealthEnabled)
        XCTAssertFalse(store.photosEnabled)
        XCTAssertFalse(phone.photos.enabled)
        XCTAssertTrue(store.enabledLocalSourceIds().isEmpty)
        XCTAssertEqual(LocalSourceOwnerRecord(defaults: phone.owner).deviceId, otherDeviceId)
        XCTAssertEqual(store.phoneSetup.presentation, .firstRun, "another device is offered setup")
    }
}

/// A gateway that answers every request as unavailable.
private final class UnavailableGateway: URLSessionLike, @unchecked Sendable {
    func data(for request: URLRequest) async throws -> (Data, URLResponse) {
        let response = try XCTUnwrap(
            HTTPURLResponse(url: XCTUnwrap(request.url), statusCode: 503, httpVersion: nil, headerFields: nil)
        )
        return (Data(), response)
    }
}

/// Answers notification settings from a script and counts prompt requests.
private actor RecordingNotificationPermissionCenter: NotificationPermissionCenter {
    private var health: PushDeliveryHealth
    private let afterRequest: PushDeliveryHealth
    private(set) var requests = 0

    init(health: PushDeliveryHealth = .notDetermined, afterRequest: PushDeliveryHealth = .ok) {
        self.health = health
        self.afterRequest = afterRequest
    }

    func deliveryHealth() async -> PushDeliveryHealth {
        health
    }

    func requestAuthorization() async throws -> Bool {
        requests += 1
        health = afterRequest
        return afterRequest.setupPermission == .authorized
    }
}
#endif

// MARK: - Re-pairing confirms the connection

// Re-pairing is how a phone reaches its gateway at a new address. Once the
// new pairing lands, home says the phone is connected, from the pairing
// result alone; a re-pair that opens phone setup lets setup's own page say it.
#if canImport(UIKit)
@MainActor
extension PhoneSetupAppStoreTests {
    func testRepairingTheSameDeviceConfirmsTheConnectionOnHome() async throws {
        let store = try makeStore(progress: DictionaryDefaults(), exchange: exchangeIssuing(deviceId))
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }
        store.phoneSetup.complete()
        installStubAdmin(on: store)

        try await bounded(.seconds(20)) { await store.beginRepair() }
        XCTAssertNil(store.reconnectConfirmation)
        try await bounded(.seconds(20)) { await store.pairAsync(raw: self.pairingPayload) }
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }

        let confirmation = try XCTUnwrap(store.reconnectConfirmation)
        XCTAssertEqual(confirmation.title, "Connected to \(store.pairing?.gatewayName ?? "")")
        XCTAssertEqual(confirmation.address, gatewayURL)
        XCTAssertNotNil(ReconnectConfirmation.visible(
            store.reconnectConfirmation,
            on: RootScreen.choose(isPaired: true, setupPresentation: store.phoneSetup.presentation),
            setupGateActive: store.phoneSetup.isGateActive
        ), "home shows it")
    }

    func testRepairingIntoAnotherDeviceLeavesTheConfirmationToSetup() async throws {
        let exchange = exchangeIssuing(deviceId)
        let store = try makeStore(progress: DictionaryDefaults(), exchange: exchange)
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }
        store.phoneSetup.complete()
        installStubAdmin(on: store)

        try await bounded(.seconds(20)) { await store.beginRepair() }
        exchange.response = exchangeIssuing(otherDeviceId).response
        try await bounded(.seconds(20)) { await store.pairAsync(raw: self.pairingPayload) }
        try await bounded(.seconds(20)) { await store.awaitPairingRuntimeForTesting() }

        XCTAssertEqual(store.pairing?.deviceId, otherDeviceId)
        XCTAssertEqual(store.phoneSetup.presentation, .firstRun)
        XCTAssertNil(ReconnectConfirmation.visible(
            store.reconnectConfirmation,
            on: RootScreen.choose(isPaired: true, setupPresentation: store.phoneSetup.presentation),
            setupGateActive: store.phoneSetup.isGateActive
        ), "setup's own page confirms instead")
    }

    func testAFirstPairingHasNoReconnectConfirmation() async throws {
        let store = try makeStore(progress: DictionaryDefaults(), exchange: exchangeIssuing(deviceId), paired: false)
        await store.awaitPairingRuntimeForTesting()
        await store.pairAsync(raw: pairingPayload)
        XCTAssertNil(store.reconnectConfirmation)
    }
}
#endif

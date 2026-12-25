// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// What the catalogue says of a type that is there already, and what its page leaves to its setup.
final class SourceCatalogueTests: XCTestCase {
    private let studio = HostDevice(id: "studio", name: "Studio", kind: "collector", online: true)
    private let laptop = HostDevice(id: "laptop", name: "Laptop", kind: "collector", online: true)
    private let folder = SourceFormField(name: "path", label: "Folder", type: "path", isMemberScoped: true, required: true)
    private let mine = ListedSource(id: "mail:me", type: "mail", accountId: "me", deviceId: "studio")

    private func offer(_ change: (inout SourceOffer) -> Void = { _ in }) -> SourceOffer {
        var offer = SourceOffer(id: "mail", name: "Example Mail", provider: .init(id: "example", name: "Example"))
        offer.hosts = [.init(id: "studio", name: "Studio")]
        change(&offer)
        return offer
    }

    private func single(_ change: (inout SourceOffer) -> Void = { _ in }) -> SourceOffer {
        offer {
            $0.singleInstance = true
            change(&$0)
        }
    }

    private func catalogue(_ offer: SourceOffer, _ sources: ListedSource..., devices: [HostDevice]? = nil) -> SourceCatalogue {
        SourceCatalogue(offers: [offer], sources: sources, devices: devices ?? [studio, laptop])
    }

    private func changed(_ source: ListedSource, _ change: (inout ListedSource) -> Void) -> ListedSource {
        var source = source
        change(&source)
        return source
    }

    private func page(_ catalogue: SourceCatalogue, canMove: Bool = false, hasSettings: Bool = true) -> SourcePageSetup {
        catalogue.pageSetup(type: "mail", canMove: canMove, hasSettings: hasSettings)
    }

    func testATypeSaysHowMuchOfItThereIs() {
        XCTAssertNil(catalogue(offer()).tiles()[0].label)
        XCTAssertEqual(catalogue(offer(), mine).tiles()[0].label, "Added")
        let paused = changed(mine) { $0.enabled = false }
        XCTAssertEqual(catalogue(offer(), paused).tiles()[0].label, "Paused")
        let team = ListedSource(id: "mail:team", type: "mail", accountId: "team", deviceId: "laptop")
        XCTAssertEqual(catalogue(offer(), paused, team).tiles()[0].label, "2 accounts added")
        XCTAssertEqual(catalogue(offer(), paused, changed(team) { $0.enabled = false }).tiles()[0].label, "Paused")
    }

    func testHistoryAloneDoesNotCountAsAdded() throws {
        let json = #"{"id":"mail:me","type":"mail","accountId":"me","deviceId":"studio","enabled":false,"archived":true}"#
        let archived = try JSONDecoder().decode(ListedSource.self, from: Data(json.utf8))
        for offer in [offer(), single()] {
            XCTAssertEqual(catalogue(offer, archived).tiles()[0].sources, [])
            XCTAssertEqual(catalogue(offer, archived).state(of: offer), .add)
        }
    }

    func testAnotherAccountIsOfferedWhereATypeTakesSeveral() {
        XCTAssertEqual(page(catalogue(offer(), mine)), SourcePageSetup(next: .account))
    }

    func testACompanionIsSetUpOnAnotherDeviceWhateverIsThere() {
        let web = single {
            $0.pushBased = true
            $0.hasSetupGuide = true
            $0.hosts = []
        }
        let catalogue = catalogue(web, changed(mine) { $0.deviceId = "browser" })
        XCTAssertEqual(catalogue.tiles()[0].label, "Added")
        XCTAssertEqual(page(catalogue).next, .device)
    }

    func testAComputerStillFreeCanBeSetUpWhichAlsoJoinsTheSourceThereIs() {
        let both = single { $0.hosts.append(.init(id: "laptop", name: "Laptop")) }
        XCTAssertEqual(page(catalogue(both, mine)), SourcePageSetup(next: .device, coversJoin: true))
    }

    func testADeviceJoinsThroughTheSetupOnlyWhenItBringsValuesOfItsOwn() {
        let shared = changed(mine) {
            $0.multiDeviceMode = "partitioned"
            $0.joinCandidates = ["laptop"]
        }
        XCTAssertEqual(page(catalogue(single(), shared)), SourcePageSetup())
        let asking = single { $0.params = [folder] }
        XCTAssertEqual(page(catalogue(asking, shared)), SourcePageSetup(next: .device, coversJoin: true))
    }

    func testSharingASourceItsTypeAllowsSeveralComputersForGoesThroughTheSetup() {
        let shareable = single { $0.multiDeviceMode = "partitioned" }
        XCTAssertEqual(page(catalogue(shareable, mine)), SourcePageSetup(next: .device, coversJoin: true))
    }

    func testMovingStaysWithThePageUnlessThePageCannot() {
        let movable = catalogue(single(), mine)
        XCTAssertEqual(page(movable, canMove: true), SourcePageSetup())
        XCTAssertEqual(page(movable, canMove: false), SourcePageSetup(next: .device))
    }

    func testEachDevicesSettingsGoThroughTheSetupForWantOfASettingsPage() {
        let kept = single {
            $0.params = [folder]
            $0.multiDeviceMode = "partitioned"
        }
        let catalogue = catalogue(kept, changed(mine) { $0.multiDeviceMode = "partitioned" }, devices: [studio])
        XCTAssertEqual(page(catalogue, hasSettings: true), SourcePageSetup())
        XCTAssertEqual(page(catalogue, hasSettings: false), SourcePageSetup(coversSettings: true))
    }

    func testASourceOnlyItsOwnAppFeedsOffersNoSetupAndNeitherDoesOneNoComputerDescribes() {
        XCTAssertEqual(page(catalogue(offer { $0.pushBased = true }, mine)), SourcePageSetup())
        XCTAssertEqual(page(SourceCatalogue(sources: [mine])), SourcePageSetup())
    }
}

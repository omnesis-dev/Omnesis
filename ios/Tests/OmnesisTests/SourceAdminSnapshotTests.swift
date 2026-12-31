// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import SwiftUI
import XCTest

/// Managing a source that already exists: its devices, a resync of one of
/// them, its history import, and page capture.
extension PreviewSnapshotTests {
    private func sourceDetail(
        _ source: SourceRecord,
        status: SourceSyncStatus = SourceAdminPreviewData.status,
        lostDevices: [DeviceRecord] = [],
        outcomes: [SourceDetailAction: ActionOutcome] = [:],
        setup: ((inout SourceOffer) -> Void)? = nil
    )
        -> some View {
        let devices = SourceAdminPreviewData.devices.map { device in lostDevices.first { $0.id == device.id } ?? device }
        let catalogue = setup.map { change in
            var offer = SourceOffer(id: source.type, name: "Notes", provider: .init(id: "notes", name: "Notes"))
            change(&offer)
            let listed = ListedSource(id: source.id, type: source.type, accountId: source.accountId, deviceId: source.deviceId)
            return SourceCatalogue(offers: [offer], sources: [listed])
        }
        let store = AppStore.preview(
            sources: [source],
            statusesBySource: [source.id: status],
            deviceNames: Dictionary(uniqueKeysWithValues: devices.map { ($0.id, $0.name) }),
            sourceLabelByType: ["notes": "Notes"]
        )
        store.adminCoord.devicesToPairAgain = lostDevices
        return NavigationStack {
            SourceDetailView(
                sourceId: source.id,
                admin: SourceAdminModel(
                    devices: devices, descriptor: SourceAdminPreviewData.descriptor, catalogue: catalogue
                ),
                outcomes: outcomes
            )
        }
        .environment(store)
    }

    /// A device that lost its access leads to pairing it again, from the list and from the source's page.
    func testSourceOfADeviceToPairAgain() {
        let source = SourceAdminPreviewData.partitioned
        let lost = [SourceAdminPreviewData.lostDevice]
        let status = SourceAdminPreviewData.lostDeviceStatus
        snapshot(
            sourceDetail(source, status: status, lostDevices: lost),
            name: "source-reconnect-page",
            size: CGSize(width: 393, height: 1250)
        )
        let store = AppStore.preview(
            sources: PreviewMocks.sources + [source],
            statusesBySource: PreviewMocks.syncStatuses.merging([source.id: status]) { $1 },
            deviceNames: PreviewMocks.deviceNames,
            statusSnapshot: PreviewMocks.statusSnapshot,
            indexStats: PreviewMocks.indexStats,
            sourceLabelByType: ["notes": "Notes"]
        )
        store.adminCoord.devicesToPairAgain = lost
        snapshot(
            SourcesView(menuOpen: .constant(false)).environment(store),
            name: "source-reconnect-list",
            size: CGSize(width: 393, height: 1500)
        )
    }

    func testSourceAdminDetail() {
        snapshot(sourceDetail(SourceAdminPreviewData.partitioned), name: "source-admin-shared")
        snapshot(sourceDetail(SourceAdminPreviewData.exclusive), name: "source-admin-one-device")
    }

    /// The page of a source the person just removed from it.
    func testSourceRemovedHere() {
        snapshot(
            NavigationStack { SourceDetailView(sourceId: "notes:removed", removedName: "Notes") }
                .environment(AppStore.preview()),
            name: "source-removed-here"
        )
    }

    /// What setting the type up again adds, from the page of the source there is.
    func testSourceSetsUpAnother() {
        let source = SourceAdminPreviewData.exclusive
        let wholePage = CGSize(width: 393, height: 1250)
        snapshot(sourceDetail(source) { _ in }, name: "source-admin-another-account", size: wholePage)
        snapshot(
            sourceDetail(source) {
                $0.singleInstance = true
                $0.multiDeviceMode = "partitioned"
            },
            name: "source-admin-another-device",
            size: wholePage
        )
    }

    func testSourceAdminOutcomesStayBesideWhatWasPressed() {
        let source = SourceAdminPreviewData.partitioned
        let outcomes: [SourceDetailAction: ActionOutcome] = [
            .sync: .init(text: "Sync sent to studio-mac; failed on travel-laptop (offline)", failed: true),
            .pause: .init(text: "Omnesis did not answer. Try again.", failed: true),
            .remove: .init(text: "Omnesis did not answer. Try again.", failed: true),
        ]
        snapshot(
            sourceDetail(source, outcomes: outcomes), name: "source-admin-outcomes", size: CGSize(width: 393, height: 1500)
        )
        snapshot(
            sourceDetail(source).environment(\.dynamicTypeSize, .accessibility2),
            name: "source-admin-large-text",
            size: CGSize(width: 393, height: 2200)
        )
        snapshot(
            SourcesView(menuOpen: .constant(false))
                .environment(AppStore.preview(
                    sources: PreviewMocks.sources,
                    statusesBySource: PreviewMocks.syncStatuses,
                    statusSnapshot: PreviewMocks.statusSnapshot,
                    indexStats: PreviewMocks.indexStats
                ))
                .environment(\.dynamicTypeSize, .accessibility2),
            name: "sources-large-text",
            size: CGSize(width: 393, height: 2200)
        )
    }

    func testSourceAbout() {
        snapshot(
            NavigationStack {
                SourceAboutView(
                    source: SourceAdminPreviewData.partitioned, coverage: .read(SourceAdminPreviewData.watermark)
                )
            }
            .environment(AppStore.preview(
                deviceNames: Dictionary(uniqueKeysWithValues: SourceAdminPreviewData.devices.map { ($0.id, $0.name) }),
                sourceLabelByType: ["notes": "Notes"]
            )),
            name: "source-about"
        )
    }

    /// A source that stopped with a watch waiting for it, and a device nothing was heard from, with the owner's answers.
    func testSourceHowCurrent() {
        let exclusive = SourceAdminPreviewData.exclusive
        let shared = SourceAdminPreviewData.partitioned
        let stopped = SourceAdminPreviewData.stoppedStatus
        let quiet = SourceAdminPreviewData.quietDeviceStatus
        snapshot(sourceDetail(exclusive, status: stopped), name: "source-stopped")
        snapshot(sourceDetail(shared, status: quiet), name: "source-quiet-device")
        let store = AppStore.preview(
            sources: [shared],
            statusesBySource: [shared.id: quiet],
            deviceNames: Dictionary(uniqueKeysWithValues: SourceAdminPreviewData.devices.map { ($0.id, $0.name) }),
            sourceLabelByType: ["notes": "Notes"]
        )
        snapshot(NavigationStack { SourceAboutView(source: shared) }.environment(store), name: "source-about-current")
        let sections = store.noticeSections(for: quiet, source: shared)
        XCTAssertEqual(sections.map(\.waiting), [.init(sourceId: "notes:local", deviceId: "dev_travel")])
        snapshotPresented(
            Color.clear.sheet(isPresented: .constant(true)) { SourceNoticesSheet(sections: sections) }.environment(store),
            name: "source-quiet-device-notice"
        )
    }

    func testSourceHostChanges() {
        func sheet(_ change: HostChange, _ options: SourceAdminOptions, _ picked: String?) -> some View {
            HostChangeSheet(
                change: change,
                sourceName: "Notes",
                options: options,
                picked: picked,
                onConfirm: { _ in }
            )
        }
        let size = CGSize(width: 393, height: 460)
        let shared = SourceAdminPreviewData.partitionedOptions
        snapshot(sheet(.join, shared, nil), name: "source-host-join", size: size)
        snapshot(sheet(.detach, shared, "dev_travel"), name: "source-host-detach", size: size)
        snapshot(sheet(.move, SourceAdminPreviewData.exclusiveOptions, "dev_home"), name: "source-host-move", size: size)
    }

    func testSourceResyncOneDevice() {
        let options = SourceAdminPreviewData.partitionedOptions
        let sheet = SourceResyncSheet(
            sourceName: "Notes",
            modes: SourceResyncMode.allCases,
            brainNote: false,
            members: ResyncMembers(devices: options.members, modes: options.memberModes),
            initialMode: .fromScratch,
            initialDeviceId: "dev_travel",
            onConfirm: { _ in }
        )
        snapshot(sheet, name: "source-resync-one-device", size: CGSize(width: 393, height: 680))
    }

    func testSourceHistoryImport() {
        let size = CGSize(width: 393, height: 620)
        let half = HistoryImportProgress(phase: "Reading messages", processed: 1240, total: 5200)
        let done = HistoryImportSummary(imported: 4100, merged: 1080, skipped: 20)
        snapshot(
            HistoryImportSheet.preview(.form, values: ["kind": "folder", "path": "/Users/maya/Backups/phone"]),
            name: "source-import-form",
            size: size
        )
        snapshot(HistoryImportSheet.preview(.running(half, cancelling: false)), name: "source-import-running", size: size)
        snapshot(HistoryImportSheet.preview(.done(done)), name: "source-import-done", size: size)
        snapshot(HistoryImportSheet.preview(.failed("The folder holds no backup.")), name: "source-import-failed", size: size)
    }

    func testPageCapture() {
        func screen(
            _ policy: WebCapturePolicy,
            note: String? = nil,
            error: String? = nil,
            acted: WebCaptureSettingsScreen.Place = .add
        )
            -> some View {
            NavigationStack {
                WebCaptureSettingsScreen(
                    sourceId: "web:local", editor: WebCaptureEditor(policy: policy, note: note, error: error), acted: acted
                )
            }
            .environment(AppStore.preview())
        }
        let excluded = ["bank.example.com", "health.example.org"]
        snapshot(
            screen(
                .init(excludedDomains: excluded, screenshots: .init(enabled: true, available: true)),
                note: SourceAdminCopy.captureExcludedPurged(domain: "bank.example.com", count: 12)
            ),
            name: "page-capture"
        )
        snapshot(
            screen(
                .init(pause: .init(until: nil), screenshots: .init(enabled: false, available: false)),
                error: "Pair a browser before changing its capture settings",
                acted: .pause
            ),
            name: "page-capture-paused"
        )
    }
}

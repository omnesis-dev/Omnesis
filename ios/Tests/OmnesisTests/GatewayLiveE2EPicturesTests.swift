// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

@testable import Omnesis
import XCTest

/// Describing the pictures a gateway keeps and fetching a source's older ones,
/// against a live gateway. A scripted model says what every picture shows.
final class GatewayLiveE2EPicturesTests: GatewayLiveE2ECase {
    private static let photos = "photos:local"
    private static let model = "vision/scripted-vision"
    private static let description = "A turquoise kayak rests on a pebble shore."

    // MARK: - Image descriptions

    func testAModelDescribesTheKeptPictures() async throws {
        try await admin.createSource(type: "photos", accountId: "local", deviceId: deviceId)
        try await sendPicture()
        let before = try await eventually("the picture to be counted") {
            try await admin.imageCaptions()
        } until: { $0.images > 0 }
        XCTAssertEqual(before.state, .off)
        XCTAssertEqual(before.described, 0)

        try await admin.assignDescriber(Self.model, describeExisting: true)
        let described = try await eventually("the pictures to be described") {
            try await admin.imageCaptions()
        } until: { $0.state == .ready && $0.described > 0 }
        XCTAssertEqual(described.described, described.images)
        XCTAssertEqual(described.model, Self.model)
        XCTAssertEqual(described.describeExisting, true)
        XCTAssertNil(described.recipient, "the model runs beside the gateway")
        let overall = try await admin.modelOverview()
        XCTAssertNotNil(overall.capabilities.first { $0.role == CapabilityMeta.imageDescriptionsRole })

        let page = try await search.recentItems(sourceId: Self.photos, limit: 5)
        guard case .documents(let documents) = page.content else { return XCTFail("\(page.content)") }
        let id = try XCTUnwrap(documents.first).id
        let caption = try await search.getDocument(id: id).caption
        XCTAssertEqual(caption?.text, Self.description)
        XCTAssertEqual(caption?.model, "scripted-vision")
        let pictures = try await search.documentPictures(ids: [id], described: true)
        XCTAssertNotNil(pictures.previews[id])
        XCTAssertEqual(pictures.captions[id]?.text, Self.description)

        XCTAssertTrue(described.retriesFailed)
        let retried = try await admin.retryFailedImages()
        XCTAssertEqual(retried.again, 0, "no picture failed, so none is described again")

        _ = try await admin.describeImagesAgain()
        _ = try await eventually("every picture to be described again") {
            try await admin.imageCaptions()
        } until: { $0.state == .ready && $0.described == $0.images }

        try await admin.assignCapability(role: CapabilityMeta.imageDescriptionsRole, assignment: nil)
        let off = try await eventually("describing to stop") { try await admin.imageCaptions() } until: { $0.state == .off }
        XCTAssertEqual(off.images, described.images)
        try await removeSourceCompletely(Self.photos)
    }

    private func sendPicture() async throws {
        let gateway = GatewayClient(baseURL: baseURL, token: token, session: session)
        let taken = "2026-05-02T12:00:00.000Z"
        let content = "IMG_1001"
        let answer = try await gateway.ingestDocuments([DocumentInput(
            providerId: "photos",
            sourceId: Self.photos,
            externalId: "live-picture-1001",
            title: content,
            content: content,
            contentHash: DocumentInput.computeContentHash(content),
            metadata: DocumentMetadata(documentType: "photo"),
            sourceCreatedAt: taken,
            sourceUpdatedAt: taken
        )])
        XCTAssertTrue(answer.rejected.isEmpty)
        let sent = try await gateway.putDocumentPreview(DocumentPreviewUpload(
            providerId: "photos",
            sourceId: Self.photos,
            externalId: "live-picture-1001",
            contentType: "image/jpeg",
            width: 768,
            height: 576,
            capturedAt: taken,
            image: Data([0xFF, 0xD8, 0xFF, 0xE0]) + Data("kayak".utf8) + Data([0xFF, 0xD9])
        ), unmeteredOnly: false)
        XCTAssertEqual(sent, .accepted)
    }

    // MARK: - Older pictures

    private func olderPictures(of sourceId: String) async throws -> OlderPictures? {
        try await admin.imageSearchDetail().olderPictures?.first { $0.sourceId == sourceId }
    }

    func testOlderPicturesAreFetchedOnTheirOwnPausedAndStopped() async throws {
        let mail = "example-mail:maya.reeves@example.com"
        let source = try await required(admin.listSources().first { $0.id == mail })
        XCTAssertEqual(source.resyncContents, [ResyncContentOffer(content: .pictures, narrow: true, note: .mayMissInline)])

        let outcome = try await admin.resyncSource(sourceId: mail, content: .pictures)
        XCTAssertEqual(outcome.mode, SourceResyncMode.inPlace.rawValue)
        XCTAssertEqual(outcome.content, ResyncContent.pictures.rawValue)
        XCTAssertEqual(outcome.narrow, true)
        XCTAssertEqual(outcome.deviceIds, [fixture.studyDeviceId])
        let waiting = try await required(olderPictures(of: mail))
        XCTAssertEqual(waiting.state, .waiting)
        XCTAssertTrue(waiting.canStop)
        XCTAssertFalse(waiting.paused)

        try await admin.patchSource(sourceId: mail, enabled: false)
        let paused = try await required(olderPictures(of: mail))
        XCTAssertEqual(paused.progress, PictureCopy.sourcePaused)
        try await admin.patchSource(sourceId: mail, enabled: true)

        try await admin.stopContentPass(sourceId: mail, content: .pictures)
        let stopped = try await required(olderPictures(of: mail))
        XCTAssertEqual(stopped.state, .offered)
        XCTAssertEqual(stopped.startTitle, PictureCopy.includeOlder)
        XCTAssertEqual(stopped.cautions, [PictureCopy.mayMissInline])
    }

    func testReadingAWholeSourceForItsPicturesCannotBeStopped() async throws {
        let folder = try await required(admin.addSource(AddSourceRequest(
            deviceId: fixture.studyDeviceId,
            descriptorId: "example-folder",
            accountIds: ["notes"],
            params: ["folder": "/srv/notes"]
        )).first)
        let outcome = try await admin.resyncSource(sourceId: folder, content: .pictures)
        XCTAssertEqual(outcome.narrow, false)
        let waiting = try await required(olderPictures(of: folder))
        XCTAssertTrue(waiting.state.underway)
        XCTAssertFalse(waiting.canStop)
        XCTAssertEqual(waiting.cautions, [PictureCopy.wholeSourceUnderWay])
        let refused = try await refusal { try await admin.stopContentPass(sourceId: folder, content: .pictures) }
        XCTAssertEqual(refused.status, 409)
        XCTAssertEqual(refused.code, "CONTENT_PASS_NOT_STOPPABLE")
        try await removeSourceCompletely(folder)
    }
}

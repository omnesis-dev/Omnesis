// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
@testable import Omnesis

/// A photo library with only what small copies ask of one.
final class FakePhotoCopyLibrary: PhotoCopyLibrary, @unchecked Sendable {
    private let lock = NSLock()
    private var storedAssets: [PhotoAssetRef]
    private var storedRenders: [(id: String, allowDownload: Bool)] = []
    private var storedOnlyInCloud: Set<String> = []
    private var storedReduced: [String: Int] = [:]
    private var storedHidden: Set<String> = []

    init(_ assets: [PhotoAssetRef]) {
        storedAssets = assets
    }

    /// What the current access shows.
    var assets: [PhotoAssetRef] {
        get { lock.withLock { storedAssets } }
        set { lock.withLock { storedAssets = newValue } }
    }

    /// Photos with nothing on the phone but their record.
    var onlyInCloud: Set<String> {
        get { lock.withLock { storedOnlyInCloud } }
        set { lock.withLock { storedOnlyInCloud = newValue } }
    }

    /// Longest side of the reduced picture the phone has of a photo.
    var reducedSides: [String: Int] {
        get { lock.withLock { storedReduced } }
        set { lock.withLock { storedReduced = newValue } }
    }

    /// Photos that leave the current access while their picture loads.
    var hiddenWhileLoading: Set<String> {
        get { lock.withLock { storedHidden } }
        set { lock.withLock { storedHidden = newValue } }
    }

    var renders: [(id: String, allowDownload: Bool)] {
        lock.withLock { storedRenders }
    }

    func select(
        limit: Int,
        standing: @escaping @Sendable (String, Date, Date) -> PhotoCopyStanding
    ) async
        -> PhotoCopySelection {
        var selection = PhotoCopySelection()
        for asset in assets.sorted(by: { $0.creationDate > $1.creationDate }) {
            let found = standing(asset.localIdentifier, asset.creationDate, asset.modificationDate)
            selection.tally.count(found)
            if found == .ready, selection.next.count < limit { selection.next.append(asset) }
        }
        return selection
    }

    func render(_ asset: PhotoAssetRef, allowDownload: Bool) async -> PhotoCopyImage? {
        let id = asset.localIdentifier
        return lock.withLock {
            storedRenders.append((id, allowDownload))
            let jpeg = Data("picture of \(id)".utf8)
            if allowDownload || (!storedOnlyInCloud.contains(id) && storedReduced[id] == nil) {
                return PhotoCopyImage(jpeg: jpeg, width: 768, height: 576, reduced: false)
            }
            return storedReduced[id].map { PhotoCopyImage(jpeg: jpeg, width: $0, height: $0, reduced: true) }
        }
    }

    func isVisible(_ asset: PhotoAssetRef) async -> Bool {
        !hiddenWhileLoading.contains(asset.localIdentifier)
            && assets.contains { $0.localIdentifier == asset.localIdentifier }
    }
}

/// A gateway that accepts every copy unless told otherwise.
final class FakePhotoCopyGateway: PhotoCopyGateway, @unchecked Sendable {
    private let lock = NSLock()
    private var storedUploads: [(id: String, unmeteredOnly: Bool)] = []
    private var storedAnswers: [String: DocumentPreviewUploadResult] = [:]
    private var storedDeletions: [String] = []
    private var storedOffline = false
    private var storedDeletionError: (any Error)?
    private var storedBeforeAnswer: (@Sendable (String) async -> Void)?

    var uploads: [(id: String, unmeteredOnly: Bool)] {
        lock.withLock { storedUploads }
    }

    var deletions: [String] {
        lock.withLock { storedDeletions }
    }

    var answers: [String: DocumentPreviewUploadResult] {
        get { lock.withLock { storedAnswers } }
        set { lock.withLock { storedAnswers = newValue } }
    }

    var isOffline: Bool {
        get { lock.withLock { storedOffline } }
        set { lock.withLock { storedOffline = newValue } }
    }

    var deletionError: (any Error)? {
        get { lock.withLock { storedDeletionError } }
        set { lock.withLock { storedDeletionError = newValue } }
    }

    /// Runs while a copy is on its way.
    var beforeAnswer: (@Sendable (String) async -> Void)? {
        get { lock.withLock { storedBeforeAnswer } }
        set { lock.withLock { storedBeforeAnswer = newValue } }
    }

    func putDocumentPreview(_ upload: DocumentPreviewUpload, unmeteredOnly: Bool) async throws -> DocumentPreviewUploadResult {
        if isOffline { throw URLError(.notConnectedToInternet) }
        lock.withLock { storedUploads.append((upload.externalId, unmeteredOnly)) }
        await beforeAnswer?(upload.externalId)
        return answers[upload.externalId] ?? .accepted
    }

    func deleteDocumentPreviews(sourceId: String) async throws -> Int {
        if let deletionError { throw deletionError }
        lock.withLock { storedDeletions.append(sourceId) }
        return uploads.count
    }
}

/// A clock tests move by hand.
final class PhotoCopyClock: @unchecked Sendable {
    private let lock = NSLock()
    private var date = Date(timeIntervalSince1970: 1_780_000_000)

    var now: Date {
        lock.withLock { date }
    }

    func advance(by interval: TimeInterval) {
        lock.withLock { date += interval }
    }
}

extension PhotoAssetRef {
    static func copyFixture(_ id: String, created: Date, modified: Date? = nil) -> PhotoAssetRef {
        PhotoAssetRef(
            localIdentifier: id,
            externalId: "ext-\(id)",
            creationDate: created,
            modificationDate: modified ?? created,
            isScreenshot: false
        )
    }
}

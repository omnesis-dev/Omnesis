// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(Photos)
@testable import Omnesis
import Photos
import XCTest

final class PHPhotoLibraryReaderTests: XCTestCase {
    /// "Recently Added" holds videos beside photos, and only photos are read.
    func testRecentlyAddedTakesPhotosAndLeavesVideosOut() throws {
        let options = PHPhotoLibraryReader.recentPhotosOptions()
        let predicate = try XCTUnwrap(options.predicate)

        XCTAssertTrue(predicate.evaluate(with: ["mediaType": PHAssetMediaType.image.rawValue]))
        for other in [PHAssetMediaType.video, .audio, .unknown] {
            XCTAssertFalse(predicate.evaluate(with: ["mediaType": other.rawValue]))
        }
        XCTAssertEqual(options.sortDescriptors?.first?.key, "creationDate")
        XCTAssertEqual(options.sortDescriptors?.first?.ascending, false)
    }
}
#endif

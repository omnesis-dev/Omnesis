// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation

#if canImport(SwiftUI) && canImport(UIKit)

/// Small copies of photos, wired to this phone's pairing and Photos access.
@available(iOS 17.0, *)
extension AppStore {
    func makePhotoCopies() -> PhotoCopiesController {
        PhotoCopiesController(
            settings: photosSettings,
            makeLibrary: { PHPhotoCopyLibrary() },
            pairedGateway: { [weak self] in
                self?.pairing.map { GatewayClient(baseURL: $0.url, token: $0.token) }
            }
        )
    }

    /// Small copies are sent, and the share sheet says one is kept, only while
    /// the gateway has Image Understanding on.
    func applyImageUnderstanding(_ status: StatusSnapshot?) {
        photoCopies.follow(gatewayWantsCopies: status?.imageUnderstandingEnabled == true)
        if let status { ShareAppBridge.record(imageUnderstanding: status.imageUnderstandingEnabled) }
    }

    func startPhotoCopies(pairing: Pairing, assetIndex: AnalyzedAssetStore) {
        photoCopies.start(PhotoCopiesController.Runtime(
            scope: PhotoCopyUploader.Scope(deviceId: pairing.deviceId, accessEpoch: photosSettings.accessEpoch),
            gateway: GatewayClient(baseURL: pairing.url, token: pairing.token),
            assetIndex: assetIndex
        ))
    }

    /// A Photos sync that ended may have put documents on the gateway whose
    /// copies are now welcome.
    func resumePhotoCopies(after event: CollectorCore.Lifecycle) {
        switch event {
        case .completed(let sourceId, _, _, _, _) where sourceId == PhotosSetupStep.sourceId,
             .idle(let sourceId, _) where sourceId == PhotosSetupStep.sourceId:
            photoCopies.resume()
        default:
            break
        }
    }
}
#endif

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
import os
import SafariCaptureLink
import SafariServices

/// Safari hands each `runtime.sendNativeMessage` call from the extension's background script to a
/// new instance of this class. The extension holds no address and no credential, and neither does
/// this: it passes the message to this Mac's Omnesis background service and returns its answer.
/// When the service cannot be reached the answer is `network`, which keeps the page queued in
/// Safari until it can.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey]
        DispatchQueue.global(qos: .userInitiated).async {
            let reply = SafariCaptureForwarder.forward(message)
            let response = NSExtensionItem()
            response.userInfo = [SFExtensionMessageKey: reply]
            context.completeRequest(returningItems: [response], completionHandler: nil)
        }
    }
}

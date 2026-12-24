// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

#if DEBUG

@available(iOS 17.0, *)
#Preview("WatchDetail — firings") {
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[0],
            firings: PreviewMocks.watchFirings,
            firingSeq: nil,
            loading: false,
            loadError: nil,
            onRetry: {}
        )
        .navigationTitle("listing-unanswered")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — from a notification") {
    // Where a tap lands: the newest line, marked as the one that spoke.
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[0],
            firings: PreviewMocks.watchFirings,
            firingSeq: PreviewMocks.watchFirings.last?.seq,
            loading: false,
            loadError: nil,
            onRetry: {}
        )
        .navigationTitle("listing-unanswered")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — from an older notification") {
    // A tap that came late, on a banner other firings have since buried. The
    // marked line is the oldest one, not the top of the list.
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[0],
            firings: PreviewMocks.watchFirings,
            firingSeq: PreviewMocks.watchFirings.first?.seq,
            loading: false,
            loadError: nil,
            onRetry: {}
        )
        .navigationTitle("listing-unanswered")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — notified firing not on this page") {
    // A key this app could not place: the ledger renders, nothing is marked.
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[0],
            firings: PreviewMocks.watchFirings,
            firingSeq: 1,
            loading: false,
            loadError: nil,
            onRetry: {}
        )
        .navigationTitle("listing-unanswered")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — what it sent is unreadable") {
    // A failed read of one half must not be reported as the other half being
    // empty: the ledger the runtime did return still renders beside the error.
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[4],
            firings: PreviewMocks.watchFirings,
            firingSeq: nil,
            loading: false,
            loadError: nil,
            onRetry: {},
            disclosure: PreviewMocks.watchDisclosure,
            disclosed: true,
            egressError: URLError(.cannotConnectToHost),
            onRevoke: {}
        )
        .navigationTitle("invoice-due")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — still reading what it sent") {
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[4],
            firings: [],
            firingSeq: nil,
            loading: false,
            loadError: nil,
            onRetry: {},
            disclosure: PreviewMocks.watchDisclosure,
            disclosed: true,
            egressLoading: true,
            onRevoke: {}
        )
        .navigationTitle("invoice-due")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — nothing yet") {
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[1],
            firings: [],
            firingSeq: nil,
            loading: false,
            loadError: nil,
            onRetry: {}
        )
        .navigationTitle("large-payment")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

// MARK: - Definition previews

/// A definition in the shape the runtime stores, for the previews below.
/// Invented — nothing here comes from an indexed corpus.
@available(iOS 17.0, *)
private let previewDefinition = """
{
  "watch" : {
    "firing_policy" : "stays_active",
    "name" : "an-invoice-arrived",
    "nodes" : [
      {
        "filter" : {
          "documentType" : "email",
          "event" : [ "created" ],
          "source" : "gmail"
        },
        "id" : "invoice_email",
        "judge" : {
          "proposition" : "The message is an invoice asking for payment"
        },
        "type" : "source.document_event"
      }
    ]
  }
}
"""

@available(iOS 17.0, *)
#Preview("WatchDetail — definition open") {
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[0],
            firings: PreviewMocks.watchFirings,
            firingSeq: nil,
            loading: false,
            loadError: nil,
            onRetry: {},
            definition: previewDefinition
        )
        .navigationTitle("listing-unanswered")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — definition loading") {
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[0],
            firings: [],
            firingSeq: nil,
            loading: false,
            loadError: nil,
            onRetry: {},
            definitionLoading: true
        )
        .navigationTitle("listing-unanswered")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}

@available(iOS 17.0, *)
#Preview("WatchDetail — definition unreadable") {
    NavigationStack {
        WatchDetailContent(
            watch: PreviewMocks.watches[0],
            firings: [],
            firingSeq: nil,
            loading: false,
            loadError: nil,
            onRetry: {},
            definitionError: URLError(.cannotConnectToHost)
        )
        .navigationTitle("listing-unanswered")
        .navigationBarTitleDisplayMode(.inline)
    }
    .preferredColorScheme(.dark)
}
#endif
#endif

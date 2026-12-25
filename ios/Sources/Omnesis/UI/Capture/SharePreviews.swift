// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if DEBUG && os(iOS)
import SwiftUI

#Preview("Link") { ShareComposer(draft: PreviewMocks.shareDraft()) }
#Preview("Files") { ShareComposer(draft: PreviewMocks.shareDraft(files: true)) }
#Preview("Ask") { ShareComposer(draft: PreviewMocks.shareDraft(ask: true)) }
#Preview("Loading") { ShareComposer(draft: PreviewMocks.shareDraft(phase: .loading)) }
#Preview("Saving") { ShareComposer(draft: PreviewMocks.shareDraft(phase: .saving)) }
#Preview("Unpaired") { ShareComposer(draft: PreviewMocks.shareDraft(phase: .unavailable)) }
#Preview("Queued") { ShareComposer(draft: PreviewMocks.shareDraft(phase: .queued)) }
#Preview("Saved") { ShareComposer(draft: PreviewMocks.shareDraft(phase: .sent)) }
#Preview("Contact") { ShareComposer(draft: PreviewMocks.shareContact) }
#Preview("Recording") { ShareComposer(draft: PreviewMocks.shareRecording) }
#Preview("Image redaction") {
    ShareImageEditor(part: PreviewMocks.sharePhoto, redact: true) { _ in }
}

#Preview("Image editor") {
    ShareImageEditor(part: PreviewMocks.sharePhoto) { _ in }
}
#endif

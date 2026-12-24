// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// A value typed into a group: its name over the field, and under it what is wrong with it, or else what it is for.
@available(iOS 17.0, *)
struct GroupedField: View {
    let label: String
    @Binding var text: String
    var placeholder = ""
    var isSecret = false
    var problem: String?
    var hint: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            AddSourceTextInput(label: label, placeholder: placeholder, isSecret: isSecret, text: $text)
            if let problem {
                AddSourceProblem(text: problem)
            } else if let hint {
                Text(hint)
                    .font(.footnote)
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .hairlineFromEdge()
    }
}
#endif

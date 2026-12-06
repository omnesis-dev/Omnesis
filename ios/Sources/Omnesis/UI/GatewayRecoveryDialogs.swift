// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Foundation
#if canImport(SwiftUI) && canImport(UIKit)
import SwiftUI

/// The two ways Settings leads back to an unreachable gateway: "Re-pair with
/// gateway?" from the section's own action, and "Gateway address changed?"
/// from the address row or a failing connection row. Wording lives in
/// ``GatewayRecoveryCopy``.
@available(iOS 17.0, *)
private struct GatewayRecoveryDialogs: ViewModifier {
    @Binding var confirmingRepair: Bool
    @Binding var recovering: Bool
    let tlsMode: PairingTlsMode?
    let onEditAddress: () -> Void
    let onRepair: () -> Void

    func body(content: Content) -> some View {
        content
            .alert("Re-pair with gateway?", isPresented: $confirmingRepair) {
                Button("Re-pair", role: .destructive, action: onRepair)
                Button("Cancel", role: .cancel) {}
            } message: {
                Text(GatewayRecoveryCopy.repairMessage)
            }
            .alert(
                GatewayRecoveryCopy.title,
                isPresented: $recovering,
                presenting: tlsMode.map(GatewayRecoveryCopy.init(tlsMode:))
            ) { copy in
                if copy.offersAddressEdit {
                    Button("Edit address", action: onEditAddress)
                }
                Button("Re-pair", action: onRepair)
                Button("Cancel", role: .cancel) {}
            } message: { copy in
                Text(copy.message)
            }
    }
}

@available(iOS 17.0, *)
extension View {
    func gatewayRecoveryDialogs(
        confirmingRepair: Binding<Bool>,
        recovering: Binding<Bool>,
        tlsMode: PairingTlsMode?,
        onEditAddress: @escaping () -> Void,
        onRepair: @escaping () -> Void
    )
        -> some View {
        modifier(GatewayRecoveryDialogs(
            confirmingRepair: confirmingRepair,
            recovering: recovering,
            tlsMode: tlsMode,
            onEditAddress: onEditAddress,
            onRepair: onRepair
        ))
    }
}
#endif

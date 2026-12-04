// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.screenshots

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalInspectionMode
import com.github.takahirom.roborazzi.captureRoboImage
import dev.omnesis.android.designsystem.theme.OmnesisTheme
import dev.omnesis.android.pairing.PairingOperationException
import dev.omnesis.android.pairing.PairingStage
import dev.omnesis.android.transport.GatewayException
import dev.omnesis.android.ui.pairing.PairingContent
import dev.omnesis.android.ui.pairing.PairingViewModel
import dev.omnesis.android.ui.pairing.pairingErrorMessage
import java.security.KeyStoreException
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
class PairingDiagnosticsScreenshotTest {
    @Test fun pairing_refused_light() = refused(dark = false)
    @Test fun pairing_refused_dark() = refused(dark = true)
    @Test fun pairing_storage_light() = storage(dark = false)
    @Test fun pairing_storage_dark() = storage(dark = true)
    @Test fun pairing_activation_light() = activation(dark = false)
    @Test fun pairing_activation_dark() = activation(dark = true)
    @Test fun pairing_unavailable_light() = unavailable(dark = false)
    @Test fun pairing_unavailable_dark() = unavailable(dark = true)

    private fun refused(dark: Boolean) = capture(
        "pairing-diagnostic-refused", dark,
        PairingOperationException(PairingStage.EXCHANGE, GatewayException.Forbidden()),
    )

    private fun storage(dark: Boolean) = capture(
        "pairing-diagnostic-storage", dark,
        PairingOperationException(PairingStage.PREPARE_DEVICE, KeyStoreException("synthetic failure")),
    )

    private fun activation(dark: Boolean) = capture(
        "pairing-diagnostic-activation", dark,
        PairingOperationException(PairingStage.ACTIVATE_SESSION, IllegalStateException("synthetic failure")),
    )

    private fun unavailable(dark: Boolean) = capture(
        "pairing-diagnostic-unavailable", dark,
        PairingOperationException(PairingStage.EXCHANGE, GatewayException.ServerError(503, "<html>synthetic unavailable</html>")),
    )

    private fun capture(name: String, dark: Boolean, failure: Exception) {
        val theme = if (dark) "dark" else "light"
        captureRoboImage(filePath = "src/test/roborazzi/$name-$theme.png") {
            CompositionLocalProvider(LocalInspectionMode provides true) {
                OmnesisTheme(darkTheme = dark) {
                    PairingContent(
                        state = PairingViewModel.State(
                            mode = PairingViewModel.Mode.Manual,
                            gatewayUrl = "https://gateway.example.com",
                            pairingCode = "SYNTHETIC",
                            error = pairingErrorMessage(failure, "gateway.example.com"),
                        ),
                        onBack = {}, onShowScanner = {}, onShowManual = {}, onQrCode = {},
                        onUrlChange = {}, onCodeChange = {}, onFingerprintChange = {}, onToggleAdvanced = {}, onPair = {},
                    )
                }
            }
        }
    }
}

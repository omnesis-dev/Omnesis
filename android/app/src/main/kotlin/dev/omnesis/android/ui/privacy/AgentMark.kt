// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.privacy

import android.net.Uri
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Icon
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil.compose.SubcomposeAsyncImage
import dev.omnesis.android.designsystem.theme.OmTheme
import dev.omnesis.android.ui.devices.DeviceKindMeta
import java.util.Locale

/** Agent logo art from the paired gateway, keyed by [AgentLogo.key] (see [AgentLogoStore]). */
val LocalAgentLogos = compositionLocalOf<Map<String, String>> { emptyMap() }

/** The device kinds whose glyph says more than the generic agent mark. */
private val DEVICE_KIND_MARKS = setOf("collector", "cli", "portal", "ios", "android", "agent", "integration", "browser")

/**
 * Who a row is about: the logo of the app its caller signed in from, else the glyph of the device
 * kind it connected as, else the generic external-agent mark.
 */
@Composable
internal fun AgentMark(caller: AuditCaller, modifier: Modifier = Modifier, size: Dp = 16.dp) {
    val art = caller.logo?.let { LocalAgentLogos.current[it.key] }.orEmpty()
    val tint = "#%06X".format(Locale.ROOT, OmTheme.colors.textPrimary.toArgb() and 0xFFFFFF)
    val data = remember(art, tint) { agentLogoDataUri(art, tint)?.let(Uri::parse) }
    if (data == null) {
        AgentFallbackMark(caller, modifier.size(size))
        return
    }
    SubcomposeAsyncImage(
        model = data,
        contentDescription = null,
        contentScale = ContentScale.Fit,
        modifier = modifier.size(size),
        loading = { AgentFallbackMark(caller, Modifier.fillMaxSize()) },
        error = { AgentFallbackMark(caller, Modifier.fillMaxSize()) },
    )
}

@Composable
private fun AgentFallbackMark(caller: AuditCaller, modifier: Modifier) {
    val kind = caller.deviceKind?.takeIf { it in DEVICE_KIND_MARKS }
    Icon(
        imageVector = kind?.let(DeviceKindMeta::icon) ?: PrivacyExternalAgentGlyph,
        contentDescription = null,
        tint = OmTheme.colors.textSecondary,
        modifier = modifier,
    )
}

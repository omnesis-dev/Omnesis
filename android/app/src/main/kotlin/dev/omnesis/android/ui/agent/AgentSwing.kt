// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.structuralEqualityPolicy
import androidx.compose.ui.Modifier
import androidx.compose.ui.MotionDurationScale
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.platform.LocalInspectionMode
import androidx.compose.ui.res.imageResource
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.theme.OmTheme
import kotlin.math.roundToInt

// The final row of the 10-column Swing sheet is only half full.
private const val Columns = 10
private const val FrameCount = 125
private const val FrameMillis = 40
private const val RestingMark = 96

/** One five-second loop shared by thinking, turn gaps and running researchers. */
@Composable
internal fun AgentSwing(
    modifier: Modifier = Modifier,
    diameter: Dp = 24.dp,
    contentDescription: String = "Working",
) {
    val sheet = ImageBitmap.imageResource(R.drawable.omnesis_swing)
    val tile = sheet.width / Columns
    val tint = ColorFilter.tint(OmTheme.colors.brandLogo)
    val motion = rememberCoroutineScope().coroutineContext[MotionDurationScale]
    val frame = rememberSwingFrame(reduceMotion = motion?.scaleFactor == 0f)
    Canvas(modifier.size(diameter).semantics { this.contentDescription = contentDescription }) {
        // Read the clock only during drawing so streaming text and row layout stay untouched.
        val index = frame.value
        drawImage(
            image = sheet,
            srcOffset = IntOffset(index % Columns * tile, index / Columns * tile),
            srcSize = IntSize(tile, tile),
            dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()),
            colorFilter = tint,
        )
    }
}

/** Inspection and reduced motion never start a repeating frame clock. */
@Composable
internal fun rememberSwingFrame(reduceMotion: Boolean): State<Int> {
    if (LocalInspectionMode.current || reduceMotion) return remember { mutableIntStateOf(RestingMark) }

    val animation = rememberInfiniteTransition(label = "agentSwing").animateFloat(
        initialValue = 0f,
        targetValue = FrameCount.toFloat(),
        animationSpec = infiniteRepeatable(tween(FrameCount * FrameMillis, easing = LinearEasing)),
        label = "swingFrame",
    )
    // Only invalidate the canvas when the sprite cell changes, even on high-refresh screens.
    return remember(animation) {
        derivedStateOf(structuralEqualityPolicy()) { animation.value.toInt() % FrameCount }
    }
}

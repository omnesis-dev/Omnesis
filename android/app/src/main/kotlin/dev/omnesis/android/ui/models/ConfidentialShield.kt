// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.models

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.VerifiedUser
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Text
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.rememberTooltipState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.unit.isSpecified
import dev.omnesis.android.R
import dev.omnesis.android.designsystem.components.MiddleEllipsisText
import dev.omnesis.android.designsystem.theme.OmTheme
import kotlinx.coroutines.launch

/**
 * The shield shown right after a provider or model name served by a
 * confidential backend, whose requests the gateway encrypts to a hardware
 * enclave it has verified. Sized from [textStyle], the style of the name it
 * follows. Tapping or long-pressing it shows the explanation in a tooltip;
 * the tap is consumed, so it never triggers the action of the row it sits in.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
fun ConfidentialShield(textStyle: TextStyle, modifier: Modifier = Modifier) {
    val explanation = stringResource(R.string.confidential_inference_explanation)
    val tooltipState = rememberTooltipState(isPersistent = true)
    val scope = rememberCoroutineScope()
    val size = with(LocalDensity.current) {
        if (textStyle.fontSize.isSpecified) (textStyle.fontSize.toDp() * SHIELD_TO_FONT_SIZE) else 16.dp
    }
    TooltipBox(
        positionProvider = rememberOnScreenTooltipPosition(),
        tooltip = { PlainTooltip { Text(explanation) } },
        state = tooltipState,
        modifier = modifier,
        enableUserInput = false,
    ) {
        Icon(
            Icons.Filled.VerifiedUser,
            contentDescription = explanation,
            tint = OmTheme.colors.success,
            modifier = Modifier
                .combinedClickable(
                    role = Role.Image,
                    onClick = { scope.launch { tooltipState.show() } },
                    onLongClick = { scope.launch { tooltipState.show() } },
                )
                .size(size),
        )
    }
}

/**
 * A single-line, middle-truncated name followed by [ConfidentialShield] when
 * [confidential]. The name takes only the width it needs, so the shield sits
 * right after the text rather than at the end of the row. [spacing] separates
 * the name, the shield and [trailing].
 */
@Composable
fun NameWithConfidentialShield(
    text: String,
    style: TextStyle,
    color: Color,
    confidential: Boolean,
    modifier: Modifier = Modifier,
    spacing: Dp = 4.dp,
    trailing: @Composable RowScope.() -> Unit = {},
) {
    Row(
        modifier,
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(spacing),
    ) {
        MiddleEllipsisText(text = text, style = style, color = color, modifier = Modifier.weight(1f, fill = false))
        if (confidential) ConfidentialShield(style)
        trailing()
    }
}

/** The shield's size relative to the font size of the name it follows. */
private const val SHIELD_TO_FONT_SIZE = 1.15f

/**
 * Places the explanation above the shield, or below it when there is no room
 * above, centred on the shield but always kept inside the window: the shield
 * often sits near the screen's edge, where a centred tooltip would be cut off.
 */
@Composable
private fun rememberOnScreenTooltipPosition(): PopupPositionProvider {
    val density = LocalDensity.current
    return remember(density) {
        val gap = with(density) { 4.dp.roundToPx() }
        val margin = with(density) { 8.dp.roundToPx() }
        object : PopupPositionProvider {
            override fun calculatePosition(
                anchorBounds: IntRect,
                windowSize: IntSize,
                layoutDirection: LayoutDirection,
                popupContentSize: IntSize,
            ): IntOffset {
                val centred = anchorBounds.center.x - popupContentSize.width / 2
                val maxX = windowSize.width - popupContentSize.width - margin
                val x = if (maxX < margin) (windowSize.width - popupContentSize.width) / 2 else centred.coerceIn(margin, maxX)
                val above = anchorBounds.top - gap - popupContentSize.height
                val y = if (above >= 0) above else anchorBounds.bottom + gap
                return IntOffset(x, y)
            }
        }
    }
}

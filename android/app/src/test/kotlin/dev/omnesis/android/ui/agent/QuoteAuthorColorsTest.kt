// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.agent

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance
import dev.omnesis.android.designsystem.theme.OmnesisDarkColors
import dev.omnesis.android.designsystem.theme.OmnesisLightColors
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** The names of quoted people in the timeline's chat bubbles. */
class QuoteAuthorColorsTest {

    @Test
    fun names_are_readable_on_light_bubbles() {
        val theme = OmnesisLightColors
        val own = theme.accent.copy(alpha = 0.18f).compositeOver(theme.bgSecondary)
        for (author in theme.quoteAuthorColors()) {
            for (bubble in listOf(own, theme.bgTertiary)) {
                val contrast = (bubble.luminance() + 0.05f) / (author.luminance() + 0.05f)
                assertTrue("$author on $bubble is $contrast", contrast >= 4.5f)
            }
        }
    }

    @Test
    fun dark_theme_has_its_own_colors_in_the_same_order() {
        val dark = OmnesisDarkColors.quoteAuthorColors()
        assertEquals(OmnesisLightColors.quoteAuthorColors().size, dark.size)
        assertEquals(Color(0xFF7AAFCB), dark.first())
    }
}

// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.ui.sources.add

import androidx.lifecycle.SavedStateHandle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.isActive
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import kotlinx.coroutines.test.resetMain
import kotlinx.coroutines.test.setMain
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test

/** Which setups outlive their screen. */
@OptIn(ExperimentalCoroutinesApi::class)
class SetupKeeperTest {
    private val keeper = SetupKeeper()
    private val screen = SavedStateHandle()
    private val left = mutableListOf<String>()

    @Before
    fun useTestMain() = Dispatchers.setMain(UnconfinedTestDispatcher())

    @After
    fun restoreMain() = Dispatchers.resetMain()

    private fun opened() = keeper.open<String>(screen).also { it.flow = "sign-in" }

    @Test
    fun `a setup the system took the screen from is there when it comes back`() {
        val setup = opened()
        keeper.isScreenAway = true
        keeper.release(setup, left::add)
        assertSame(setup, keeper.open<String>(screen))
        assertTrue(setup.scope.isActive)
        assertTrue(left.isEmpty())
    }

    @Test
    fun `a setup whose screen the person left is over`() {
        val setup = opened()
        keeper.release(setup, left::add)
        assertEquals(listOf("sign-in"), left)
        assertFalse(setup.scope.isActive)
        assertNotSame(setup, keeper.open<String>(screen))
    }

    @Test
    fun `a setup is under way until it closes or its screen is left`() {
        assertFalse(keeper.isSettingUp)
        val setup = opened()
        assertTrue(keeper.isSettingUp)
        setup.flow = null
        assertFalse(keeper.isSettingUp)
        setup.flow = "sign-in"
        keeper.release(setup, left::add)
        assertFalse(keeper.isSettingUp)
    }

    @Test
    fun `closing the app ends what was kept`() {
        val setup = opened()
        keeper.isScreenAway = true
        keeper.release(setup, left::add)
        keeper.abandon()
        assertEquals(listOf("sign-in"), left)
        assertFalse(setup.scope.isActive)
    }
}

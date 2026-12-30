// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

package dev.omnesis.android.signin

import android.os.Build
import android.os.SystemClock
import android.util.Log
import android.view.KeyEvent
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Direction
import androidx.test.uiautomator.StaleObjectException
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import androidx.test.uiautomator.Until
import dev.omnesis.android.journeys.JourneyGateway
import java.net.InetSocketAddress
import java.net.Socket
import java.util.regex.Pattern

/** The phone as a person sees it: the app and Chrome, found by what they show. */
class Phone(private val gateway: JourneyGateway) {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    val device: UiDevice = UiDevice.getInstance(instrumentation)

    fun shell(command: String): String = device.executeShellCommand(command).trim()

    /**
     * Whether a source's setup is open. The app opens a decision that waits for the owner by itself,
     * but never over a setup; one that does is left there, for the test to fail on.
     */
    var isInSetup = false

    /** When the screen was last read afresh. */
    private var readAfreshAt = 0L

    /**
     * A decision the app opened by itself, found by its heading at the top of the page. Its answers
     * can be out of sight below it: on a small screen, or behind a keyboard Android left up from the
     * screen the decision opened over.
     */
    private val decision = By.pkg(APP).text(Pattern.compile(".+ wants to change what happens when this watch fires"))

    // Looking and touching

    fun see(selector: BySelector, timeoutMs: Long = STEP_MS): UiObject2 = checkNotNull(look(selector, timeoutMs)) {
        "$selector never appeared; on screen: ${texts()}"
    }

    fun see(text: String, timeoutMs: Long = STEP_MS): UiObject2 = see(By.pkg(APP).textContains(text), timeoutMs)

    /** Waits for [selector], sending away what an emulator, or a waiting decision, puts over it. */
    fun look(selector: BySelector, timeoutMs: Long): UiObject2? {
        val deadline = System.currentTimeMillis() + timeoutMs
        do {
            device.findObject(selector)?.let { return it }
            device.findObject(By.res("android", "aerr_wait"))?.let { runCatching { it.click() } }
            if (!isInSetup && device.hasObject(decision)) {
                // Back closes a keyboard before the page under it.
                hideKeyboard()
                device.pressBack()
                device.wait(Until.gone(decision), 5_000)
            }
            readAfresh()
            Thread.sleep(250)
        } while (System.currentTimeMillis() < deadline)
        return null
    }

    /**
     * Has the next look ask the phone what it shows, every few seconds. In between, looks are
     * answered from what was read before, which can lack a part of the screen for good when the
     * phone was too busy to say that it had changed.
     */
    private fun readAfresh() {
        val now = SystemClock.uptimeMillis()
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE || now - readAfreshAt < 5_000) return
        readAfreshAt = now
        instrumentation.uiAutomation.clearCache()
    }

    fun tap(selector: BySelector, timeoutMs: Long = STEP_MS) {
        repeat(3) {
            try {
                return see(selector, timeoutMs).click()
            } catch (_: StaleObjectException) {
                // Redrawn between being found and being touched.
            }
        }
        error("$selector never stood still")
    }

    fun tap(text: String) = tap(By.pkg(APP).text(text))

    /** Taps [text], scrolling to it when it is not in view. */
    fun tapInList(text: String) {
        val wanted = By.pkg(APP).textContains(text)
        look(wanted, 10_000)
        // A slow phone can carry a list past what is wanted, so it is looked for on the way back as well.
        for (direction in listOf(Direction.DOWN, Direction.UP)) {
            repeat(8) {
                if (look(wanted, 1_000) != null) return tap(wanted)
                device.findObject(By.pkg(APP).scrollable(true))?.scroll(direction, 0.6f)
            }
        }
        tap(wanted)
    }

    private fun texts() = device.findObjects(By.textContains("")).mapNotNull { runCatching { it.text }.getOrNull() }.filter { it.isNotBlank() }

    /** Keeps what is on the screen, for the script to collect. */
    fun shot(name: String) {
        shell("mkdir -p $SHOTS")
        device.waitForIdle(2_000)
        shell("screencap -p $SHOTS/$name.png")
    }

    // The app

    /** Clears the app and pairs it the way a person without a camera does. */
    fun pair() {
        shell("pm clear $APP")
        for (permission in listOf("CAMERA", "POST_NOTIFICATIONS")) shell("pm grant $APP android.permission.$permission")
        waitForGateway()
        val pairing = gateway.mintPairing("Sign-in phone")
        open()
        // A tap that lands while the launch screen is still leaving is dropped.
        val manual = By.pkg(APP).text("Enter code manually")
        val deadline = System.currentTimeMillis() + LONG_MS
        while (look(manual, 3_000) == null) {
            check(System.currentTimeMillis() < deadline) { "pairing never offered a code; on screen: ${texts()}" }
            for (text in listOf("Pair with your gateway", "Scan the gateway's QR code")) {
                device.findObject(By.pkg(APP).text(text))?.let { runCatching { it.click() } }
            }
        }
        tap(manual)
        see(By.pkg(APP).clazz("android.widget.EditText")).text = pairing.payload
        confirmPayload()
        tap("Pair")
        see("Connection verified", LONG_MS)
        tap("Choose what to add")
        tap("Skip for now")
        see(By.pkg(APP).desc("Menu"), LONG_MS)
    }

    /** Opens the confirmation. The field grows with what is put in it, so a tap can land in the field instead of on the button. */
    private fun confirmPayload() {
        val deadline = System.currentTimeMillis() + LONG_MS
        do {
            check(System.currentTimeMillis() < deadline) { "the pairing was never there to confirm; on screen: ${texts()}" }
            hideKeyboard()
            tap("Pair from payload")
        } while (look(By.pkg(APP).text("Confirm pairing"), 5_000) == null)
    }

    /** Puts the on-screen keyboard away. Without one, Back would leave the screen, so nothing is pressed. */
    private fun hideKeyboard() {
        if (!isKeyboardUp) return
        device.pressBack()
        val deadline = System.currentTimeMillis() + 5_000
        while (isKeyboardUp && System.currentTimeMillis() < deadline) Thread.sleep(250)
    }

    private val isKeyboardUp: Boolean get() = "mInputShown=true" in shell("dumpsys input_method")

    fun open() {
        shell("am start -W -n $APP/dev.omnesis.android.MainActivity -a android.intent.action.MAIN -c android.intent.category.LAUNCHER")
    }

    fun close() {
        isInSetup = false
        shell("am force-stop $APP")
    }

    /** Opens the app on its sources. A decision that opens meanwhile closes the menu, which is opened again. */
    fun openSources() {
        open()
        val deadline = System.currentTimeMillis() + LONG_MS
        while (look(By.pkg(APP).desc("Add a source"), 3_000) == null) {
            check(System.currentTimeMillis() < deadline) { "the sources never opened; on screen: ${texts()}" }
            val next = device.findObject(By.pkg(APP).text("Sources")) ?: device.findObject(By.pkg(APP).desc("Menu"))
            runCatching { next?.click() }
        }
    }

    val appProcess: String get() = shell("pidof $APP")

    /**
     * Stops every thread of the app, or lets them go on: what Android's freezer does. Its own command
     * for that, `am freeze`, has no way back on Android 14.
     */
    fun pauseApp(isPaused: Boolean) {
        val process = appProcess
        check(process.toIntOrNull() != null) { "Expected one running app process" }
        val signal = if (isPaused) "STOP" else "CONT"
        val output = shell("run-as $APP kill -$signal $process")
        check(output.isEmpty()) { "Could not send $signal: $output" }
        // Signal delivery is asynchronous. Keep checking the original PID so
        // a restart or a failed /proc read cannot count as a successful resume.
        val deadline = SystemClock.elapsedRealtime() + 5_000
        while (true) {
            val stat = shell("run-as $APP cat /proc/$process/stat")
            val state = stat.substringAfterLast(") ", "").firstOrNull()
            check(stat.startsWith("$process (") && state != null) { "Lost the app process after $signal" }
            if (if (isPaused) state == 'T' else state in "RSD") return
            check(SystemClock.elapsedRealtime() < deadline) { "App stayed in state $state after $signal" }
            SystemClock.sleep(50)
        }
    }

    /** Checks that no page of the browser is left behind the app; one that is closed but not yet cleared away is marked `f`. */
    fun seeNoTab() {
        val deadline = System.currentTimeMillis() + STEP_MS
        while (true) {
            val open = shell("dumpsys activity activities").lines()
                .filter { "Hist " in it && "CustomTabActivity" in it && " f}" !in it }
            if (open.isEmpty()) return
            check(System.currentTimeMillis() < deadline) { "the browser's page is still open: $open" }
            Thread.sleep(500)
        }
    }

    // The browser

    /**
     * Waits for the whole of the provider's page, past whatever Chrome asks the first time it is
     * opened. Chrome can describe a page to other apps as it stood while its tab was opening, its
     * title alone or without one of its buttons, for as long as the page is open; such a page is
     * closed and opened again. So is one that stays empty, which Chrome can go on loading for good.
     * The page is whole once both "Approve" and "Decline" are on it.
     */
    fun seeConsent() {
        val approve = By.pkg(CHROME).text("Approve")
        val decline = By.pkg(CHROME).text("Decline")
        val deadline = System.currentTimeMillis() + LONG_MS
        var openedAt = System.currentTimeMillis()
        while (System.currentTimeMillis() < deadline) {
            if (look(decline, 8_000) != null && look(approve, 2_000) != null) return
            for (text in listOf("Use without an account", "Accept & continue", "No thanks", "Got it")) {
                device.findObject(By.pkg(CHROME).text(text))?.let {
                    runCatching { it.click() }
                    openedAt = System.currentTimeMillis()
                }
            }
            val isStuck = device.hasObject(By.pkg(CHROME)) && System.currentTimeMillis() - openedAt >= EMPTY_PAGE_MS
            val isPartShown = device.hasObject(By.pkg(CHROME).text(PAGE_TITLE))
            if ((isStuck || isPartShown) && !(device.hasObject(approve) && device.hasObject(decline))) {
                Log.i("SignInReturnTest", "Chrome does not show the whole page; opening it again: ${texts()}")
                leavePage()
                tap(OPEN)
                openedAt = System.currentTimeMillis()
            }
        }
        error("the provider's page never appeared whole; on screen: ${texts()}")
    }

    fun tapOnPage(text: String) {
        seeConsent()
        tap(By.pkg(CHROME).text(text))
    }

    /**
     * Goes back from the browser's page to the app. What stands over the page for a moment, such as
     * a menu or Android's note of what was copied, takes the first Back for itself.
     */
    fun leavePage() {
        repeat(4) {
            device.pressBack()
            if (look(By.pkg(APP), 5_000) != null) return
        }
        error("the browser's page never closed; on screen: ${texts()}")
    }

    /** Copies where a link of the page in front leads, from what Chrome offers when it is held. */
    fun copyAddressOf(link: String) {
        seeConsent()
        see(By.pkg(CHROME).text(link)).longClick()
        tap(By.pkg(CHROME).text("Copy link address"))
    }

    /** Pastes the address that was copied last into the app's one field, in place of what is there. */
    fun paste() {
        val field = By.pkg(APP).clazz("android.widget.EditText")
        tap(field)
        // Android can drop a key while the input method switches to the new editor.
        // The emulator is configured to show its soft keyboard even with a hardware one.
        val deadline = SystemClock.elapsedRealtime() + STEP_MS
        while (!isKeyboardUp) {
            check(SystemClock.elapsedRealtime() < deadline) { "The sign-in keyboard never opened" }
            SystemClock.sleep(100)
        }
        see(field.focused(true))
        // Android can still drop the key then, so it is pressed until the address is there.
        repeat(5) {
            device.pressKeyCode(KeyEvent.KEYCODE_A, KeyEvent.META_CTRL_ON)
            check(device.pressKeyCode(KeyEvent.KEYCODE_PASTE)) { "Android did not accept the paste key" }
            if (look(By.copy(field).textStartsWith("http://"), 5_000) != null) return
        }
        error("the address was never pasted; on screen: ${texts()}")
    }

    /** Takes the phone off every network, or puts it back; its own address goes on working. */
    fun connect(isConnected: Boolean) {
        shell("cmd connectivity airplane-mode ${if (isConnected) "disable" else "enable"}")
        if (isConnected) waitForGateway()
    }

    /** Waits until the phone reaches the gateway; an emulator has no network yet when it says it has started. */
    private fun waitForGateway() {
        val (host, port) = gateway.hostAndPort.split(':')
        val deadline = System.currentTimeMillis() + LONG_MS
        while (runCatching { Socket().use { it.connect(InetSocketAddress(host, port.toInt()), 2_000) } }.isFailure) {
            check(System.currentTimeMillis() < deadline) { "the phone never reached the gateway" }
            Thread.sleep(500)
        }
    }

    /** Has Android destroy every activity as soon as it is out of sight, as it does when memory is short. */
    fun keepActivities(keep: Boolean) {
        val automation = instrumentation.uiAutomation
        automation.adoptShellPermissionIdentity("android.permission.SET_ALWAYS_FINISH")
        try {
            val manager = Class.forName("android.app.ActivityManager").getMethod("getService").invoke(null)!!
            manager.javaClass.getMethod("setAlwaysFinish", Boolean::class.javaPrimitiveType).invoke(manager, !keep)
        } finally {
            automation.dropShellPermissionIdentity()
        }
    }

    companion object {
        const val CHROME = "com.android.chrome"
        const val OPEN = "Open the sign-in page"
        private const val PAGE_TITLE = "Example sign-in"
        val APP: String = InstrumentationRegistry.getArguments().getString("app") ?: "dev.omnesis.android"
        const val STEP_MS = 30_000L
        const val LONG_MS = 90_000L
        private const val EMPTY_PAGE_MS = 20_000L
        private const val SHOTS = "/data/local/tmp/omnesis-sign-in"
    }
}

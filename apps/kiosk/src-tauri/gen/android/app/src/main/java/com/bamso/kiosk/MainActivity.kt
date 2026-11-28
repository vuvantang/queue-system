package com.bamso.kiosk

import android.os.Bundle
import android.view.View
import android.view.WindowManager
import androidx.core.view.ViewCompat
import androidx.activity.addCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat

class MainActivity : TauriActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    hideSystemBars()
    // Kiosk: the Back button must not close the app (a citizen could exit to the
    // home screen). The UI is a single page, so there is nothing to go back to.
    onBackPressedDispatcher.addCallback(this) { }
    // Edge-to-edge + hidden bars disable adjustResize, so the soft keyboard would
    // cover the login and settings fields. Pad the content by the IME height so
    // the WebView shrinks and centered dialogs move above the keyboard.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      v.setPadding(0, 0, 0, insets.getInsets(WindowInsetsCompat.Type.ime()).bottom)
      insets
    }
  }

  // Kiosk: the web UI draws edge-to-edge, so keep the status bar and taskbar
  // hidden (they would cover the header and the footer). A swipe from the edge
  // shows them briefly; re-hide whenever the window regains focus.
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) hideSystemBars()
  }

  private fun hideSystemBars() {
    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
    controller.hide(WindowInsetsCompat.Type.systemBars())
  }
}

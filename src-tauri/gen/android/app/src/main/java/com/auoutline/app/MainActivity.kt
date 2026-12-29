package com.auoutline.app

import android.os.Bundle
import android.view.View
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import java.lang.ref.WeakReference

class MainActivity : TauriActivity() {
  companion object {
    @Volatile
    var current: WeakReference<MainActivity>? = null
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    current = WeakReference(this)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    // Android 15 draws edge-to-edge; inset the webview for system bars,
    // display cutouts and the IME so sheets, safe areas and the mobile editing
    // bar stay visible above the keyboard.
    val root = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
      )
      val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
      view.setPadding(
        maxOf(bars.left, ime.left),
        bars.top,
        maxOf(bars.right, ime.right),
        maxOf(bars.bottom, ime.bottom),
      )
      WindowInsetsCompat.CONSUMED
    }
  }

  override fun onDestroy() {
    if (current?.get() === this) current = null
    super.onDestroy()
  }
}

package com.example.mobile

import android.os.Bundle
import androidx.appcompat.app.AppCompatDelegate
import com.margelo.nitroui.runtime.NitroActivity

class MainActivity : NitroActivity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    // The app is dark-only. Setting it before the first frame means the JS call
    // (Appearance.setColorScheme) finds it already applied and doesn't recreate the Activity.
    AppCompatDelegate.setDefaultNightMode(AppCompatDelegate.MODE_NIGHT_YES)
    super.onCreate(savedInstanceState)
  }
}

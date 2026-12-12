package com.margelo.nitro.app.webview

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.text.InputType
import android.view.MotionEvent
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.JavascriptInterface
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.fragment.app.FragmentActivity
import com.margelo.nitro.core.Callback
import com.margelo.nitro.core.invoke
import com.margelo.nitro.renderer.ActivityAttachment
import com.margelo.nitro.renderer.AndroidHost
import com.margelo.nitro.renderer.NativeView
import com.margelo.nitro.renderer.ViewOperations
import com.margelo.nitro.renderer.ViewState
import org.json.JSONObject

/** A WebView whose keyboard can be switched to plain keys (no suggestions), as terminals need. */
private class AppWebView(context: Context) : WebView(context) {
  var rawKeyboard = false

  init {
    // Pages with inputs (the terminal) need the keyboard: the IME only serves the focused view.
    isFocusable = true
    isFocusableInTouchMode = true
  }

  @SuppressLint("ClickableViewAccessibility")
  override fun onTouchEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_DOWN && !hasFocus()) {
      requestFocus()
    }
    return super.onTouchEvent(event)
  }

  override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
    val connection = super.onCreateInputConnection(outAttrs)
    if (rawKeyboard) {
      // Termux's trick: a visible-password field makes keyboards like Gboard commit each key
      // as typed, without composing, suggesting or autocorrecting words.
      outAttrs.inputType =
        InputType.TYPE_CLASS_TEXT or
          InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD or
          InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS or
          InputType.TYPE_TEXT_FLAG_MULTI_LINE
      outAttrs.imeOptions = outAttrs.imeOptions or EditorInfo.IME_FLAG_NO_FULLSCREEN or EditorInfo.IME_FLAG_NO_EXTRACT_UI
    }
    return connection
  }
}

/**
 * An embedded WebView with no file/content access. Artifacts load inline HTML; a
 * future browser section can load a URL and choose whether links stay in-app.
 */
@SuppressLint("SetJavaScriptEnabled")
class HybridWebView
private constructor(
  private val webView: AppWebView,
  override val nativeState: ViewState,
) : HybridWebViewSpec(), NativeView, ViewOperations by nativeState, ActivityAttachment {
  init {
    nativeState.bind(this)
    AndroidHost.register(this)
  }

  private var needsReload = false

  override var html: String = ""
    set(value) {
      field = value
      needsReload = true
    }

  override var url: String = ""
    set(value) {
      field = value
      needsReload = true
    }

  override var javaScriptEnabled: Boolean = true
    set(value) {
      field = value
      webView.settings.javaScriptEnabled = value
      needsReload = true
    }

  override var linkHandling: WebViewLinkHandling = WebViewLinkHandling.EXTERNAL

  override var onMessage: Callback<(message: String) -> Unit>? = null

  override var messaging: Boolean = false
    set(value) {
      if (field == value) return
      field = value
      // The interface is only seen by pages loaded after it changes.
      if (value) {
        webView.addJavascriptInterface(Bridge(), BRIDGE_NAME)
      } else {
        webView.removeJavascriptInterface(BRIDGE_NAME)
      }
      needsReload = true
    }

  override var rawKeyboard: Boolean = false
    set(value) {
      field = value
      webView.rawKeyboard = value
    }

  override fun postMessage(message: String) {
    val script = "window.argosReceive && window.argosReceive(${JSONObject.quote(message)})"
    webView.post { webView.evaluateJavascript(script, null) }
  }

  /** Called by the page on a WebView background thread; callbacks are thread-safe. */
  private inner class Bridge {
    @JavascriptInterface
    fun postMessage(message: String) {
      onMessage?.invoke(message)
    }
  }

  override fun onActivityAttached(activity: FragmentActivity) {}

  override fun onActivityDetached() {}

  override fun afterUpdate() {
    nativeState.afterUpdate()
    if (needsReload) {
      needsReload = false
      reload()
    }
  }

  private fun reload() {
    if (html.isNotEmpty()) {
      webView.loadDataWithBaseURL(BASE_URL, html, "text/html", "utf-8", null)
    } else if (url.isNotEmpty()) {
      webView.loadUrl(url)
    }
  }

  companion object : HybridWebViewSpec.Companion {
    private const val BASE_URL = "https://artifact.local/"
    private const val BRIDGE_NAME = "ArgosBridge"

    override fun constructor(): HybridWebView {
      val webView = AppWebView(AndroidHost.context)
      webView.settings.apply {
        javaScriptEnabled = true
        domStorageEnabled = true
        allowFileAccess = false
        allowContentAccess = false
        mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        builtInZoomControls = false
        displayZoomControls = false
        mediaPlaybackRequiresUserGesture = true
      }
      webView.setBackgroundColor(Color.TRANSPARENT)
      val hybrid = HybridWebView(webView, ViewState(webView))
      webView.webViewClient =
        object : WebViewClient() {
          override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val uri = request.url
            val scheme = uri.scheme?.lowercase()
            if (scheme != "http" && scheme != "https") {
              return true
            }
            // Never navigate away from the inline document's synthetic origin.
            if (uri.host == "artifact.local") {
              return true
            }
            if (hybrid.linkHandling == WebViewLinkHandling.INTERNAL) {
              return false
            }
            return try {
              AndroidHost.activity.startActivity(Intent(Intent.ACTION_VIEW, uri))
              true
            } catch (_: Exception) {
              true
            }
          }
        }
      return hybrid
    }
  }
}

package io.sanguoduel.offline

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.media.AudioManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.View
import android.view.WindowInsets
import android.view.WindowInsetsController
import android.view.WindowManager
import android.webkit.WebSettings
import android.util.Log
import android.webkit.ConsoleMessage
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.TextView
import android.view.Gravity

/**
 * 最小 WebView 壳：全屏加载打包进 assets 的静态游戏，并处理返回键。
 * 不修改 sgs-offline 的任何源码；不申请网络权限。
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = createWebView()
        val root = FrameLayout(this)
        root.setBackgroundColor(0xFF07090B.toInt())
        root.addView(webView, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        val splash = TextView(this).apply {
            text = "三国杀"
            setTextColor(0xFFE9C26A.toInt())
            textSize = 34f
            gravity = Gravity.CENTER
            setBackgroundColor(0xFF07090B.toInt())
        }
        root.addView(splash, FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
        setContentView(root)
        // DecorView 尚未 attach 时 getInsetsController 会 NPE；延后到首帧后再全屏
        window.decorView.post { goFullscreen() }
        // 刘海/挖孔：WebView 铺满全屏，由页面用 env(safe-area-inset-*) 避让（css/cutout.css）。
        // 不要在这里拦截或消费 insets，否则页面拿到的安全区恒为 0。
        webView.loadUrl(ASSET_URL)
        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean {
                return !url.startsWith("file://")
            }
            // 内存紧张时系统会单独清掉网页进程；不处理的话整个应用会闪退。
            // 重建页面后回到主菜单，可从自动存档继续。
            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                Log.w("SGS_LIFE", "renderer gone, crashed=${detail.didCrash()}")
                rendererGone = true
                callHandler.removeCallbacks(callPoll)
                root.removeView(view)
                view.destroy()
                recreate()
                return true
            }
            override fun onPageFinished(view: WebView, url: String) {
                splash.animate().alpha(0f).setDuration(220).withEndAction {
                    root.removeView(splash)
                }.start()
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            onBackInvokedDispatcher.registerOnBackInvokedCallback(
                android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT
            ) { handleBack() }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    @Suppress("DEPRECATION")
    private fun createWebView(): WebView = WebView(this).apply {
        WebView.setWebContentsDebuggingEnabled(true)
        setBackgroundColor(0xFF000000.toInt())
        settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = true
            allowContentAccess = true
            // file:// 页面内的本地资源读取（Android 11+ 对 targetSdk>=30 会忽略这两项，
            // 但低版本设备仍需要，且对 WebView 自身加载 assets 无影响）
            allowFileAccessFromFileURLs = true
            allowUniversalAccessFromFileURLs = true
            cacheMode = WebSettings.LOAD_DEFAULT
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            javaScriptCanOpenWindowsAutomatically = true
            textZoom = 100
        }
        webChromeClient = object : WebChromeClient() {
            override fun onConsoleMessage(msg: ConsoleMessage): Boolean {
                Log.e("WebViewConsole", "${msg.message()} @ ${msg.sourceId()}:${msg.lineNumber()}")
                return true
            }
        }
        webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, url: String): Boolean {
                // 纯离线游戏：只放行 file:// 内部跳转；外链一律拦下（本应用也没有网络权限）
                return !url.startsWith("file://")
            }
        }
    }


    @Suppress("DEPRECATION")
    private fun goFullscreen() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            window.setDecorFitsSystemWindows(false)
            window.insetsController?.apply {
                hide(WindowInsets.Type.systemBars())
                systemBarsBehavior = WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            }
        } else {
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                    or View.SYSTEM_UI_FLAG_FULLSCREEN
                    or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                    or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                    or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                )
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            window.attributes = window.attributes.apply {
                layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            }
        }
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }

    private var backPending = false

    private fun handleBack() {
        if (!::webView.isInitialized || rendererGone) { finish(); return }
        if (backPending) return
        backPending = true
        webView.evaluateJavascript(
            "(function(){try{return (window.SGS_BACK && SGS_BACK())===true}catch(e){return false}})()"
        ) { value ->
            backPending = false
            // 只有 H5 明确返回 false（主菜单）才退出 App
            if (value != "true") finish()
        }
    }

    @Deprecated("Android 13+ 由 OnBackInvokedCallback 处理")
    override fun onBackPressed() {
        handleBack()
    }

    private var backgroundPaused = false
    private var rendererGone = false

    // 横屏来电只弹一条横幅，应用不失去焦点，所以要自己看通话状态（不需要任何权限）
    private val callHandler = Handler(Looper.getMainLooper())
    private val audioManager by lazy { getSystemService(Context.AUDIO_SERVICE) as AudioManager }
    private var inCall = false
    // 上次看到的通话状态：进游戏前就开着的语音聊天不算来电，不能因此静音
    private var seenBusy = false
    private val callPoll = object : Runnable {
        override fun run() {
            checkCall()
            callHandler.postDelayed(this, 1000)
        }
    }

    private fun checkCall() {
        if (rendererGone || backgroundPaused) return
        val busy = audioManager.mode != AudioManager.MODE_NORMAL
        if (busy == seenBusy) return
        seenBusy = busy
        inCall = busy
        Log.i("SGS_LIFE", "call state busy=$busy")
        // 来电：牌局、读秒、声音一起停；挂断后牌局仍等玩家点“继续游戏”，菜单里则恢复音乐
        webView.evaluateJavascript(
            if (busy) "window.SGS_APP_PAUSE && SGS_APP_PAUSE(true,{call:true});"
            else "window.SGS_APP_FOREGROUND && SGS_APP_FOREGROUND();", null)
    }

    /** 回到前台时恢复菜单声音；还在通话就保持安静，挂断后由 checkCall 恢复。 */
    private fun notifyForeground() {
        val mode = audioManager.mode
        inCall = mode == AudioManager.MODE_RINGTONE || mode == AudioManager.MODE_IN_CALL ||
            (inCall && mode != AudioManager.MODE_NORMAL)
        seenBusy = mode != AudioManager.MODE_NORMAL
        if (!inCall) webView.evaluateJavascript("window.SGS_APP_FOREGROUND && SGS_APP_FOREGROUND();", null)
    }

    override fun onResume() {
        super.onResume()
        if (rendererGone) return
        backgroundPaused = false
        webView.resumeTimers()
        webView.onResume()
        // 不在这里恢复引擎：等玩家点“继续游戏”，避免恢复瞬间快进；
        // 但如果当前没有暂停遮罩（菜单/选将/AI 回合被切后台），必须把音频恢复回来
        notifyForeground()
        callHandler.removeCallbacks(callPoll)
        callHandler.postDelayed(callPoll, 1000)
        goFullscreen()
    }

    override fun onPause() {
        callHandler.removeCallbacks(callPoll)
        pauseForBackground()
        super.onPause()
    }

    override fun onStop() {
        pauseForBackground()
        super.onStop()
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (!hasFocus) {
            pauseForBackground()
        } else if (backgroundPaused && !rendererGone && ::webView.isInitialized) {
            // 只丢失焦点（下拉通知栏、系统弹窗、分屏拖动）时 Activity 不会走 onResume，
            // 这里必须把 WebView 的计时器与渲染恢复回来，否则关掉通知栏后整个界面点击无响应。
            backgroundPaused = false
            webView.resumeTimers()
            webView.onResume()
            notifyForeground()
            android.util.Log.i("SGS_LIFE", "focus regained: webview resumed")
        }
    }

    private fun pauseForBackground() {
        if (!::webView.isInitialized || rendererGone || backgroundPaused) return
        backgroundPaused = true
        android.util.Log.i("SGS_LIFE", "pauseForBackground")
        // 必须在暂停计时器之前把暂停状态送进 JS；回调确认后再冻结 WebView
        webView.evaluateJavascript("window.SGS_APP_PAUSE && SGS_APP_PAUSE(true); window.__SGS_LAST_PAUSE = true;", android.webkit.ValueCallback { value ->
            android.util.Log.i("SGS_LIFE", "pause JS callback=$value")
            webView.postDelayed({
                if (backgroundPaused && !rendererGone) {
                    webView.pauseTimers()
                    webView.onPause()
                    android.util.Log.i("SGS_LIFE", "pauseTimers applied")
                }
            }, 80)
        })
    }

    override fun onDestroy() {
        if (::webView.isInitialized && !rendererGone) {
            (webView.parent as? android.view.ViewGroup)?.removeView(webView)
            webView.destroy()
        }
        super.onDestroy()
    }

    private companion object {
        const val ASSET_URL = "file:///android_asset/index.html"
    }
}

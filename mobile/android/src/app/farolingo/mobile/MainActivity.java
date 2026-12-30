package app.farolingo.mobile;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.Dialog;
import android.content.ClipData;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Message;
import android.os.SystemClock;
import android.speech.tts.TextToSpeech;
import android.util.Base64;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import org.json.JSONObject;

/**
 * Tela principal do aplicativo Android do Farolingo.
 *
 * Funcionalidades nativas integradas:
 *   1) Servidor local embutido em `http://localhost:45732` (domínio autorizado no Firebase)
 *   2) Suporte completo a "Continuar com Google" (janela OAuth segura via `onCreateWindow`
 *      com User-Agent Chrome Mobile padrão e suporte a cookies de autenticação)
 *   3) Seletor nativo de arquivos (`onShowFileChooser`) para `.apkg`, `.pdf`, `.docx`, `.pptx`, fotos e backups
 *   4) Exportação nativa (`.apkg` e `.farolingo.json`) via seletor "Salvar como" do Android
 *   5) Síntese de voz nativa (`TextToSpeech`) e permissão de microfone para treinar pronúncia
 */
public class MainActivity extends Activity {
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_SAVE_DOCUMENT = 1002;
    private static final int REQ_RECORD_AUDIO = 1003;
    private static final String PREFS_NAME = "farolingo_mobile_prefs";
    private static final String PREF_SERVER_PORT = "server_port";

    private WebView webView;
    private Dialog activePopupDialog;
    private WebView activePopupWebView;
    private FrameLayout customFullscreenContainer;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private LocalAssetServer assetServer;
    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermission;
    private byte[] pendingSaveBytes;
    private TextToSpeech ttsEngine;
    private boolean ttsReady = false;
    private long lastBackPressMs = 0L;
    private volatile String pendingOAuthSid = null;
    private volatile long pendingOAuthDeadlineMs = 0L;

    /** Remove marcadores `; wv` e `Version/4.0` para que o OAuth do Google aceite o login normalmente. */
    private static String buildCleanChromeMobileUserAgent(String rawUa) {
        if (rawUa == null || rawUa.isEmpty()) {
            return "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36";
        }
        return rawUa
            .replace("; wv)", ")")
            .replace("; wv;", ";")
            .replace("Version/4.0 ", "")
            .trim();
    }

    private int getLocalServerPort() {
        if (assetServer != null) return assetServer.getBoundPort();
        return getSharedPreferences(PREFS_NAME, MODE_PRIVATE).getInt(PREF_SERVER_PORT, 45732);
    }

    /** Somente a origem HTTP local usada pelo servidor embutido pode manter a ponte native. */
    private boolean isLocalAppUri(Uri uri) {
        if (uri == null || !"http".equalsIgnoreCase(uri.getScheme()) || uri.getUserInfo() != null) {
            return false;
        }
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        return uri.getPort() == getLocalServerPort() &&
            ("localhost".equals(host) || "127.0.0.1".equals(host) || "::1".equals(host) || "[::1]".equals(host));
    }

    private boolean isLocalAppOrigin(Uri uri) {
        if (!isLocalAppUri(uri)) return false;
        String path = uri.getPath();
        return uri.getQuery() == null && uri.getFragment() == null &&
            (path == null || path.isEmpty() || "/".equals(path));
    }

    private void handleWebPermissionRequest(final PermissionRequest request) {
        if (request == null) return;
        Uri origin = request.getOrigin();
        String[] resources = request.getResources();
        if (!isLocalAppOrigin(origin) || resources == null || resources.length != 1 ||
            !PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resources[0]) ||
            pendingWebPermission != null) {
            request.deny();
            return;
        }

        // A permissão do sistema, por si só, não autoriza captura: exige confirmação
        // explícita do usuário nesta atividade e nova verificação da origem ao conceder.
        new android.app.AlertDialog.Builder(this)
            .setTitle("Permitir microfone?")
            .setMessage("O Farolingo local solicitará acesso ao microfone. Somente o aplicativo local poderá usá-lo.")
            .setPositiveButton("Permitir", (dialog, which) -> {
                if (!isLocalAppOrigin(request.getOrigin())) {
                    request.deny();
                    return;
                }
                pendingWebPermission = request;
                if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
                    if (isLocalAppOrigin(request.getOrigin())) {
                        request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                        pendingWebPermission = null;
                    } else {
                        request.deny();
                        pendingWebPermission = null;
                    }
                } else {
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_RECORD_AUDIO);
                }
            })
            .setNegativeButton("Negar", (dialog, which) -> {
                pendingWebPermission = null;
                request.deny();
            })
            .setOnCancelListener(dialog -> {
                if (pendingWebPermission != request) request.deny();
            })
            .show();
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void configureWebViewDefaults(WebView target) {
        WebSettings settings = target.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setTextZoom(100);
        settings.setUserAgentString(buildCleanChromeMobileUserAgent(settings.getUserAgentString()));

        CookieManager cm = CookieManager.getInstance();
        cm.setAcceptCookie(true);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            cm.setAcceptThirdPartyCookies(target, true);
        }
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        if (window != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.LOLLIPOP) {
            window.setStatusBarColor(Color.parseColor("#0f172a"));
            window.setNavigationBarColor(Color.parseColor("#0f172a"));
        }

        initTextToSpeech();

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#0f172a"));
        setContentView(webView);

        configureWebViewDefaults(webView);
        webView.addJavascriptInterface(new AndroidBridge(), "FarolingoAndroidBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return true;
                if (isLocalAppUri(uri)) return false;
                // Blob local é usado pelos downloads; data:/file: não devem herdar a ponte.
                if ("blob".equalsIgnoreCase(uri.getScheme())) {
                    Uri blobOrigin = Uri.parse(uri.getSchemeSpecificPart());
                    if (isLocalAppUri(blobOrigin)) return false;
                }
                if ("about".equalsIgnoreCase(uri.getScheme()) && "blank".equals(uri.getSchemeSpecificPart())) {
                    return false;
                }
                // Conteúdo externo abre no navegador do sistema, nunca na WebView com ponte.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {}
                return true;
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                super.onPageFinished(view, url);
                view.evaluateJavascript(
                    "window.__FarolingoNative={platform:'android',version:'2.1.0'};",
                    null
                );
                handleIncomingOAuthIntent(getIntent());
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onCreateWindow(
                WebView view,
                boolean isDialog,
                boolean isUserGesture,
                Message resultMsg
            ) {
                if (!isUserGesture) return false;
                return openOAuthPopupWindow(resultMsg);
            }

            @Override
            public void onCloseWindow(WebView windowView) {
                closeOAuthPopupWindow();
            }

            @Override
            public boolean onShowFileChooser(
                WebView view,
                ValueCallback<Uri[]> filePathCb,
                FileChooserParams params
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = filePathCb;

                Intent intent = new Intent(Intent.ACTION_GET_CONTENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                if (params != null && params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) {
                    intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
                }

                try {
                    startActivityForResult(Intent.createChooser(intent, "Selecionar arquivo"), REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception err) {
                    filePathCallback = null;
                    return false;
                }
            }

            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> handleWebPermissionRequest(request));
            }

            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                if (customFullscreenContainer != null) {
                    callback.onCustomViewHidden();
                    return;
                }
                customViewCallback = callback;
                FrameLayout container = new FrameLayout(MainActivity.this);
                container.setBackgroundColor(Color.BLACK);
                container.addView(
                    view,
                    new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                );

                TextView backBtn = new TextView(MainActivity.this);
                backBtn.setText("← Voltar");
                backBtn.setTextColor(Color.WHITE);
                backBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
                backBtn.setTypeface(Typeface.DEFAULT_BOLD);
                backBtn.setBackgroundColor(Color.argb(210, 15, 23, 42));
                backBtn.setPadding(dp(14), dp(8), dp(14), dp(8));
                FrameLayout.LayoutParams btnLp = new FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    ViewGroup.LayoutParams.WRAP_CONTENT,
                    Gravity.TOP | Gravity.START
                );
                btnLp.setMargins(dp(12), dp(14), 0, 0);
                backBtn.setOnClickListener(v -> exitCustomWebFullscreen());
                container.addView(backBtn, btnLp);

                ViewGroup decor = (ViewGroup) getWindow().getDecorView();
                decor.addView(
                    container,
                    new FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT
                    )
                );
                customFullscreenContainer = container;
                applyImmersiveSystemUi(true);
            }

            @Override
            public void onHideCustomView() {
                exitCustomWebFullscreen();
            }
        });

        startServerAndLoadApp();
    }

    private void exitCustomWebFullscreen() {
        if (customFullscreenContainer != null) {
            ViewGroup decor = (ViewGroup) getWindow().getDecorView();
            decor.removeView(customFullscreenContainer);
            customFullscreenContainer = null;
        }
        if (customViewCallback != null) {
            try {
                customViewCallback.onCustomViewHidden();
            } catch (Exception ignored) {}
            customViewCallback = null;
        }
        applyImmersiveSystemUi(false);
    }

    @SuppressWarnings("deprecation")
    private void applyImmersiveSystemUi(boolean fullscreen) {
        Window window = getWindow();
        if (window == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller != null) {
                if (fullscreen) {
                    controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                    controller.setSystemBarsBehavior(
                        WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                    );
                } else {
                    controller.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                }
            }
        } else {
            View decorView = window.getDecorView();
            if (fullscreen) {
                decorView.setSystemUiVisibility(
                    View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                        | View.SYSTEM_UI_FLAG_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                        | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                        | View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                );
            } else {
                decorView.setSystemUiVisibility(View.SYSTEM_UI_FLAG_VISIBLE);
            }
        }
    }

    /** Abre a janela modal para Login com Google (`signInWithPopup`) preservando `window.opener`. */
    private boolean openOAuthPopupWindow(Message resultMsg) {
        if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
            return false;
        }
        closeOAuthPopupWindow();

        final Dialog dialog = new Dialog(this, android.R.style.Theme_DeviceDefault_NoActionBar);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Color.WHITE);

        // Barra superior limpa com botão Fechar
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setBackgroundColor(Color.parseColor("#0f172a"));
        int padH = dp(16);
        int padV = dp(12);
        header.setPadding(padH, padV, padH, padV);

        TextView title = new TextView(this);
        title.setText("Continuar com Google");
        title.setTextColor(Color.WHITE);
        title.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(
            0,
            ViewGroup.LayoutParams.WRAP_CONTENT,
            1f
        );
        header.addView(title, titleLp);

        TextView closeBtn = new TextView(this);
        closeBtn.setText("Fechar");
        closeBtn.setTextColor(Color.parseColor("#cbd5e1"));
        closeBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        closeBtn.setPadding(dp(10), dp(4), dp(4), dp(4));
        closeBtn.setOnClickListener(v -> closeOAuthPopupWindow());
        header.addView(closeBtn);

        WebView popup = new WebView(this);
        configureWebViewDefaults(popup);
        popup.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return false;
            }
        });
        popup.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                request.deny();
            }

            @Override
            public void onCloseWindow(WebView window) {
                closeOAuthPopupWindow();
            }
        });

        root.addView(
            header,
            new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            )
        );
        root.addView(
            popup,
            new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f
            )
        );

        dialog.setContentView(root);
        if (dialog.getWindow() != null) {
            dialog.getWindow().setLayout(
                WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.MATCH_PARENT
            );
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        dialog.setOnDismissListener(d -> {
            if (activePopupWebView != null) {
                try {
                    activePopupWebView.destroy();
                } catch (Exception ignored) {}
                activePopupWebView = null;
            }
            activePopupDialog = null;
        });

        activePopupDialog = dialog;
        activePopupWebView = popup;
        dialog.show();

        WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
        transport.setWebView(popup);
        resultMsg.sendToTarget();
        return true;
    }

    private void closeOAuthPopupWindow() {
        runOnUiThread(() -> {
            if (activePopupDialog != null) {
                try {
                    activePopupDialog.dismiss();
                } catch (Exception ignored) {}
                activePopupDialog = null;
            }
            if (activePopupWebView != null) {
                try {
                    activePopupWebView.destroy();
                } catch (Exception ignored) {}
                activePopupWebView = null;
            }
        });
    }

    private int dp(int value) {
        return Math.round(
            TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP,
                value,
                getResources().getDisplayMetrics()
            )
        );
    }

    private void initTextToSpeech() {
        try {
            ttsEngine = new TextToSpeech(getApplicationContext(), status -> {
                ttsReady = (status == TextToSpeech.SUCCESS);
            });
        } catch (Exception ignored) {
            ttsReady = false;
        }
    }

    private void startServerAndLoadApp() {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE);
        boolean hadSavedPort = prefs.contains(PREF_SERVER_PORT);
        int preferredPort = prefs.getInt(PREF_SERVER_PORT, 45732);

        java.io.File machineDataDir = new java.io.File(getFilesDir(), "machine_data");
        assetServer = new LocalAssetServer(getAssets(), machineDataDir);
        try {
            int activePort = assetServer.start(preferredPort);
            // Persiste a porta inicial apenas na primeira inicialização; nunca sobrescreve em colisão transitória,
            // preservando a origem principal `http://localhost:45732` do IndexedDB no WebView!
            if (!hadSavedPort && activePort > 0) {
                prefs.edit().putInt(PREF_SERVER_PORT, activePort).apply();
            }
            handleIncomingOAuthIntent(getIntent());
            // Usa `localhost` (domínio autorizado oficialmente no Firebase para Login com Google)
            webView.loadUrl("http://localhost:" + activePort + "/index.html");
        } catch (IOException err) {
            Toast.makeText(this, "Erro ao iniciar servidor interno: " + err.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleIncomingOAuthIntent(intent);
    }

    private void handleIncomingOAuthIntent(Intent intent) {
        if (intent == null) return;
        Uri uri = intent.getData();
        if (uri == null || !"farolingo".equalsIgnoreCase(uri.getScheme())) return;
        String sid = uri.getQueryParameter("sid");
        intent.setData(null);

        // Exige correspondência exata com o `sid` criptográfico gerado nesta sessão (TTL 5 min, uso único)
        String expectedSid = this.pendingOAuthSid;
        long nowMs = System.currentTimeMillis();
        if (
            !LocalAssetServer.isValidOAuthSid(expectedSid) ||
            nowMs > this.pendingOAuthDeadlineMs ||
            sid == null ||
            !expectedSid.equals(sid)
        ) {
            return;
        }
        this.pendingOAuthSid = null;
        this.pendingOAuthDeadlineMs = 0L;

        try {
            String jsonPayload = null;
            if (assetServer != null) {
                jsonPayload = assetServer.consumeOAuthResult(sid);
            }
            if (jsonPayload == null || jsonPayload.isEmpty()) return;

            final String verifiedPayload = jsonPayload;
            if (webView != null) {
                final String jsCall =
                    "window.__onFarolingoAndroidOAuth && window.__onFarolingoAndroidOAuth(" +
                    JSONObject.quote(verifiedPayload) +
                    ");";
                runOnUiThread(() -> webView.evaluateJavascript(jsCall, null));
            }
        } catch (Exception ignored) {}
    }

    private void launchSystemBrowserForGoogleAuth(String sid) {
        int port = assetServer != null ? assetServer.getBoundPort() : 45732;
        String cleanSid = LocalAssetServer.isValidOAuthSid(sid) ? sid : null;
        if (cleanSid == null) return;
        this.pendingOAuthSid = cleanSid;
        this.pendingOAuthDeadlineMs = System.currentTimeMillis() + (5L * 60_000L);
        Uri bridgeUri = Uri.parse(
            "http://localhost:" + port + "/google-auth-bridge.html?sid=" + Uri.encode(cleanSid)
        );
        try {
            Intent chromeIntent = new Intent(Intent.ACTION_VIEW, bridgeUri);
            chromeIntent.setPackage("com.android.chrome");
            chromeIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            if (chromeIntent.resolveActivity(getPackageManager()) != null) {
                startActivity(chromeIntent);
                return;
            }
        } catch (Exception ignored) {}

        try {
            Intent fallbackIntent = new Intent(Intent.ACTION_VIEW, bridgeUri);
            fallbackIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(fallbackIntent);
        } catch (Exception err) {
            Toast.makeText(
                this,
                "Instale ou ative um navegador no Android para entrar com Google.",
                Toast.LENGTH_LONG
            ).show();
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);

        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                if (data.getClipData() != null) {
                    ClipData clip = data.getClipData();
                    results = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) {
                        results[i] = clip.getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
            return;
        }

        if (requestCode == REQ_SAVE_DOCUMENT) {
            byte[] bytesToWrite = pendingSaveBytes;
            pendingSaveBytes = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null && bytesToWrite != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    if (out != null) {
                        out.write(bytesToWrite);
                        out.flush();
                        Toast.makeText(this, "Arquivo salvo com sucesso!", Toast.LENGTH_SHORT).show();
                    }
                } catch (Exception err) {
                    Toast.makeText(this, "Não foi possível salvar o arquivo.", Toast.LENGTH_SHORT).show();
                }
            }
        }
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_RECORD_AUDIO && pendingWebPermission != null) {
            PermissionRequest pending = pendingWebPermission;
            pendingWebPermission = null;
            if (
                grantResults.length > 0 &&
                grantResults[0] == PackageManager.PERMISSION_GRANTED &&
                isLocalAppOrigin(pending.getOrigin())
            ) {
                pending.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pending.deny();
            }
        }
    }

    @Override
    public void onBackPressed() {
        if (customFullscreenContainer != null) {
            exitCustomWebFullscreen();
            return;
        }
        if (activePopupDialog != null && activePopupDialog.isShowing()) {
            closeOAuthPopupWindow();
            return;
        }
        if (webView != null) {
            webView.evaluateJavascript(
                "(function(){try{var ev=new CustomEvent('farolingo:hardware-back',{cancelable:true});return !window.dispatchEvent(ev);}catch(e){return false;}})()",
                result -> {
                    if ("true".equals(result)) {
                        return;
                    }
                    if (webView != null && webView.canGoBack()) {
                        webView.goBack();
                        return;
                    }
                    long now = SystemClock.elapsedRealtime();
                    if (now - lastBackPressMs < 2000L) {
                        finish();
                    } else {
                        lastBackPressMs = now;
                        Toast.makeText(MainActivity.this, "Toque novamente para sair do Farolingo", Toast.LENGTH_SHORT).show();
                    }
                }
            );
            return;
        }
        super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        closeOAuthPopupWindow();
        if (pendingWebPermission != null) {
            try {
                pendingWebPermission.deny();
            } catch (Exception ignored) {}
            pendingWebPermission = null;
        }
        if (ttsEngine != null) {
            try {
                ttsEngine.stop();
                ttsEngine.shutdown();
            } catch (Exception ignored) {}
            ttsEngine = null;
        }
        if (assetServer != null) {
            assetServer.stop();
            assetServer = null;
        }
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    /** Ponte JS <-> Android exposta em `window.FarolingoAndroidBridge`. */
    public final class AndroidBridge {
        @JavascriptInterface
        public void speak(final String text, final String langTag) {
            if (!ttsReady || ttsEngine == null || text == null || text.trim().isEmpty()) return;
            runOnUiThread(() -> {
                try {
                    Locale locale = Locale.forLanguageTag(langTag != null ? langTag : "pt-BR");
                    ttsEngine.setLanguage(locale);
                    ttsEngine.setSpeechRate(locale.getLanguage().startsWith("pt") ? 0.98f : 0.93f);
                    ttsEngine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "farolingo-utterance");
                } catch (Exception ignored) {}
            });
        }

        @JavascriptInterface
        public void setImmersiveFullscreen(final boolean enable) {
            runOnUiThread(() -> applyImmersiveSystemUi(enable));
        }

        @JavascriptInterface
        public void openExternalGoogleAuth(final String sid) {
            runOnUiThread(() -> launchSystemBrowserForGoogleAuth(sid));
        }

        @JavascriptInterface
        public void saveBase64File(final String fileName, final String mimeType, final String base64Data) {
            if (base64Data == null) return;
            runOnUiThread(() -> {
                try {
                    pendingSaveBytes = Base64.decode(base64Data, Base64.DEFAULT);
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "application/octet-stream");
                    intent.putExtra(Intent.EXTRA_TITLE, fileName != null && !fileName.isEmpty() ? fileName : "farolingo-export");
                    startActivityForResult(intent, REQ_SAVE_DOCUMENT);
                } catch (Exception err) {
                    Toast.makeText(MainActivity.this, "Erro ao exportar arquivo.", Toast.LENGTH_SHORT).show();
                }
            });
        }
    }
}

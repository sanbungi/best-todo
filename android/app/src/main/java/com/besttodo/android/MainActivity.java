package com.besttodo.android;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.graphics.Color;
import android.graphics.Insets;
import android.os.Build;
import android.os.Bundle;
import android.speech.RecognizerIntent;
import android.view.KeyEvent;
import android.view.WindowInsets;
import android.webkit.JavascriptInterface;
import android.webkit.JsResult;
import android.webkit.MimeTypeMap;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.function.Consumer;

public class MainActivity extends Activity {
    // public/style.css の :root background と揃える
    private static final int APP_BACKGROUND = Color.parseColor("#1c1c1c");

    private static final long UPDATE_INTERVAL_MS = 24L * 60 * 60 * 1000;
    private static final String PREFS = "updates";

    private static final int FILE_CHOOSER_REQUEST = 1;
    private static final int VOICE_REQUEST = 2;

    private WebView webView;
    private ValueCallback<Uri[]> fileChooserCallback;
    // ブラウザでのパスキー操作中にアプリが終了していた場合、起動後に画面が取りに来るまで持っておく
    private volatile String pendingPasskeyResult;
    private final ExecutorService updateExecutor = Executors.newSingleThreadExecutor();

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        if (isDebuggable()) {
            // 開発時のみ http のバックエンドへの接続を許可する
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
            webView.addJavascriptInterface(new DevBridge(), "AndroidDev");
        } else {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }

        webView.addJavascriptInterface(new AppBridge(), "AndroidApp");
        webView.setWebViewClient(new LocalAssetWebViewClient());
        // WebChromeClient が無いと confirm() が常に false を返し、リスト削除などが進まない
        webView.setWebChromeClient(new DialogWebChromeClient());
        webView.setBackgroundColor(APP_BACKGROUND);

        // targetSdk 35 以降は edge-to-edge が強制されるため、システムバーとキーボードの分だけ内側に寄せる
        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(APP_BACKGROUND);
        root.addView(webView);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            root.setOnApplyWindowInsetsListener((view, windowInsets) -> {
                Insets insets = windowInsets.getInsets(
                        WindowInsets.Type.systemBars()
                                | WindowInsets.Type.displayCutout()
                                | WindowInsets.Type.ime());
                view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(root);
        pendingPasskeyResult = PasskeyReturn.toJson(getIntent().getDataString());
        webView.loadUrl(AssetPaths.APP_ORIGIN + "/index.html");
    }

    /** パスキーのページから com.besttodo.android://passkey で戻ってきたとき（singleTask）。 */
    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        String json = PasskeyReturn.toJson(intent.getDataString());
        if (json == null || webView == null) return;
        webView.evaluateJavascript("window.bestTodoPasskeyResult?.(" + json + ")", null);
    }

    @Override
    protected void onResume() {
        super.onResume();
        // 自動確認は1日1回まで。同じバージョンの通知も1回だけにする
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        if (System.currentTimeMillis() - prefs.getLong("lastCheck", 0) < UPDATE_INTERVAL_MS) return;
        prefs.edit().putLong("lastCheck", System.currentTimeMillis()).apply();
        checkForUpdates(false, null);
    }

    @Override
    protected void onDestroy() {
        updateExecutor.shutdownNow();
        super.onDestroy();
    }

    /** 結果は latest / available / error のいずれか。callback には JSON を渡す。 */
    private void checkForUpdates(boolean manual, Consumer<String> callback) {
        String current = currentVersion();
        updateExecutor.execute(() -> {
            String latest = fetchLatestVersion();
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) return;
                String status;
                if (latest == null) status = "error";
                else if (!isNewer(latest, current)) status = "latest";
                else {
                    status = "available";
                    SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
                    if (manual || !latest.equals(prefs.getString("notifiedVersion", null))) {
                        prefs.edit().putString("notifiedVersion", latest).apply();
                        showUpdateDialog(latest);
                    }
                }
                if (callback != null) {
                    String version = "available".equals(status) ? latest : current;
                    callback.accept("{\"status\":\"" + status + "\",\"version\":\""
                            + (version == null ? "" : version) + "\"}");
                }
            });
        });
    }

    private static boolean isNewer(String latest, String current) {
        try {
            return current != null && UpdateCheck.isNewer(latest, current);
        } catch (RuntimeException e) {
            return false;
        }
    }

    private String fetchLatestVersion() {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(UpdateCheck.RELEASES_URL + "/latest").openConnection();
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(10000);
            connection.setReadTimeout(10000);
            connection.setRequestMethod("HEAD");
            int code = connection.getResponseCode();
            if (code < 300 || code >= 400) return null;
            return UpdateCheck.versionFromLocation(connection.getHeaderField("Location"));
        } catch (IOException e) {
            return null;
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void showUpdateDialog(String version) {
        new AlertDialog.Builder(this)
                .setTitle(getString(R.string.update_available, version))
                .setMessage(R.string.update_available_detail)
                .setPositiveButton(R.string.open_download_page, (dialog, which) -> {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW,
                                Uri.parse(UpdateCheck.RELEASES_URL + "/tag/v" + version)));
                    } catch (ActivityNotFoundException ignored) {
                        // ブラウザが無い端末では何もしない
                    }
                })
                .setNegativeButton(R.string.later, null)
                .show();
    }

    private String currentVersion() {
        try {
            return getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
        } catch (PackageManager.NameNotFoundException e) {
            return null;
        }
    }

    /** 音声認識の結果を画面に渡す。JSON は VoiceResult が安全な形にしている。 */
    private void sendVoiceResult(String json) {
        if (webView != null)
            webView.evaluateJavascript("window.bestTodoVoiceResult?.(" + json + ")", null);
    }

    /** 設定画面の「アップデートを確認」用。公開するのはバージョンと確認処理だけ。 */
    private class AppBridge {
        @JavascriptInterface
        public String info() {
            String version = currentVersion();
            return "{\"version\":\"" + (version == null ? "" : version) + "\",\"updates\":true}";
        }

        /** パスキーは接続先のドメインに属するため、パスキー管理機能のあるブラウザで接続先のページを開く。 */
        @JavascriptInterface
        public void openPasskey(String url) {
            Uri uri = Uri.parse(url);
            if (!"https".equals(uri.getScheme()) && !("http".equals(uri.getScheme()) && isDebuggable()))
                return;
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException ignored) {
                    // ブラウザが無い端末では何もしない
                }
            });
        }

        @JavascriptInterface
        public String takePasskeyResult() {
            String json = pendingPasskeyResult;
            pendingPasskeyResult = null;
            return json;
        }

        @JavascriptInterface
        public void checkForUpdates() {
            runOnUiThread(() -> MainActivity.this.checkForUpdates(true, json -> {
                if (webView != null)
                    webView.evaluateJavascript("window.bestTodoAndroidUpdateResult?.(" + json + ")", null);
            }));
        }

        /** OS に音声認識ダイアログ（ACTION_RECOGNIZE_SPEECH）を受けられる機能があるか。 */
        @JavascriptInterface
        public boolean voiceAvailable() {
            return !getPackageManager()
                    .queryIntentActivities(new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH), 0)
                    .isEmpty();
        }

        /** OS の音声認識ダイアログを始め、結果は sendVoiceResult で画面に渡す。 */
        @JavascriptInterface
        public void startVoice(String lang) {
            runOnUiThread(() -> {
                Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
                intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
                if (lang != null && !lang.isEmpty()) intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang);
                intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
                try {
                    startActivityForResult(intent, VOICE_REQUEST);
                } catch (ActivityNotFoundException e) {
                    sendVoiceResult(VoiceResult.error("unsupported"));
                }
            });
        }
    }

    private boolean isDebuggable() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private static class DevBridge {
        @JavascriptInterface
        public boolean allowInsecureBackend() {
            return true;
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null && webView.canGoBack()) {
            webView.goBack();
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (fileChooserCallback == null) return;
            fileChooserCallback.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            fileChooserCallback = null;
            return;
        }
        if (requestCode == VOICE_REQUEST) {
            String json;
            if (resultCode == RESULT_OK && data != null)
                json = VoiceResult.text(data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS));
            else json = VoiceResult.error("aborted"); // ユーザーがキャンセルした
            sendVoiceResult(json);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    /** alert() / confirm() をネイティブのダイアログで表示し、<input type="file"> の選択画面を開く。 */
    private class DialogWebChromeClient extends WebChromeClient {
        @Override
        public boolean onJsAlert(WebView view, String url, String message, JsResult result) {
            if (isFinishing() || isDestroyed()) return false;
            new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, (dialog, which) -> result.confirm())
                    .setOnCancelListener(dialog -> result.confirm())
                    .show();
            return true;
        }

        @Override
        public boolean onJsConfirm(WebView view, String url, String message, JsResult result) {
            if (isFinishing() || isDestroyed()) return false;
            new AlertDialog.Builder(MainActivity.this)
                    .setMessage(message)
                    .setPositiveButton(android.R.string.ok, (dialog, which) -> result.confirm())
                    .setNegativeButton(android.R.string.cancel, (dialog, which) -> result.cancel())
                    .setOnCancelListener(dialog -> result.cancel())
                    .show();
            return true;
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback,
                                         FileChooserParams params) {
            // 前回の選択が終わっていなければ取り消して、WebView 側を待たせたままにしない
            if (fileChooserCallback != null) fileChooserCallback.onReceiveValue(null);
            fileChooserCallback = callback;
            Intent intent = params.createIntent();
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE)
                intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(intent, FILE_CHOOSER_REQUEST);
            } catch (ActivityNotFoundException e) {
                fileChooserCallback = null;
                callback.onReceiveValue(null);
            }
            return true;
        }
    }

    private class LocalAssetWebViewClient extends WebViewClient {
        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (AssetPaths.isAppOrigin(uri.getScheme(), uri.getHost())) return false;
            // ドキュメント内のリンクはユーザーが押したときだけ外部ブラウザで開く
            String scheme = uri.getScheme();
            if (request.hasGesture() && ("https".equals(scheme) || "http".equals(scheme) || "mailto".equals(scheme))) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (ActivityNotFoundException ignored) {
                    // ブラウザが無い端末では何もしない
                }
            }
            return true;
        }

        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!AssetPaths.isAppOrigin(uri.getScheme(), uri.getHost())) return null;

            String assetPath = AssetPaths.resolve(uri.getPath());
            if (assetPath == null) return notFound();
            try {
                InputStream stream = getAssets().open(assetPath);
                return new WebResourceResponse(mimeType(assetPath), "UTF-8", stream);
            } catch (IOException e) {
                return notFound();
            }
        }

        private WebResourceResponse notFound() {
            return new WebResourceResponse("text/plain", "UTF-8", null);
        }

        private String mimeType(String path) {
            String known = AssetPaths.knownMimeType(path);
            if (known != null) return known;
            String extension = MimeTypeMap.getFileExtensionFromUrl(path).toLowerCase(Locale.ROOT);
            String type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
            return type != null ? type : "application/octet-stream";
        }
    }
}

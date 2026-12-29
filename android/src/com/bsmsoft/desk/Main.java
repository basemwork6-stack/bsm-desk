package com.bsmsoft.desk;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.MimeTypeMap;
import android.webkit.PermissionRequest;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;
import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONObject;

/** The only screen: a stack of web views showing the program's pages, the newest on top. */
public class Main extends Activity {
    private static final int FILES = 1, MEDIA = 2, FIRST = 3, SCREEN = 4;
    private final Map<Integer, WebView> pages = new LinkedHashMap<>();
    private FrameLayout root;
    private ValueCallback<Uri[]> choosing;
    private PermissionRequest wanted;
    private boolean full, begun, resumed, asking;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        setContentView(root);
        List<String> ask = new ArrayList<>();
        if (Build.VERSION.SDK_INT <= 29) ask.add(Manifest.permission.WRITE_EXTERNAL_STORAGE);
        if (Build.VERSION.SDK_INT >= 33) ask.add(Manifest.permission.POST_NOTIFICATIONS);
        ask.removeIf(this::has);
        boolean asked = getPreferences(MODE_PRIVATE).getBoolean("asked", false);
        if (ask.isEmpty() || asked) begin();
        else {
            getPreferences(MODE_PRIVATE).edit().putBoolean("asked", true).apply();
            requestPermissions(ask.toArray(new String[0]), FIRST);
        }
    }

    private boolean has(String permission) { return checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED; }

    private void begin() {
        begun = true;
        Program.attach(this);
        if (resumed) Program.front(this, true);
    }

    // ---------- what the program asks for ----------

    /** What the program wants from the screen; the rest is done in Program. */
    void handle(JSONObject m) {
        int id = m.optInt("id");
        String text = m.optString("text");
        switch (m.optString("op")) {
            case "open": open(id, m.optString("url")); break;
            case "close": close(id); break;
            case "eval": { WebView w = pages.get(id); if (w != null) w.evaluateJavascript(text, null); break; }
            case "keyboard": {
                WebView w = top();
                if (w == null) break;
                w.requestFocus();
                // A moment later, when the page has moved its focus into the field
                w.postDelayed(() -> ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).showSoftInput(w, 0), 80);
                break;
            }
            case "full": full = m.optBoolean("on"); applyFull(); break;
            case "folder": show(new Intent(DownloadManager.ACTION_VIEW_DOWNLOADS), "الملفات في مجلد التنزيلات، داخل BSM Desk"); break;
            case "mail": show(new Intent(Intent.ACTION_SENDTO, Uri.parse("mailto:" + text)), "لا يوجد تطبيق بريد على هذا الجوال"); break;
            case "fatal": fail(text); break;
            default: break;
        }
    }

    private void show(Intent i, String otherwise) {
        try { startActivity(i); } catch (RuntimeException e) { Toast.makeText(this, otherwise, Toast.LENGTH_LONG).show(); }
    }

    private void fail(String why) {
        new AlertDialog.Builder(this).setTitle("تعذّر تشغيل BSM Desk").setMessage(why).setPositiveButton("إغلاق", (d, w) -> finish()).setCancelable(false).show();
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void open(int id, String url) {
        WebView w = new WebView(this);
        w.setBackgroundColor(getColor(R.color.ground));
        w.setOverScrollMode(View.OVER_SCROLL_NEVER);
        WebSettings s = w.getSettings();
        s.setJavaScriptEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setUseWideViewPort(true);
        s.setSupportZoom(false);
        s.setTextZoom(100);
        s.setUserAgentString(s.getUserAgentString() + " BSMDeskPhone");
        w.setWebViewClient(new Pages(id));
        w.setWebChromeClient(new Asks());
        pages.put(id, w);
        root.addView(w, new FrameLayout.LayoutParams(-1, -1));
        w.loadUrl(url);
        w.requestFocus();
    }

    private void close(int id) {
        WebView w = pages.remove(id);
        if (w == null) return;
        root.removeView(w);
        w.destroy();
        Program.post("op", "closed", "id", id);
        WebView top = top();
        if (top != null) top.requestFocus();
    }

    private WebView top() {
        WebView last = null;
        for (WebView w : pages.values()) last = w;
        return last;
    }

    private static boolean ours(Uri u) { return "http".equals(u.getScheme()) && "127.0.0.1".equals(u.getHost()); }

    private final class Pages extends WebViewClient {
        private final int id;
        Pages(int id) { this.id = id; }
        @Override public boolean shouldOverrideUrlLoading(WebView w, WebResourceRequest r) { return !ours(r.getUrl()); }
        @Override public WebResourceResponse shouldInterceptRequest(WebView w, WebResourceRequest r) {
            Uri u = r.getUrl();
            if (ours(u) || "blob".equals(u.getScheme()) || "data".equals(u.getScheme())) return null;
            return new WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", null, new ByteArrayInputStream(new byte[0]));
        }
        @Override public boolean onRenderProcessGone(WebView w, RenderProcessGoneDetail d) {
            Log.e("BSMDesk", "a page stopped, window " + id);
            recreateApp();
            return true;
        }
    }

    private void recreateApp() {
        startActivity(Intent.makeRestartActivityTask(getComponentName()));
        Runtime.getRuntime().exit(0);
    }

    private final class Asks extends WebChromeClient {
        @Override public Bitmap getDefaultVideoPoster() { return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888); }

        @Override public void onPermissionRequest(PermissionRequest r) {
            if (!ours(r.getOrigin())) { r.deny(); return; }
            List<String> ask = new ArrayList<>();
            for (String x : r.getResources()) {
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(x)) ask.add(Manifest.permission.CAMERA);
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(x)) ask.add(Manifest.permission.RECORD_AUDIO);
            }
            ask.removeIf(Main.this::has);
            if (ask.isEmpty()) { grant(r); return; }
            if (wanted != null) { r.deny(); return; }
            wanted = r;
            requestPermissions(ask.toArray(new String[0]), MEDIA);
        }

        @Override public void onPermissionRequestCanceled(PermissionRequest r) { if (wanted == r) wanted = null; }

        @Override public boolean onShowFileChooser(WebView w, ValueCallback<Uri[]> done, FileChooserParams p) {
            if (choosing != null) choosing.onReceiveValue(null);
            choosing = done;
            Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
            i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
            List<String> types = new ArrayList<>();
            for (String a : p.getAcceptTypes()) {
                for (String t : a.split(",")) {
                    t = t.trim();
                    String mime = t.startsWith(".") ? MimeTypeMap.getSingleton().getMimeTypeFromExtension(t.substring(1)) : t;
                    if (mime != null && !mime.isEmpty()) types.add(mime);
                }
            }
            if (!types.isEmpty()) i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
            try { startActivityForResult(i, FILES); } catch (RuntimeException e) {
                choosing = null;
                Toast.makeText(Main.this, "لا يوجد تطبيق لاختيار الملفات", Toast.LENGTH_LONG).show();
                return false;
            }
            return true;
        }
    }

    private void grant(PermissionRequest r) {
        List<String> ok = new ArrayList<>();
        for (String x : r.getResources()) {
            if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(x) && has(Manifest.permission.CAMERA)) ok.add(x);
            if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(x) && has(Manifest.permission.RECORD_AUDIO)) ok.add(x);
        }
        if (ok.isEmpty()) r.deny(); else r.grant(ok.toArray(new String[0]));
    }

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        if (code == FIRST) begin();
        if (code == MEDIA && wanted != null) { PermissionRequest r = wanted; wanted = null; grant(r); }
    }

    /** Android's own question whether the screen may be shown; the program can't answer it. */
    void askScreen() {
        if (asking) return;
        asking = true;
        MediaProjectionManager m = (MediaProjectionManager) getSystemService(MEDIA_PROJECTION_SERVICE);
        try {
            startActivityForResult(Build.VERSION.SDK_INT >= 34 ? m.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()) : m.createScreenCaptureIntent(), SCREEN);
        } catch (RuntimeException e) {
            asking = false;
            Program.post("op", "shared", "on", false);
        }
    }

    @Override protected void onActivityResult(int code, int result, Intent data) {
        if (code == SCREEN) {
            asking = false;
            if (result == RESULT_OK && data != null) { Alive.consent = data; Alive.update(this); }
            else Program.post("op", "shared", "on", false);
            return;
        }
        if (code != FILES || choosing == null) return;
        List<Uri> list = new ArrayList<>();
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) for (int i = 0; i < data.getClipData().getItemCount(); i++) list.add(data.getClipData().getItemAt(i).getUri());
            else if (data.getData() != null) list.add(data.getData());
        }
        list.removeIf(u -> !"content".equals(u.getScheme()) || (getPackageName() + ".").regionMatches(0, String.valueOf(u.getAuthority()), 0, getPackageName().length() + 1));
        choosing.onReceiveValue(list.isEmpty() ? null : list.toArray(new Uri[0]));
        choosing = null;
    }

    // ---------- the screen ----------

    @Override public void onWindowFocusChanged(boolean on) {
        super.onWindowFocusChanged(on);
        if (on) { Program.tellCopied(); applyFull(); }
    }

    @SuppressWarnings("deprecation")
    private void applyFull() {
        root.setSystemUiVisibility(full ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY : 0);
    }

    void awake(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
    }

    @Override protected void onResume() { super.onResume(); resumed = true; if (begun) Program.front(this, true); }
    @Override protected void onPause() { super.onPause(); resumed = false; if (begun) Program.front(this, false); }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        WebView w = top();
        if (w == null) { super.onBackPressed(); return; }
        w.evaluateJavascript("window.phoneBack ? window.phoneBack() : false", v -> { if (!"true".equals(v)) moveTaskToBack(true); });
    }

    // Its pages end with this screen. The program itself goes on if requests should still arrive.
    @Override protected void onDestroy() {
        super.onDestroy();
        Program.detach(this);
        for (Integer id : new ArrayList<>(pages.keySet())) close(id);
        if (asking) Program.post("op", "shared", "on", false);
        if (Program.reachable(this)) return;
        stopService(new Intent(this, Alive.class));
        Runtime.getRuntime().exit(0);
    }
}

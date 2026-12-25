package com.bsmsoft.desk;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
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
import java.io.File;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The only screen: a stack of web views showing the program's pages, the newest on top. */
public class Main extends Activity {
    private static final int FILES = 1, MEDIA = 2, FIRST = 3;
    private final Map<Integer, WebView> pages = new LinkedHashMap<>();
    private FrameLayout root;
    private ClipboardManager clips;
    private WifiManager.MulticastLock multicast;
    private ValueCallback<Uri[]> choosing;
    private PermissionRequest wanted;
    private boolean full, started;
    private long copies;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        root = new FrameLayout(this);
        setContentView(root);
        clips = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        clips.addPrimaryClipChangedListener(() -> { copies++; tellCopied(); });
        WifiManager wifi = (WifiManager) getApplicationContext().getSystemService(WIFI_SERVICE);
        if (wifi != null) {
            multicast = wifi.createMulticastLock("bsmdesk");
            multicast.setReferenceCounted(false);
        }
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
        if (started) return;
        started = true;
        try {
            JSONObject c = new JSONObject();
            c.put("dir", new File(getFilesDir(), "BSMDesk").getPath());
            c.put("downloads", downloads().getPath());
            c.put("name", deviceName());
            c.put("zone", TimeZone.getDefault().getID());
            byte[] config = c.toString().getBytes(StandardCharsets.UTF_8);
            tellNetwork();
            Thread t = new Thread(() -> {
                Core.start(config);
                for (;;) {
                    String m = new String(Core.next(), StandardCharsets.UTF_8);
                    runOnUiThread(() -> { try { handle(new JSONObject(m)); } catch (JSONException e) { Log.e("BSMDesk", "message", e); } });
                }
            }, "core");
            t.setDaemon(true);
            t.start();
        } catch (JSONException | UnsatisfiedLinkError e) { fail(String.valueOf(e)); }
        ConnectivityManager net = (ConnectivityManager) getSystemService(CONNECTIVITY_SERVICE);
        net.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            private Network last;
            @Override public void onAvailable(Network n) {
                tellNetwork();
                if (last != null && !last.equals(n)) post("op", "reconnect");
                last = n;
            }
        });
    }

    /** The public downloads folder, or the app's own when that one can't be written. */
    private File downloads() {
        File d = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        try {
            File dir = new File(d, "BSM Desk");
            dir.mkdirs();
            File probe = File.createTempFile("bsm", ".tmp", dir);
            if (probe.delete()) return d;
        } catch (Exception e) { Log.w("BSMDesk", "downloads: " + e); }
        File own = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        return own != null ? own : getFilesDir();
    }

    private String deviceName() {
        String n = null;
        if (Build.VERSION.SDK_INT >= 25) n = Settings.Global.getString(getContentResolver(), Settings.Global.DEVICE_NAME);
        return n != null && !n.trim().isEmpty() ? n.trim() : Build.MODEL;
    }

    private static void post(Object... pairs) {
        try {
            JSONObject m = new JSONObject();
            for (int i = 0; i < pairs.length; i += 2) m.put((String) pairs[i], pairs[i + 1]);
            Core.post(m.toString().getBytes(StandardCharsets.UTF_8));
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    /** Broadcast addresses of the networks this phone is on: Go can't list them on Android. */
    private void tellNetwork() {
        JSONArray list = new JSONArray();
        try {
            for (NetworkInterface i : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!i.isUp() || i.isLoopback()) continue;
                for (InterfaceAddress a : i.getInterfaceAddresses()) {
                    InetAddress b = a.getBroadcast();
                    if (b != null) list.put(b.getHostAddress());
                }
            }
        } catch (Exception e) { Log.w("BSMDesk", "networks: " + e); }
        post("op", "net", "addrs", list);
    }

    // ---------- what the program asks for ----------

    private void handle(JSONObject m) throws JSONException {
        int id = m.optInt("id");
        String text = m.optString("text");
        switch (m.getString("op")) {
            case "open": open(id, m.getString("url")); break;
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
            case "full": full = m.getBoolean("on"); applyFull(); break;
            case "awake": awake(m.getBoolean("on")); break;
            case "clip-write":
                try { clips.setPrimaryClip(ClipData.newPlainText("BSM Desk", text)); } catch (RuntimeException e) { Log.w("BSMDesk", "copy: " + e); }
                tellCopied(); // before the answer, so that it doesn't look like a new copy
                post("op", "answer", "id", id, "text", "");
                break;
            case "clip-read": post("op", "answer", "id", id, "text", copied()); break;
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
        post("op", "closed", "id", id);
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

    @Override protected void onActivityResult(int code, int result, Intent data) {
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

    // ---------- copied text ----------

    private void tellCopied() {
        String s = String.valueOf(copies);
        if (Build.VERSION.SDK_INT >= 26) {
            ClipDescription d = clips.getPrimaryClipDescription(); // unlike the text, this is not reported to the user
            if (d == null) return;
            s = String.valueOf(d.getTimestamp());
        }
        if (started) post("op", "clip-stamp", "text", s);
    }

    private String copied() {
        try {
            ClipData c = clips.getPrimaryClip();
            CharSequence t = c == null || c.getItemCount() == 0 ? null : c.getItemAt(0).getText();
            return t == null ? "" : t.toString();
        } catch (RuntimeException e) { return ""; }
    }

    // ---------- the screen ----------

    @Override public void onWindowFocusChanged(boolean on) {
        super.onWindowFocusChanged(on);
        if (on) { tellCopied(); applyFull(); }
    }

    @SuppressWarnings("deprecation")
    private void applyFull() {
        root.setSystemUiVisibility(full ? View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY : 0);
    }

    private void awake(boolean on) {
        if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        Intent i = new Intent(this, Alive.class);
        try {
            if (!on) stopService(i);
            else if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (RuntimeException e) { Log.w("BSMDesk", "session notification: " + e); }
    }

    @Override protected void onStart() { super.onStart(); if (multicast != null) multicast.acquire(); }
    @Override protected void onStop() { super.onStop(); if (multicast != null && multicast.isHeld()) multicast.release(); }

    @SuppressWarnings("deprecation")
    @Override public void onBackPressed() {
        WebView w = top();
        if (w == null) { super.onBackPressed(); return; }
        w.evaluateJavascript("window.phoneBack ? window.phoneBack() : false", v -> { if (!"true".equals(v)) moveTaskToBack(true); });
    }

    // The program lives as long as this screen: a new one starts it afresh
    @Override protected void onDestroy() {
        super.onDestroy();
        stopService(new Intent(this, Alive.class));
        Runtime.getRuntime().exit(0);
    }
}

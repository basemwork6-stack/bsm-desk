package com.bsmsoft.desk;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;
import android.widget.Toast;
import java.io.File;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.TimeZone;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Runs the program for as long as the process lives, with or without a screen:
 * a request also arrives while the app is closed. What needs a screen waits
 * here until there is one.
 */
final class Program {
    private static final int SHARE_NOTE = 2, ASK_NOTE = 100;
    static final Handler ui = new Handler(Looper.getMainLooper());
    private static final List<JSONObject> later = new ArrayList<>();
    private static Context app;
    private static Main main;
    private static boolean started, front, shareAsked;
    private static ClipboardManager clips;
    private static WifiManager.MulticastLock multicast;
    private static long copies;

    private Program() {}

    static void start(Context c) {
        if (started) return;
        started = true;
        app = c.getApplicationContext();
        clips = (ClipboardManager) app.getSystemService(Context.CLIPBOARD_SERVICE);
        clips.addPrimaryClipChangedListener(() -> { copies++; tellCopied(); });
        WifiManager wifi = (WifiManager) app.getSystemService(Context.WIFI_SERVICE);
        if (wifi != null) {
            multicast = wifi.createMulticastLock("bsmdesk");
            multicast.setReferenceCounted(false);
            listen();
        }
        try {
            JSONObject config = new JSONObject();
            config.put("dir", new File(app.getFilesDir(), "BSMDesk").getPath());
            config.put("downloads", downloads().getPath());
            config.put("name", deviceName());
            config.put("zone", TimeZone.getDefault().getID());
            byte[] data = config.toString().getBytes(StandardCharsets.UTF_8);
            tellNetwork();
            tellAllowed();
            Thread t = new Thread(() -> {
                Core.start(data);
                for (;;) {
                    String m = new String(Core.next(), StandardCharsets.UTF_8);
                    ui.post(() -> { try { handle(new JSONObject(m)); } catch (JSONException e) { Log.e("BSMDesk", "message", e); } });
                }
            }, "core");
            t.setDaemon(true);
            t.start();
        } catch (JSONException | UnsatisfiedLinkError e) {
            try { screen(new JSONObject().put("op", "fatal").put("text", String.valueOf(e))); } catch (JSONException x) { throw new IllegalStateException(x); }
        }
        ConnectivityManager net = (ConnectivityManager) app.getSystemService(Context.CONNECTIVITY_SERVICE);
        net.registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            private Network last;
            @Override public void onAvailable(Network n) {
                tellNetwork();
                if (last != null && !last.equals(n)) post("op", "reconnect");
                last = n;
            }
        });
    }

    static void post(Object... pairs) {
        try {
            JSONObject m = new JSONObject();
            for (int i = 0; i < pairs.length; i += 2) m.put((String) pairs[i], pairs[i + 1]);
            Core.post(m.toString().getBytes(StandardCharsets.UTF_8));
        } catch (JSONException e) { throw new IllegalStateException(e); }
    }

    /** The public downloads folder, or the app's own when that one can't be written. */
    private static File downloads() {
        File d = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS);
        try {
            File dir = new File(d, "BSM Desk");
            dir.mkdirs();
            File probe = File.createTempFile("bsm", ".tmp", dir);
            if (probe.delete()) return d;
        } catch (Exception e) { Log.w("BSMDesk", "downloads: " + e); }
        File own = app.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        return own != null ? own : app.getFilesDir();
    }

    private static String deviceName() {
        String n = null;
        if (Build.VERSION.SDK_INT >= 25) n = Settings.Global.getString(app.getContentResolver(), Settings.Global.DEVICE_NAME);
        return n != null && !n.trim().isEmpty() ? n.trim() : Build.MODEL;
    }

    /** Broadcast addresses of the networks this phone is on: Go can't list them on Android. */
    private static void tellNetwork() {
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

    /** Devices on the same network are heard while the app is open, or may be reached when it is not. */
    private static void listen() {
        if (multicast == null) return;
        if (main != null || reachable(app)) multicast.acquire();
        else if (multicast.isHeld()) multicast.release();
    }

    /** What the owner allowed in the phone's own settings. */
    static void tellAllowed() {
        if (!started) return;
        boolean saver = !((PowerManager) app.getSystemService(Context.POWER_SERVICE)).isIgnoringBatteryOptimizations(app.getPackageName());
        post("op", "allowed", "touch", Touch.now != null, "saver", saver);
    }

    private static SharedPreferences kept(Context c) { return c.getSharedPreferences("program", Context.MODE_PRIVATE); }
    /** Requests arrive while the app is closed. Unknown before the first start, and then no. */
    static boolean reachable(Context c) { return kept(c).getBoolean("reachable", false); }

    // ---------- the app's screen comes and goes ----------

    static void attach(Main m) {
        main = m;
        start(m);
        listen();
        List<JSONObject> list = new ArrayList<>(later);
        later.clear();
        for (JSONObject x : list) m.handle(x);
        post("op", "show");
    }

    static void detach(Main m) {
        if (main != m) return;
        main = null;
        front = false;
        listen();
    }

    static void front(Main m, boolean on) {
        if (main != m) return;
        front = on;
        if (!on) return;
        notes().cancelAll(); // what is asked is on the screen now; the service's own stays
        tellCopied();
        tellAllowed();
        if (shareAsked) { shareAsked = false; m.askScreen(); }
    }

    private static void screen(JSONObject m) {
        if (main != null) { main.handle(m); return; }
        String op = m.optString("op");
        if (op.equals("close")) {
            int id = m.optInt("id");
            if (later.removeIf(x -> x.optString("op").equals("open") && x.optInt("id") == id)) post("op", "closed", "id", id);
        } else if (op.equals("open") || op.equals("fatal")) later.add(m);
    }

    // ---------- what the program asks for ----------

    private static void handle(JSONObject m) throws JSONException {
        int id = m.optInt("id");
        String text = m.optString("text");
        boolean on = m.optBoolean("on");
        switch (m.getString("op")) {
            case "open":
                screen(m);
                if (m.optString("file").equals("ask.html") && !front) call(ASK_NOTE + id, "جهاز آخر يطلب الدخول", m.optString("from") + ". اضغط هنا لترى الطلب.");
                break;
            case "close":
                screen(m);
                notes().cancel(ASK_NOTE + id);
                break;
            case "awake":
                Alive.session = on;
                Alive.update(app);
                if (main != null) main.awake(on);
                break;
            case "reachable":
                kept(app).edit().putBoolean("reachable", on).apply();
                Alive.update(app);
                listen();
                break;
            case "share": share(on); break;
            case "nav": if (Touch.now != null) Touch.now.go(text); break;
            case "input": if (Touch.now != null) Touch.now.input(m); break;
            case "settings": settings(text); break;
            case "clip-write":
                try { clips.setPrimaryClip(ClipData.newPlainText("BSM Desk", text)); } catch (RuntimeException e) { Log.w("BSMDesk", "copy: " + e); }
                tellCopied(); // before the answer, so that it doesn't look like a new copy
                post("op", "answer", "id", id, "text", "");
                break;
            case "clip-read": post("op", "answer", "id", id, "text", copied()); break;
            default: screen(m);
        }
    }

    // Android itself asks the owner before the screen is shown, each time
    private static void share(boolean on) {
        if (!on) {
            shareAsked = false;
            notes().cancel(SHARE_NOTE);
            Screen.stop();
        } else if (Screen.now != null) post("op", "shared", "on", true);
        else if (front) main.askScreen();
        else {
            shareAsked = true;
            call(SHARE_NOTE, "عرض شاشتك على جهاز آخر", "اضغط هنا للسماح به أو رفضه.");
        }
    }

    static void sharingEnded() { Alive.update(app); }

    private static void settings(String what) {
        Uri me = Uri.parse("package:" + app.getPackageName());
        Intent i;
        switch (what) {
            case "touch": i = new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS); break;
            case "saver": i = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, me); break;
            case "app": i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, me); break;
            default: return;
        }
        try { (main != null ? main : app).startActivity(main != null ? i : i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); }
        catch (RuntimeException e) { Toast.makeText(app, "افتح هذه الصفحة من إعدادات الجوال", Toast.LENGTH_LONG).show(); }
    }

    // ---------- notifications ----------

    private static NotificationManager notes() { return (NotificationManager) app.getSystemService(Context.NOTIFICATION_SERVICE); }

    static Notification.Builder note(Context c, String channel, String name, int importance) {
        if (Build.VERSION.SDK_INT < 26) return new Notification.Builder(c).setSmallIcon(R.drawable.small);
        c.getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(channel, name, importance));
        return new Notification.Builder(c, channel).setSmallIcon(R.drawable.small);
    }

    static PendingIntent openApp(Context c) {
        return PendingIntent.getActivity(c, 0, new Intent(c, Main.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE);
    }

    /** Like an incoming call: it is heard, and one tap leads to the question. */
    @SuppressWarnings("deprecation")
    private static void call(int id, String title, String text) {
        Notification.Builder b = note(app, "asks", "طلبات الدخول", NotificationManager.IMPORTANCE_HIGH)
            .setContentTitle(title).setContentText(text).setContentIntent(openApp(app)).setFullScreenIntent(openApp(app), true)
            .setCategory(Notification.CATEGORY_CALL).setAutoCancel(true);
        if (Build.VERSION.SDK_INT >= 26) b.setTimeoutAfter(60000);
        else b.setPriority(Notification.PRIORITY_MAX).setDefaults(Notification.DEFAULT_ALL);
        notes().notify(id, b.build());
    }

    // ---------- copied text ----------

    static void tellCopied() {
        if (!started) return;
        String s = String.valueOf(copies);
        if (Build.VERSION.SDK_INT >= 26) {
            ClipDescription d = clips.getPrimaryClipDescription(); // unlike the text, this is not reported to the user
            if (d == null) return;
            s = String.valueOf(d.getTimestamp());
        }
        post("op", "clip-stamp", "text", s);
    }

    private static String copied() {
        try {
            ClipData c = clips.getPrimaryClip();
            CharSequence t = c == null || c.getItemCount() == 0 ? null : c.getItemAt(0).getText();
            return t == null ? "" : t.toString();
        } catch (RuntimeException e) { return ""; }
    }
}

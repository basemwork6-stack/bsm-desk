package com.bsmsoft.desk;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/**
 * Keeps the app running, and says so in a notification: while a session is
 * open, while this phone's screen is seen from elsewhere, and between
 * sessions if the owner wants requests to arrive.
 */
public class Alive extends Service {
    static boolean session;
    static Intent consent; // Android's answer that the screen may be shown
    private static Alive now;

    @Override public IBinder onBind(Intent i) { return null; }

    /** Starts, changes or stops the service, after one of its reasons changed. */
    static void update(Context c) {
        boolean needed = session || consent != null || Screen.now != null || Program.reachable(c);
        Intent i = new Intent(c, Alive.class);
        try {
            if (!needed) c.stopService(i);
            else if (now != null) now.show();
            else if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i);
            else c.startService(i);
        } catch (RuntimeException e) { Log.w("BSMDesk", "service: " + e); }
    }

    @Override public void onCreate() { now = this; }

    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (i != null && "leave".equals(i.getAction())) { Program.post("op", "leave"); Screen.stop(); }
        show();
        Program.start(this); // Android may have started the app again by itself
        return Program.reachable(this) ? START_STICKY : START_NOT_STICKY;
    }

    private void show() {
        boolean seen = consent != null || Screen.now != null;
        Notification.Builder b = seen || session ? Program.note(this, "session", "الجلسة المفتوحة", NotificationManager.IMPORTANCE_LOW)
            : Program.note(this, "ready", "استقبال الطلبات", NotificationManager.IMPORTANCE_MIN);
        b.setContentTitle("BSM Desk").setContentIntent(Program.openApp(this)).setOngoing(true)
            .setContentText(seen ? "شاشة هذا الجوال معروضة الآن على جهاز آخر" : session ? "توجد جلسة مفتوحة مع جهاز آخر" : "جاهز لاستقبال طلبات الدخول");
        if (seen) {
            PendingIntent leave = PendingIntent.getService(this, 1, new Intent(this, Alive.class).setAction("leave"), PendingIntent.FLAG_IMMUTABLE);
            b.addAction(new Notification.Action.Builder(Icon.createWithResource(this, R.drawable.small), "قطع الاتصال", leave).build());
        }
        int kind = seen ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION : 0;
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, b.build(), kind | ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else if (Build.VERSION.SDK_INT >= 29) startForeground(1, b.build(), kind);
        else startForeground(1, b.build());
        if (consent != null) { // only now may the screen be taken
            Intent data = consent;
            consent = null;
            Screen.start(this, data);
        }
    }

    @Override public void onTaskRemoved(Intent i) { if (!Program.reachable(this)) stopSelf(); }
    @Override public void onDestroy() { now = null; Screen.stop(); }
}

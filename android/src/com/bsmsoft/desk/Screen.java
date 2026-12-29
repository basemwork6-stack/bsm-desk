package com.bsmsoft.desk;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.PowerManager;
import android.util.DisplayMetrics;
import android.util.Log;
import android.view.Display;
import java.io.ByteArrayOutputStream;

/** Takes pictures of the screen while the owner allows it, as many as the page can use. */
final class Screen {
    private static final int LONGEST = 1600; // of the picture's sides; letters stay readable
    static Screen now;

    private final DisplayManager displays;
    private final PowerManager.WakeLock lit;
    private final HandlerThread thread = new HandlerThread("screen");
    private final Handler work;
    private final MediaProjection projection;
    private final Object lock = new Object();
    private VirtualDisplay mirror;
    private ImageReader reader;
    private Bitmap last; // the newest picture, wider than the screen by some unused columns
    private int width, height;
    private int shown; // columns of "last" that are the screen
    private boolean fresh;
    private volatile boolean over;

    static void start(Context c, Intent data) {
        stop();
        try {
            now = new Screen(c, data);
            Program.post("op", "shared", "on", true);
        } catch (RuntimeException e) {
            Log.e("BSMDesk", "screen", e);
            now = null;
            Program.post("op", "shared", "on", false);
            Alive.update(c);
        }
    }

    static void stop() { if (now != null) now.end(true); }

    @SuppressWarnings("deprecation")
    private Screen(Context c, Intent data) {
        displays = (DisplayManager) c.getSystemService(Context.DISPLAY_SERVICE);
        projection = ((MediaProjectionManager) c.getSystemService(Context.MEDIA_PROJECTION_SERVICE)).getMediaProjection(Activity.RESULT_OK, data);
        thread.start();
        work = new Handler(thread.getLooper());
        // The owner can stop it from the phone's own bar
        projection.registerCallback(new MediaProjection.Callback() {
            @Override public void onStop() { end(false); }
        }, Program.ui);
        // A dark screen shows nothing, and can't be opened from elsewhere
        lit = ((PowerManager) c.getSystemService(Context.POWER_SERVICE)).newWakeLock(PowerManager.SCREEN_DIM_WAKE_LOCK, "bsmdesk:screen");
        lit.acquire();
        fit();
        displays.registerDisplayListener(turned, Program.ui);
        Thread t = new Thread(this::pack, "pictures");
        t.setDaemon(true);
        t.start();
    }

    private final DisplayManager.DisplayListener turned = new DisplayManager.DisplayListener() {
        @Override public void onDisplayAdded(int id) {}
        @Override public void onDisplayRemoved(int id) {}
        @Override public void onDisplayChanged(int id) { if (id == Display.DEFAULT_DISPLAY && !over) fit(); }
    };

    @SuppressWarnings("deprecation")
    static Point size(DisplayManager d) {
        Point p = new Point();
        d.getDisplay(Display.DEFAULT_DISPLAY).getRealSize(p);
        return p;
    }

    /** The picture has the shape of the screen, which changes when the phone is turned. */
    @SuppressWarnings("deprecation")
    private void fit() {
        Point p = size(displays);
        double k = Math.min(1, (double) LONGEST / Math.max(p.x, p.y));
        int w = (int) (p.x * k) & ~1, h = (int) (p.y * k) & ~1;
        if (w == width && h == height) return;
        width = w;
        height = h;
        DisplayMetrics m = new DisplayMetrics();
        displays.getDisplay(Display.DEFAULT_DISPLAY).getRealMetrics(m);
        ImageReader old = reader;
        reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 3);
        reader.setOnImageAvailableListener(this::take, work);
        int dpi = Math.max(1, (int) (m.densityDpi * k));
        if (mirror == null) mirror = projection.createVirtualDisplay("BSM Desk", w, h, dpi, DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, reader.getSurface(), null, null);
        else {
            mirror.resize(w, h, dpi);
            mirror.setSurface(reader.getSurface());
        }
        if (old != null) work.post(old::close);
    }

    private void take(ImageReader from) {
        try (Image i = from.acquireLatestImage()) {
            if (i == null) return;
            Image.Plane p = i.getPlanes()[0];
            int w = p.getRowStride() / p.getPixelStride();
            synchronized (lock) {
                if (last == null || last.getWidth() != w || last.getHeight() != i.getHeight()) last = Bitmap.createBitmap(w, i.getHeight(), Bitmap.Config.ARGB_8888);
                last.copyPixelsFromBuffer(p.getBuffer());
                shown = i.getWidth();
                fresh = true;
                lock.notifyAll();
            }
        } catch (RuntimeException e) { Log.w("BSMDesk", "picture: " + e); }
    }

    private void pack() {
        ByteArrayOutputStream out = new ByteArrayOutputStream(1 << 18);
        long next = 0;
        try {
            while (!over) {
                long left = next - System.currentTimeMillis();
                if (left > 0) Thread.sleep(left);
                if (!Core.wanted()) { Thread.sleep(10); continue; }
                Bitmap b;
                synchronized (lock) {
                    if (!fresh) { lock.wait(300); continue; }
                    fresh = false;
                    b = Bitmap.createBitmap(last, 0, 0, shown, last.getHeight());
                    if (b == last) b = last.copy(Bitmap.Config.ARGB_8888, false);
                }
                next = System.currentTimeMillis() + 40;
                out.reset();
                b.compress(Bitmap.CompressFormat.JPEG, 80, out);
                b.recycle();
                Core.picture(out.toByteArray());
            }
        } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
    }

    private void end(boolean byUs) {
        if (over) return;
        over = true;
        if (now == this) now = null;
        displays.unregisterDisplayListener(turned);
        if (mirror != null) mirror.release();
        if (byUs) projection.stop();
        work.post(() -> { reader.close(); thread.quitSafely(); });
        synchronized (lock) { lock.notifyAll(); }
        if (lit.isHeld()) lit.release();
        Program.post("op", "shared", "on", false);
        Program.ui.post(Program::sharingEnded);
    }
}

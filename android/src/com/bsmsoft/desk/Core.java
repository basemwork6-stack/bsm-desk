package com.bsmsoft.desk;

/** The program itself, written in Go; see shell_android.go. */
final class Core {
    static { System.loadLibrary("bsmdesk"); }
    static native void start(byte[] config);
    static native byte[] next();
    static native void post(byte[] message);
    /** A new picture of the screen, a JPEG. */
    static native void picture(byte[] jpeg);
    /** Whether the last picture was taken, so that none is made in vain. */
    static native boolean wanted();
}

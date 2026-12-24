package com.bsmsoft.desk;

/** The program itself, written in Go; see shell_android.go. */
final class Core {
    static { System.loadLibrary("bsmdesk"); }
    static native void start(byte[] config);
    static native byte[] next();
    static native void post(byte[] message);
}

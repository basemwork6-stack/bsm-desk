package main

import "runtime"

// phone tells whether this is the Android app. It controls other computers, and
// others can send it files or call it, but nobody can see or control it.
var phone = runtime.GOOS == "android"

// phoneBuild counts the releases of the app between two versions of the program.
var phoneBuild string

// showKeyboard opens the phone's own keyboard for the field that has the focus.
var showKeyboard = func() {}

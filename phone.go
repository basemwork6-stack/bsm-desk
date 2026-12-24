package main

import "runtime"

// phone tells whether this is the Android app. It controls other computers, and
// others can send it files or call it, but nobody can see or control it.
var phone = runtime.GOOS == "android"

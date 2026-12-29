package com.bsmsoft.desk;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.AccessibilityServiceInfo;
import android.accessibilityservice.GestureDescription;
import android.annotation.TargetApi;
import android.content.Context;
import android.graphics.Path;
import android.graphics.Point;
import android.graphics.PointF;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import android.util.Log;
import android.view.KeyCharacterMap;
import android.view.KeyEvent;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONObject;

/**
 * Touches the screen and types for the device that the owner let in. The owner
 * turns this on once, in Android's accessibility settings. It looks at nothing
 * but the field that is being typed into.
 */
public class Touch extends AccessibilityService {
    static Touch now;

    @Override protected void onServiceConnected() {
        if (Build.VERSION.SDK_INT >= 33) { // typing goes the way of a keyboard
            AccessibilityServiceInfo i = getServiceInfo();
            i.flags |= AccessibilityServiceInfo.FLAG_INPUT_METHOD_EDITOR;
            setServiceInfo(i);
        }
        now = this;
        Program.tellAllowed();
    }

    @Override public boolean onUnbind(android.content.Intent i) { gone(); return false; }
    @Override public void onDestroy() { gone(); }
    private void gone() { if (now == this) { now = null; Program.tellAllowed(); } }
    @Override public void onAccessibilityEvent(AccessibilityEvent e) {}
    @Override public void onInterrupt() {}

    void go(String where) {
        switch (where) {
            case "back": performGlobalAction(GLOBAL_ACTION_BACK); break;
            case "home": performGlobalAction(GLOBAL_ACTION_HOME); break;
            case "recents": performGlobalAction(GLOBAL_ACTION_RECENTS); break;
            case "notifications": performGlobalAction(GLOBAL_ACTION_NOTIFICATIONS); break;
            default: break;
        }
    }

    void input(JSONObject m) {
        switch (m.optString("k")) {
            case "m": move(m.optDouble("x"), m.optDouble("y")); break;
            case "b": button(m.optInt("b"), m.optBoolean("on")); break;
            case "w": wheel(m.optInt("x"), m.optInt("y")); break;
            case "k": key(m.optString("text"), m.optBoolean("on")); break;
            case "t": type(m.optString("text")); break;
            default: break;
        }
    }

    // ---------- the finger ----------

    private final PointF at = new PointF(); // where the pointer is
    private final List<PointF> path = new ArrayList<>(); // still to be drawn, from the place last touched
    private boolean down; // over there the finger is on the screen
    private GestureDescription.StrokeDescription stroke; // the part of the touch that was given to Android last
    private boolean busy; // Android is drawing it
    private long since;
    private int wheelX, wheelY;

    private void move(double x, double y) {
        Point p = Screen.size((DisplayManager) getSystemService(Context.DISPLAY_SERVICE));
        at.set((float) Math.min(p.x - 1, Math.max(0, x * p.x)), (float) Math.min(p.y - 1, Math.max(0, y * p.y)));
        if (down) {
            path.add(new PointF(at.x, at.y));
            draw();
        }
    }

    private void button(int b, boolean on) {
        if (b == 2 && on) go("back"); // as on other phones with a mouse
        if (b == 1 && on) go("home");
        if (b != 0) return;
        if (on) {
            path.clear();
            path.add(new PointF(at.x, at.y));
            stroke = null;
            since = SystemClock.uptimeMillis();
        }
        down = on;
        draw();
    }

    private static Path line(List<PointF> l) {
        Path p = new Path();
        p.moveTo(l.get(0).x, l.get(0).y);
        for (int i = 1; i < l.size(); i++) p.lineTo(l.get(i).x, l.get(i).y);
        return p;
    }

    /** Hands Android what came since the last part. The touch goes on for as long as the finger there does. */
    private void draw() {
        if (busy || path.isEmpty()) return;
        if (Build.VERSION.SDK_INT < 26) { // no touch in parts yet: all of it at the end
            if (down) return;
            long took = Math.min(20000, Math.max(50, SystemClock.uptimeMillis() - since));
            give(new GestureDescription.StrokeDescription(line(path), 0, took));
            path.clear();
            return;
        }
        if (stroke != null && !stroke.willContinue()) { path.clear(); return; }
        if (stroke != null && down && path.size() == 1) return; // it rests
        part();
    }

    @TargetApi(26)
    private void part() {
        long took = Math.min(120, Math.max(stroke == null ? 40 : 12, SystemClock.uptimeMillis() - since));
        since = SystemClock.uptimeMillis();
        stroke = stroke == null ? new GestureDescription.StrokeDescription(line(path), 0, took, true) : stroke.continueStroke(line(path), 0, took, down);
        PointF end = path.get(path.size() - 1);
        path.clear();
        path.add(end); // the next part starts where this one ends
        give(stroke);
    }

    private void give(GestureDescription.StrokeDescription s) {
        busy = true;
        boolean ok = dispatchGesture(new GestureDescription.Builder().addStroke(s).build(), new GestureResultCallback() {
            @Override public void onCompleted(GestureDescription g) { busy = false; next(); }
            @Override public void onCancelled(GestureDescription g) { broken(); } // the owner touched the screen
        }, Program.ui);
        if (!ok) broken();
    }

    private void broken() {
        busy = down = false;
        stroke = null;
        path.clear();
        wheelX = wheelY = 0;
    }

    private void next() {
        draw();
        if (!busy && !down) roll();
    }

    /** The wheel of a mouse, as strokes of a finger. */
    private void wheel(int dx, int dy) {
        wheelX += dx;
        wheelY += dy;
        roll();
    }

    private void roll() {
        if (busy || down || wheelX == 0 && wheelY == 0) return;
        Point p = Screen.size((DisplayManager) getSystemService(Context.DISPLAY_SERVICE));
        float step = p.y / 1200f; // a notch, 120, moves a tenth of the screen
        float x = Math.min(p.x - 1, Math.max(0, at.x - wheelX * step)), y = Math.min(p.y - 1, Math.max(0, at.y - wheelY * step));
        wheelX = wheelY = 0;
        List<PointF> l = new ArrayList<>();
        l.add(new PointF(at.x, at.y));
        l.add(new PointF(x, y));
        give(new GestureDescription.StrokeDescription(line(l), 0, 160));
    }

    // ---------- keys and letters ----------

    private final Set<String> held = new HashSet<>();

    private void key(String name, boolean on) {
        boolean mod = name.startsWith("Control") || name.startsWith("Shift") || name.startsWith("Alt") || name.startsWith("Meta");
        if (mod) {
            if (on) held.add(name); else if (held.remove(name) && name.startsWith("Meta")) go("home");
            return;
        }
        if (!on) return;
        boolean ctrl = has("Control"), alt = has("Alt");
        if (name.equals("Escape")) { go("back"); return; }
        if (name.equals("Tab") && alt) { go("recents"); return; }
        if (has("Meta")) { held.removeIf(h -> h.startsWith("Meta")); return; } // Windows' own shortcuts mean nothing here
        if (ctrl && name.startsWith("Key") && edit(name.charAt(3))) return;
        Integer code = code(name);
        if (code == null) return;
        int meta = (has("Shift") ? KeyEvent.META_SHIFT_ON | KeyEvent.META_SHIFT_LEFT_ON : 0) | (ctrl ? KeyEvent.META_CTRL_ON | KeyEvent.META_CTRL_LEFT_ON : 0);
        if (Build.VERSION.SDK_INT >= 33 && press(code, meta)) return;
        if (ctrl || alt) return;
        int letter = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).get(code, meta);
        if (code == KeyEvent.KEYCODE_ENTER) enter();
        else if (letter >= ' ') type(new String(Character.toChars(letter)));
        else change(code);
    }

    private boolean has(String mod) {
        for (String h : held) if (h.startsWith(mod)) return true;
        return false;
    }

    private static Integer code(String name) {
        if (name.matches("Key[A-Z]")) return KeyEvent.KEYCODE_A + name.charAt(3) - 'A';
        if (name.matches("Digit[0-9]")) return KeyEvent.KEYCODE_0 + name.charAt(5) - '0';
        if (name.matches("Numpad[0-9]")) return KeyEvent.KEYCODE_0 + name.charAt(6) - '0';
        switch (name) {
            case "Enter": case "NumpadEnter": return KeyEvent.KEYCODE_ENTER;
            case "Backspace": return KeyEvent.KEYCODE_DEL;
            case "Delete": return KeyEvent.KEYCODE_FORWARD_DEL;
            case "Tab": return KeyEvent.KEYCODE_TAB;
            case "Space": return KeyEvent.KEYCODE_SPACE;
            case "ArrowLeft": return KeyEvent.KEYCODE_DPAD_LEFT;
            case "ArrowRight": return KeyEvent.KEYCODE_DPAD_RIGHT;
            case "ArrowUp": return KeyEvent.KEYCODE_DPAD_UP;
            case "ArrowDown": return KeyEvent.KEYCODE_DPAD_DOWN;
            case "Home": return KeyEvent.KEYCODE_MOVE_HOME;
            case "End": return KeyEvent.KEYCODE_MOVE_END;
            case "PageUp": return KeyEvent.KEYCODE_PAGE_UP;
            case "PageDown": return KeyEvent.KEYCODE_PAGE_DOWN;
            case "Minus": return KeyEvent.KEYCODE_MINUS;
            case "Equal": return KeyEvent.KEYCODE_EQUALS;
            case "BracketLeft": return KeyEvent.KEYCODE_LEFT_BRACKET;
            case "BracketRight": return KeyEvent.KEYCODE_RIGHT_BRACKET;
            case "Semicolon": return KeyEvent.KEYCODE_SEMICOLON;
            case "Quote": return KeyEvent.KEYCODE_APOSTROPHE;
            case "Backquote": return KeyEvent.KEYCODE_GRAVE;
            case "Backslash": return KeyEvent.KEYCODE_BACKSLASH;
            case "Comma": return KeyEvent.KEYCODE_COMMA;
            case "Period": return KeyEvent.KEYCODE_PERIOD;
            case "Slash": return KeyEvent.KEYCODE_SLASH;
            default: return null;
        }
    }

    @TargetApi(33)
    private android.accessibilityservice.InputMethod.AccessibilityInputConnection field() {
        android.accessibilityservice.InputMethod m = getInputMethod();
        return m == null || !m.getCurrentInputStarted() ? null : m.getCurrentInputConnection();
    }

    @TargetApi(33)
    private boolean press(int code, int meta) {
        android.accessibilityservice.InputMethod.AccessibilityInputConnection c = field();
        if (c == null) return false;
        if (code == KeyEvent.KEYCODE_ENTER) { // sends or searches, where the field has such a button
            android.view.inputmethod.EditorInfo i = getInputMethod().getCurrentInputEditorInfo();
            int action = i == null ? 0 : i.imeOptions & android.view.inputmethod.EditorInfo.IME_MASK_ACTION;
            boolean own = i != null && (i.imeOptions & android.view.inputmethod.EditorInfo.IME_FLAG_NO_ENTER_ACTION) == 0;
            if (own && action > android.view.inputmethod.EditorInfo.IME_ACTION_NONE) { c.performEditorAction(action); return true; }
        }
        if (code == KeyEvent.KEYCODE_ENTER) {
            android.view.inputmethod.EditorInfo i = getInputMethod().getCurrentInputEditorInfo();
            int many = android.text.InputType.TYPE_CLASS_TEXT | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE;
            if (i != null && (i.inputType & (android.text.InputType.TYPE_MASK_CLASS | android.text.InputType.TYPE_TEXT_FLAG_MULTI_LINE)) == many) { c.commitText("\n", 1, null); return true; }
        }
        // A key goes a longer way than a letter does, and may arrive after the letters
        // that follow it. What can be asked for directly is.
        if (meta == KeyEvent.META_CTRL_ON + KeyEvent.META_CTRL_LEFT_ON) {
            int what = code == KeyEvent.KEYCODE_A ? android.R.id.selectAll : code == KeyEvent.KEYCODE_C ? android.R.id.copy
                : code == KeyEvent.KEYCODE_X ? android.R.id.cut : code == KeyEvent.KEYCODE_V ? android.R.id.paste : 0;
            if (what != 0) { c.performContextMenuAction(what); return true; }
        }
        if (meta == 0 && (code == KeyEvent.KEYCODE_DEL || code == KeyEvent.KEYCODE_FORWARD_DEL) && erase(c, code == KeyEvent.KEYCODE_DEL)) return true;
        long t = SystemClock.uptimeMillis();
        c.sendKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0, meta));
        c.sendKeyEvent(new KeyEvent(t, t, KeyEvent.ACTION_UP, code, 0, meta));
        return true;
    }

    /** Deletes what is selected, or the letter before or after the cursor. */
    @TargetApi(33)
    private boolean erase(android.accessibilityservice.InputMethod.AccessibilityInputConnection c, boolean before) {
        android.view.inputmethod.EditorInfo i = getInputMethod().getCurrentInputEditorInfo();
        if (i == null || i.inputType == 0) return false; // it wants keys
        android.view.inputmethod.SurroundingText near = c.getSurroundingText(2, 2, 0);
        if (near == null) return false;
        String t = near.getText().toString();
        int a = Math.min(near.getSelectionStart(), near.getSelectionEnd()), b = Math.max(near.getSelectionStart(), near.getSelectionEnd());
        if (a < 0 || b > t.length()) return false;
        // Takes away what is selected. It also ends the word that the phone's keyboard
        // still holds, because deleting would skip that one.
        c.commitText("", 1, null);
        if (a != b) return true;
        if (before && a > 0) c.deleteSurroundingText(a - t.offsetByCodePoints(a, -1), 0);
        else if (!before && b < t.length()) c.deleteSurroundingText(0, t.offsetByCodePoints(b, 1) - b);
        return true;
    }

    private void type(String s) {
        if (s.isEmpty()) return;
        if (Build.VERSION.SDK_INT >= 33) {
            android.accessibilityservice.InputMethod.AccessibilityInputConnection c = field();
            if (c != null) { c.commitText(s, 1, null); return; }
        }
        replace(s, 0, 0);
    }

    // ---------- the field itself, on phones before Android 13 ----------

    private AccessibilityNodeInfo node() {
        AccessibilityNodeInfo n = findFocus(AccessibilityNodeInfo.FOCUS_INPUT);
        return n != null && n.isEditable() ? n : null;
    }

    private static String text(AccessibilityNodeInfo n) {
        if (n.getText() == null || Build.VERSION.SDK_INT >= 26 && n.isShowingHintText()) return "";
        return n.getText().toString();
    }

    private String secret = ""; // what was typed into a password field, which shows only dots
    private int secretIn;

    /** Puts s in place of what is selected, and of some characters before and after it. */
    private void replace(String s, int before, int after) {
        AccessibilityNodeInfo n = node();
        if (n == null) return;
        String t = text(n);
        if (n.isPassword()) {
            if (secretIn != n.hashCode() || secret.length() != t.length()) secret = "";
            secretIn = n.hashCode();
            t = secret;
        }
        int from = n.getTextSelectionStart(), to = n.getTextSelectionEnd();
        if (from < 0 || to < 0 || n.isPassword()) from = to = t.length();
        int a = Math.min(t.length(), Math.min(from, to)), b = Math.min(t.length(), Math.max(from, to));
        if (a == b) {
            for (; before > 0 && a > 0; before--) a = t.offsetByCodePoints(a, -1);
            for (; after > 0 && b < t.length(); after--) b = t.offsetByCodePoints(b, 1);
        }
        String all = t.substring(0, a) + s + t.substring(b);
        Bundle x = new Bundle();
        x.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, all);
        if (!n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, x)) { Log.w("BSMDesk", "the field takes no text"); return; }
        if (n.isPassword()) secret = all;
        select(n, a + s.length(), a + s.length());
    }

    private static void select(AccessibilityNodeInfo n, int from, int to) {
        Bundle x = new Bundle();
        x.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_START_INT, from);
        x.putInt(AccessibilityNodeInfo.ACTION_ARGUMENT_SELECTION_END_INT, to);
        n.performAction(AccessibilityNodeInfo.ACTION_SET_SELECTION, x);
    }

    private void change(int code) {
        if (code == KeyEvent.KEYCODE_DEL) { replace("", 1, 0); return; }
        if (code == KeyEvent.KEYCODE_FORWARD_DEL) { replace("", 0, 1); return; }
        AccessibilityNodeInfo n = node();
        if (n == null) return;
        String t = text(n);
        int p = Math.min(t.length(), Math.max(0, n.getTextSelectionEnd()));
        if (code == KeyEvent.KEYCODE_DPAD_LEFT && p > 0) p = t.offsetByCodePoints(p, -1);
        else if (code == KeyEvent.KEYCODE_DPAD_RIGHT && p < t.length()) p = t.offsetByCodePoints(p, 1);
        else if (code == KeyEvent.KEYCODE_MOVE_HOME) p = 0;
        else if (code == KeyEvent.KEYCODE_MOVE_END) p = t.length();
        select(n, p, p);
    }

    private void enter() {
        AccessibilityNodeInfo n = node();
        if (n == null) return;
        if (!n.isMultiLine() && Build.VERSION.SDK_INT >= 30 && n.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.getId())) return;
        if (n.isMultiLine()) replace("\n", 0, 0);
    }

    /** Ctrl and a letter. */
    private boolean edit(char letter) {
        AccessibilityNodeInfo n = node();
        if (n == null) return false;
        switch (letter) {
            case 'A': select(n, 0, text(n).length()); return true;
            case 'C': return n.performAction(AccessibilityNodeInfo.ACTION_COPY);
            case 'X': return n.performAction(AccessibilityNodeInfo.ACTION_CUT);
            case 'V': return n.performAction(AccessibilityNodeInfo.ACTION_PASTE);
            default: return false;
        }
    }
}

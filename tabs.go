package main

// tab is a session shown inside the main window instead of a window of its own.
// The main page keeps one frame for each tab.
type tab struct {
	a      *app
	id     int
	opts   windowOptions
	closed bool
}

func (a *app) openTab(o windowOptions) window {
	a.showMain()
	a.lastTab++
	t := &tab{a: a, id: a.lastTab, opts: o}
	a.tabs[t.id] = t
	a.main.win.Grow(o.Width, o.Height)
	a.main.push("tab-open", map[string]any{"id": t.id, "url": o.URL, "title": o.Title})
	return t
}

func (t *tab) Show() {
	t.a.showMain()
	t.a.main.push("tab-show", t.id)
}

func (t *tab) Close() {
	if t.closed {
		return
	}
	t.closed = true
	delete(t.a.tabs, t.id)
	t.a.main.push("tab-close", t.id)
	go t.opts.OnClosed() // it posts to the loop this runs on
}

func (t *tab) SetFullscreen(on bool) {
	if w := t.a.main.win; w != nil {
		w.SetFullscreen(on)
	}
}

func (t *tab) Rename(title string) {
	t.a.main.push("tab-title", map[string]any{"id": t.id, "title": title})
}

func (t *tab) Grow(int, int)          {}
func (t *tab) Eval(string)            {}
func (t *tab) EvalWithGesture(string) {}

// closeTabs ends every session. The main window hides when it is closed, and
// nobody should stay connected behind a window that can't be seen.
func (a *app) closeTabs() {
	for _, t := range a.tabs {
		t.Close()
	}
}

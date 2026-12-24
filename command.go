package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode/utf8"
)

// console runs the commands of a caller after this computer's owner agreed,
// one at a time, with this program's rights. Its methods are called from the
// app's loop, and so is out; post may be called from anywhere.
type console struct {
	dir  string
	out  func(text string)
	post func(func())
	next chan struct{} // the page took the last piece of output
	now  *running
}

type running struct {
	in   io.WriteCloser
	done chan struct{}
	stop func()
	once sync.Once
}

func newConsole(dir string, out func(string), post func(func())) *console {
	return &console{dir: dir, out: out, post: post, next: make(chan struct{}, 1)}
}

func (c *console) prompt() string { return c.dir + ">" }

var reFolder = regexp.MustCompile(`(?i)^(?:cd|chdir)(?:\s+/d)?(?:\s+([^&|<>]+)|([.\\/][^&|<>]*))$`)
var reDrive = regexp.MustCompile(`^[A-Za-z]:$`)

// run starts a command, or gives the text to the one that is waiting for it.
func (c *console) run(text string) error {
	if r := c.now; r != nil {
		c.out(text + "\n")
		go io.WriteString(r.in, text+lineEnd)
		return nil
	}
	if text == "" { // the window has just opened
		c.out(c.prompt())
		return nil
	}
	c.out(text + "\n")
	// Every command is its own process, so the folder is remembered here
	if to, ok := folderOf(text); ok {
		if err := c.enter(to); err != nil {
			c.out(err.Error() + "\n")
		}
		c.out("\n" + c.prompt())
		return nil
	}
	cmd, end, err := startCommand(c.dir, text)
	if err != nil {
		c.out(err.Error() + "\n\n" + c.prompt())
		return err
	}
	r := &running{in: cmd.in, done: make(chan struct{})}
	r.stop = func() { r.once.Do(func() { close(r.done); end(); cmd.from.Close() }) }
	c.now = r
	go func() {
		c.pass(cmd.from, r.done)
		c.post(func() {
			cmd.in.Close()
			cmd.release()
			if c.now == r {
				c.now = nil
				c.out("\n" + c.prompt())
			}
		})
	}()
	return nil
}

func folderOf(text string) (string, bool) {
	if reDrive.MatchString(text) {
		return text + `\`, true
	}
	m := reFolder.FindStringSubmatch(text)
	if m == nil {
		return "", false
	}
	return strings.Trim(strings.TrimSpace(m[1]+m[2]), `"`), true
}

func (c *console) enter(to string) error {
	to = expandFolder(to)
	if !filepath.IsAbs(to) {
		to = filepath.Join(c.dir, to)
	}
	if i, err := os.Stat(to); err != nil || !i.IsDir() {
		return errors.New("لا يوجد مجلد بهذا الاسم: " + to)
	}
	c.dir = filepath.Clean(to)
	return nil
}

// pass hands the output on, waiting for the page each time so that endless
// output can't fill the memory.
func (c *console) pass(from io.Reader, done chan struct{}) {
	buf := make([]byte, 16<<10)
	kept := 0
	for {
		n, err := from.Read(buf[kept:])
		n += kept
		end := n
		if err == nil {
			end = wholeRunes(buf[:n])
		}
		if end > 0 {
			select {
			case <-c.next: // an old answer
			default:
			}
			text := string(buf[:end])
			c.post(func() { c.out(text) })
			select {
			case <-c.next:
			case <-done:
				return
			case <-time.After(20 * time.Second):
			}
		}
		kept = copy(buf, buf[end:n])
		if err != nil {
			return
		}
	}
}

// wholeRunes returns how much of b can be sent without cutting a letter in half.
func wholeRunes(b []byte) int {
	for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
		if utf8.RuneStart(b[i]) {
			if !utf8.FullRune(b[i:]) {
				return i
			}
			break
		}
	}
	return len(b)
}

func (c *console) took() {
	select {
	case c.next <- struct{}{}:
	default:
	}
}

// stop ends the running command and everything it started.
func (c *console) stop() {
	if c.now != nil {
		c.now.stop()
	}
}

type process struct {
	in      io.WriteCloser
	from    *io.PipeReader
	release func()
}

// begin starts cmd with one stream for all its output.
func begin(cmd *exec.Cmd) (*process, error) {
	in, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	from, to := io.Pipe()
	cmd.Stdout, cmd.Stderr = to, to
	// A program left open by the command doesn't keep the command waiting
	cmd.WaitDelay = time.Second
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	go func() { cmd.Wait(); to.Close() }()
	return &process{in, from, func() {}}, nil
}

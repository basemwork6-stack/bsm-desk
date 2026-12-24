module bsmdesk

go 1.27.5

require (
	github.com/atotto/clipboard v0.1.4
	github.com/coder/websocket v1.8.17
	github.com/wailsapp/go-webview2 v1.0.23
	golang.org/x/crypto v0.62.0
	golang.org/x/sys v0.51.0
)

require github.com/jchv/go-winloader v0.0.0-20210711035445-715c2860da7e // indirect

replace github.com/wailsapp/go-webview2 => ./webview2

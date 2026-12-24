#!/bin/sh
# Builds BSM-Desk.exe on any system. SERVER overrides the numbers server built into it.
set -e
: "${SERVER=wss://bsm-desk.bsmsoft8.workers.dev/}"
cd "$(dirname "$0")"
go run github.com/tc-hib/go-winres@v0.3.3 make --arch amd64
CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -trimpath -ldflags "-s -w -H windowsgui -X main.defaultServer=$SERVER" -o dist/BSM-Desk.exe .
ls -l dist

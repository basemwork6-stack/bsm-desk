package main

import (
	"bytes"
	"crypto/ed25519"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/binary"
	"encoding/pem"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"
)

// A licence says how many devices one computer may be connected to at the same
// time. It is a short signed text for one device number, checked without a server.
// Only the holder of the private key, the developer, can make one.

const (
	freeSessions  = 1 // without a licence
	licensePrefix = "BSM1-"
	ownerKeyFile  = "BSM-Desk-license.key" // looked for in Downloads, then kept sealed in the settings
)

// Licences are switched off for now: every device may open as many as it likes.
// "on" brings them back, with the codes and the key that were in use before.
var licensing = "off"

// The public half of the developer's key. Tests are built with another one.
var licensePub = "rWFUI7LK5RYP+4ZTfdOIjsHITU+o8tvZOxdMtffyrwQ="

// The developer's own devices, as hashes of their numbers, have no limit.
var ownDevices = []string{
	"clTo2Ile7PUN+YOis9Q7kfuH3ovMu40+S7UnouShnUo=",
	"GVasjA0Y/5gPWns8pVxD2oxBhZPywvcjtfe0cfBZ96E=",
}

type issued struct {
	Name     string `json:"name"`
	ID       string `json:"id"`
	Sessions int    `json:"sessions"` // 0 is no limit
	Code     string `json:"code"`
	Date     string `json:"date"`
}

func licenseBody(id string, sessions int) []byte {
	n, _ := strconv.Atoi(id)
	b := []byte{1}
	b = binary.BigEndian.AppendUint32(b, uint32(n))
	return binary.BigEndian.AppendUint16(b, uint16(sessions))
}

func makeLicense(key ed25519.PrivateKey, id string, sessions int) string {
	b := licenseBody(id, sessions)
	return licensePrefix + base64.RawURLEncoding.EncodeToString(append(b, ed25519.Sign(key, b)...))
}

// readLicense returns the number of sessions a licence gives to this device.
func readLicense(code, id string) (sessions int, problem string) {
	code = strings.Join(strings.Fields(code), "")
	raw, err := base64.RawURLEncoding.DecodeString(strings.TrimPrefix(code, licensePrefix))
	pub, _ := base64.StdEncoding.DecodeString(licensePub)
	if err != nil || len(raw) != 7+ed25519.SignatureSize || len(pub) != ed25519.PublicKeySize || !ed25519.Verify(pub, raw[:7], raw[7:]) {
		return 0, "رمز الترخيص غير صحيح. انسخه كاملًا كما وصلك"
	}
	sessions = int(binary.BigEndian.Uint16(raw[5:7]))
	if !bytes.Equal(raw[:7], licenseBody(id, sessions)) {
		return 0, "هذا الترخيص لجهاز آخر. اطلب ترخيصًا لرقم هذا الجهاز"
	}
	return sessions, ""
}

func parseOwnerKey(data []byte) ed25519.PrivateKey {
	block, _ := pem.Decode(data)
	if block == nil {
		return nil
	}
	k, err := x509.ParsePKCS8PrivateKey(block.Bytes)
	key, ok := k.(ed25519.PrivateKey)
	if err != nil || !ok || base64.StdEncoding.EncodeToString(key.Public().(ed25519.PublicKey)) != licensePub {
		return nil
	}
	return key
}

func (a *app) loadOwnerKey() {
	if sealed, err := b64.DecodeString(a.set.OwnerKey); err == nil && len(sealed) > 0 {
		if raw, err := unseal(sealed); err == nil {
			a.ownerKey = parseOwnerKey(raw)
		}
	}
	if a.ownerKey != nil {
		return
	}
	data, err := os.ReadFile(filepath.Join(a.downloads, ownerKeyFile))
	if err != nil {
		return
	}
	if a.ownerKey = parseOwnerKey(data); a.ownerKey != nil {
		if sealed, err := seal(data); err == nil {
			a.set.OwnerKey = b64.EncodeToString(sealed)
			a.set.save()
		}
	}
}

// maxSessions is how many devices may be open at once; 0 is no limit.
func (a *app) maxSessions() int {
	if licensing != "on" {
		return 0
	}
	h := sha256.Sum256([]byte("bsm-desk own " + a.id))
	if a.ownerKey != nil || slices.Contains(ownDevices, b64.EncodeToString(h[:])) {
		return 0
	}
	if a.set.License != "" {
		if n, problem := readLicense(a.set.License, a.id); problem == "" {
			return n
		}
	}
	return freeSessions
}

func limitText(n int) string {
	if n == 1 {
		return "نسختك تسمح بجلسة واحدة في الوقت نفسه. أغلق الجلسة المفتوحة، أو فعّل ترخيصًا من الإعدادات"
	}
	return "بلغت حد ترخيصك، وعدد الجلسات المسموح في الوقت نفسه: " + strconv.Itoa(n) + ". أغلق جلسة مفتوحة أو اطلب ترخيصًا أكبر"
}

// full tells whether one more device than those already open would pass the limit.
func (a *app) full(peerID string) bool {
	n := 0
	for s := range a.views {
		if s.peerID != peerID && s.link != nil && !s.link.isClosed() {
			n++
		}
	}
	limit := a.maxSessions()
	return limit > 0 && n >= limit
}

func (a *app) licenseState() map[string]any {
	if licensing != "on" {
		return map[string]any{"off": true}
	}
	m := map[string]any{"max": a.maxSessions(), "licensed": a.set.License != "", "owner": a.ownerKey != nil}
	if a.ownerKey != nil {
		m["issued"] = a.set.Issued
	}
	return m
}

func (a *app) issue(name, id string, sessions int) (code, problem string) {
	switch {
	case a.ownerKey == nil:
		return "", "إصدار التراخيص متاح على جهاز المبرمج فقط"
	case !reID.MatchString(id):
		return "", "رقم جهاز العميل مكوّن من 9 أرقام"
	case sessions < 0 || sessions > 1000:
		return "", "اكتب عدد الجلسات من 1 إلى 1000"
	}
	code = makeLicense(a.ownerKey, id, sessions)
	list := []issued{{Name: clip(strings.TrimSpace(name), 60), ID: id, Sessions: sessions, Code: code, Date: time.Now().Format("2006-01-02")}}
	for _, l := range a.set.Issued {
		if l.ID != id {
			list = append(list, l)
		}
	}
	a.set.Issued = list
	a.set.save()
	a.refresh()
	return code, ""
}

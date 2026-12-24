package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"strconv"
	"strings"
	"sync"

	"golang.org/x/crypto/scrypt"
)

var b64 = base64.StdEncoding

func randomHex(n int) string {
	b := make([]byte, n)
	rand.Read(b)
	return hex.EncodeToString(b)
}

// The device number is a slow hash of the device's public key, so a number
// proves which key belongs to it: nobody can answer for a number they don't own
// without a very long brute-force search.
var idCache sync.Map

func deriveID(pub string) (string, error) {
	if id, ok := idCache.Load(pub); ok {
		return id.(string), nil
	}
	raw, err := b64.DecodeString(pub)
	if err != nil || len(raw) != 32 {
		return "", errors.New("bad key")
	}
	h, err := scrypt.Key(raw, []byte("bsmdesk-id-v2"), 16384, 8, 1, 16)
	if err != nil {
		return "", err
	}
	id := strconv.FormatUint(binary.BigEndian.Uint64(h)%900000000+100000000, 10)
	idCache.Store(pub, id)
	return id, nil
}

type keyPair struct {
	priv *ecdh.PrivateKey
	pub  string
}

func newKeyPair(raw []byte) (*keyPair, error) {
	var priv *ecdh.PrivateKey
	var err error
	if raw == nil {
		priv, err = ecdh.X25519().GenerateKey(rand.Reader)
	} else {
		priv, err = ecdh.X25519().NewPrivateKey(raw)
	}
	if err != nil {
		return nil, err
	}
	return &keyPair{priv, b64.EncodeToString(priv.PublicKey().Bytes())}, nil
}

// sessionKeys returns one key per direction: caller to callee, callee to caller.
func (k *keyPair) sessionKeys(peerPub, na, nb, info string) (cipher.AEAD, cipher.AEAD, error) {
	raw, err := b64.DecodeString(peerPub)
	if err != nil {
		return nil, nil, err
	}
	pub, err := ecdh.X25519().NewPublicKey(raw)
	if err != nil {
		return nil, nil, err
	}
	secret, err := k.priv.ECDH(pub)
	if err != nil {
		return nil, nil, err
	}
	okm, err := hkdf.Key(sha256.New, secret, []byte(na+nb), "bsmdesk2|"+info, 64)
	if err != nil {
		return nil, nil, err
	}
	aead := func(key []byte) cipher.AEAD {
		block, _ := aes.NewCipher(key)
		g, _ := cipher.NewGCM(block)
		return g
	}
	return aead(okm[:32]), aead(okm[32:]), nil
}

func hashPassword(pw string) string {
	salt := make([]byte, 16)
	rand.Read(salt)
	h, _ := scrypt.Key([]byte(pw), salt, 16384, 8, 1, 32)
	return b64.EncodeToString(salt) + ":" + b64.EncodeToString(h)
}

func checkPassword(pw, stored string) bool {
	s, h, _ := strings.Cut(stored, ":")
	salt, _ := b64.DecodeString(s)
	want, _ := b64.DecodeString(h)
	if len(want) != 32 {
		return false
	}
	got, err := scrypt.Key([]byte(pw), salt, 16384, 8, 1, 32)
	return err == nil && subtle.ConstantTimeCompare(got, want) == 1
}

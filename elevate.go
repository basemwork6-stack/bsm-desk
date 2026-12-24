package main

import (
	"encoding/json"
	"log"
	"time"
)

// resume lets the session go on after the program starts again as
// administrator: the new copy accepts this one visitor once, with the same
// permissions. It only works for the device number named in it.
type resume struct {
	Peer  string
	Token string
	Perms perms
}

func (r resume) String() string {
	raw, _ := json.Marshal(r)
	return b64.EncodeToString(raw)
}

func (a *app) resume(s string) {
	var r resume
	raw, err := b64.DecodeString(s)
	if err != nil || json.Unmarshal(raw, &r) != nil || len(r.Token) != 48 || !reID.MatchString(r.Peer) {
		return
	}
	a.grants[r.Token] = grant{peerID: r.Peer, until: time.Now().Add(90 * time.Second), perms: &r.Perms}
}

// askElevation has Windows ask at this computer whether the program may run as
// administrator. Only the person here can answer that.
func (a *app) askElevation(s *session) (any, error) {
	if a.incoming != s || !s.accepted || !s.perms.Control || s.elevate || elevated() {
		return nil, errNotAllowed
	}
	s.elevate = true
	r := resume{s.peerID, randomHex(24), s.perms}
	log.Print("administrator rights asked for by ", s.peerID)
	go func() {
		err := startElevated(r.String()) // returns after the answer
		log.Print("administrator rights: ", err)
		a.post(func() {
			s.elevate = false
			if err != nil {
				s.push("elevate-no", nil)
			}
		})
	}()
	return r.Token, nil
}

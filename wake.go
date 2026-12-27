package main

import (
	"bytes"
	"net"
	"slices"
	"strings"
	"time"
)

// A sleeping computer can't answer, so there are two ways around it: this one
// can stay awake while the program runs, and one that slept can be woken by a
// "magic packet" on its own network, if its network card is set up for that.

// adapters are this computer's network cards, for others to wake it with.
func adapters() []string {
	list := []string{}
	ifs, _ := net.Interfaces()
	for _, i := range ifs {
		name := strings.ToLower(i.Name)
		if i.Flags&net.FlagUp == 0 || i.Flags&net.FlagLoopback != 0 || len(i.HardwareAddr) != 6 || len(list) == 4 {
			continue
		}
		if strings.Contains(name, "vethernet") || strings.Contains(name, "virtual") || strings.Contains(name, "vmware") || strings.Contains(name, "bluetooth") {
			continue
		}
		list = append(list, i.HardwareAddr.String())
	}
	return list
}

func magicPacket(mac string) []byte {
	hw, err := net.ParseMAC(mac)
	if err != nil || len(hw) != 6 {
		return nil
	}
	return append(bytes.Repeat([]byte{0xff}, 6), bytes.Repeat(hw, 16)...)
}

func wake(macs []string) {
	c, err := net.ListenUDP("udp4", nil)
	if err != nil {
		return
	}
	defer c.Close()
	for range 3 {
		for _, m := range macs {
			if p := magicPacket(m); p != nil {
				for _, to := range broadcastAddrs() {
					c.WriteToUDP(p, &net.UDPAddr{IP: to.IP, Port: 9})
				}
			}
		}
		time.Sleep(150 * time.Millisecond)
	}
}

func (a *app) macsOf(peerID string) []string {
	for _, r := range a.set.Recents {
		if r.ID == peerID {
			return r.MACs
		}
	}
	return nil
}

// updateAwake keeps the computer from sleeping by itself while it should be
// reachable, and its screen on while someone is looking at it.
func (a *app) updateAwake() {
	in := a.connected()
	watched := len(in) > 0
	if phone { // here it is the screen of the one who looks that must stay on
		for s := range a.views {
			watched = watched || s.visit != nil
		}
		stayAwake(watched, watched)
		return
	}
	stayAwake(a.set.KeepAwake || watched, slices.ContainsFunc(in, func(s *session) bool { return s.mode == "control" }))
}

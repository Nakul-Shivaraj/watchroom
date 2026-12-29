package main

import (
	"strings"
	"testing"
	"time"
)

func TestSignalsGoOnlyToTheirTarget(t *testing.T) {
	ts := startServer(t)
	a := mustDial(t, ts, token("r1", "u:a", "A", true))
	a.expect("welcome")
	b := mustDial(t, ts, token("r1", "g:b", "B", false))
	b.expect("welcome")
	c := mustDial(t, ts, token("r1", "g:c", "C", false))
	c.expect("welcome")

	// A realistic-size offer (WebRTC session descriptions are a few KB)
	sdp := strings.Repeat("a=candidate:1 1 udp 2122260223 192.168.1.5 54321 typ host\\r\\n", 100)
	a.send(map[string]any{"type": "signal", "to": "g:b", "data": map[string]any{"description": map[string]any{"type": "offer", "sdp": sdp}}})
	got := b.expect("signal")
	if got["from"] != "u:a" {
		t.Fatalf("wrong sender: %v", got["from"])
	}
	desc := got["data"].(map[string]any)["description"].(map[string]any)
	if desc["type"] != "offer" || len(desc["sdp"].(string)) < 5000 {
		t.Fatal("offer didn't arrive intact")
	}
	// C must not see it
	select {
	case m := <-c.msgs:
		if m["type"] == "signal" {
			t.Fatal("signal leaked to someone else")
		}
	case <-time.After(200 * time.Millisecond):
	}
}

func TestSignalToSomeoneNotInTheRoom(t *testing.T) {
	ts := startServer(t)
	a := mustDial(t, ts, token("r1", "u:a", "A", true))
	a.expect("welcome")
	other := mustDial(t, ts, token("r2", "g:x", "X", false)) // a different room
	other.expect("welcome")

	a.send(map[string]any{"type": "signal", "to": "g:x", "data": map[string]any{"x": 1}})
	a.expect("error")
	a.send(map[string]any{"type": "signal", "to": "u:a", "data": map[string]any{"x": 1}}) // to myself
	a.expect("error")
}

func TestVoiceStateIsShared(t *testing.T) {
	ts := startServer(t)
	a := mustDial(t, ts, token("r1", "u:a", "A", true))
	a.expect("welcome")
	b := mustDial(t, ts, token("r1", "g:b", "B", false))
	b.expect("welcome")

	on, muted := true, true
	a.send(map[string]any{"type": "voice", "on": on})
	b.expectRoom(func(m map[string]any) bool {
		for _, x := range m["members"].([]any) {
			p := x.(map[string]any)
			if p["uid"] == "u:a" && p["inVoice"] == true && p["muted"] == false {
				return true
			}
		}
		return false
	})
	a.send(map[string]any{"type": "voice", "muted": muted})
	b.expectRoom(func(m map[string]any) bool {
		for _, x := range m["members"].([]any) {
			if p := x.(map[string]any); p["uid"] == "u:a" && p["muted"] == true {
				return true
			}
		}
		return false
	})

	// Disconnecting takes you out of voice
	a.conn.CloseNow()
	b.expectRoom(func(m map[string]any) bool {
		for _, x := range m["members"].([]any) {
			if p := x.(map[string]any); p["uid"] == "u:a" {
				return false
			}
		}
		return true
	})
}

func TestReactions(t *testing.T) {
	ts := startServer(t)
	a := mustDial(t, ts, token("r1", "u:a", "A", true))
	a.expect("welcome")
	b := mustDial(t, ts, token("r1", "g:b", "B", false))
	b.expect("welcome")

	a.send(map[string]any{"type": "reaction", "emoji": "🔥"})
	r := b.expect("reaction")
	if r["emoji"] != "🔥" || r["name"] != "A" {
		t.Fatalf("bad reaction: %v", r)
	}
	a.send(map[string]any{"type": "reaction", "emoji": "<script>"})
	a.expect("error")

	// Spamming: only the burst gets through
	for i := 0; i < 30; i++ {
		a.send(map[string]any{"type": "reaction", "emoji": "😂"})
	}
	got := 0
	deadline := time.After(500 * time.Millisecond)
loop:
	for {
		select {
		case m := <-b.msgs:
			if m["type"] == "reaction" {
				got++
			}
		case <-deadline:
			break loop
		}
	}
	if got > 8 {
		t.Fatalf("%d of 30 spammed reactions got through", got)
	}
}

func TestBurstOfVoiceSetupMessagesIsAllowed(t *testing.T) {
	ts := startServer(t)
	a := mustDial(t, ts, token("r1", "u:a", "A", true))
	a.expect("welcome")
	b := mustDial(t, ts, token("r1", "g:b", "B", false))
	b.expect("welcome")
	// Connecting to 4 people can mean ~60 network candidates at once
	for i := 0; i < 60; i++ {
		a.send(map[string]any{"type": "signal", "to": "g:b", "data": map[string]any{"candidate": i}})
	}
	for i := 0; i < 60; i++ {
		b.expect("signal")
	}
}

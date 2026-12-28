package main

// Run with: go test ./...
// Each test starts a real server in memory and connects pretend browsers to it.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
)

var testSecret = []byte("test-secret-that-is-long-enough-1234567890")

func token(room, uid, name string, creator bool) string {
	return MakeToken(Claims{Room: room, Video: "vid1", Name: name, UID: uid, Creator: creator,
		Exp: time.Now().Add(time.Hour).Unix()}, testSecret)
}

func startServer(t *testing.T) *httptest.Server {
	return startServerWithGrace(t, DefaultGrace)
}

func startServerWithGrace(t *testing.T, grace time.Duration) *httptest.Server {
	t.Helper()
	s := &Server{hub: NewHub(grace), secret: testSecret, originPatterns: []string{"localhost:4000"}}
	ts := httptest.NewServer(s.routes())
	t.Cleanup(ts.Close)
	return ts
}

// A pretend browser
type browser struct {
	t    *testing.T
	conn *websocket.Conn
	msgs chan map[string]any
}

func dial(t *testing.T, ts *httptest.Server, tok string) (*browser, error) {
	t.Helper()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws?token=" + tok
	conn, _, err := websocket.Dial(context.Background(), url, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {"http://localhost:4000"}},
	})
	if err != nil {
		return nil, err
	}
	b := &browser{t: t, conn: conn, msgs: make(chan map[string]any, 100)}
	go func() {
		for {
			_, data, err := conn.Read(context.Background())
			if err != nil {
				close(b.msgs)
				return
			}
			var m map[string]any
			json.Unmarshal(data, &m)
			b.msgs <- m
		}
	}()
	t.Cleanup(func() { conn.CloseNow() })
	return b, nil
}

func mustDial(t *testing.T, ts *httptest.Server, tok string) *browser {
	t.Helper()
	b, err := dial(t, ts, tok)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	return b
}

func (b *browser) send(msg map[string]any) {
	data, _ := json.Marshal(msg)
	if err := b.conn.Write(context.Background(), websocket.MessageText, data); err != nil {
		b.t.Fatalf("write: %v", err)
	}
}

// Wait for the next message of a type (skipping others)
func (b *browser) expect(typ string) map[string]any {
	b.t.Helper()
	timeout := time.After(3 * time.Second)
	for {
		select {
		case m, ok := <-b.msgs:
			if !ok {
				b.t.Fatalf("connection closed while waiting for %q", typ)
			}
			if m["type"] == typ {
				return m
			}
		case <-timeout:
			b.t.Fatalf("no %q message", typ)
		}
	}
}

// Wait for a "room" message that matches a condition
func (b *browser) expectRoom(cond func(m map[string]any) bool) map[string]any {
	b.t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if m := b.expect("room"); cond(m) {
			return m
		}
	}
	b.t.Fatal("room never reached the expected state")
	return nil
}

func memberCount(m map[string]any) int { return len(m["members"].([]any)) }

func TestToken(t *testing.T) {
	now := time.Now()
	good := token("r1", "u:1", "Nakul", true)
	if c, err := VerifyToken(good, testSecret, now); err != nil || c.Name != "Nakul" || !c.Creator {
		t.Fatalf("good token rejected: %v", err)
	}
	if _, err := VerifyToken(good, []byte("some-other-secret-that-is-long-enough"), now); err == nil {
		t.Fatal("token accepted with the wrong secret")
	}
	if _, err := VerifyToken(good+"x", testSecret, now); err == nil {
		t.Fatal("tampered token accepted")
	}
	// Change the payload (make myself the creator) but keep the old signature
	payload, sig, _ := strings.Cut(token("r1", "g:2", "Guest", false), ".")
	forged := MakeToken(Claims{Room: "r1", Video: "vid1", Name: "Guest", UID: "g:2", Creator: true, Exp: now.Add(time.Hour).Unix()}, testSecret)
	forgedPayload, _, _ := strings.Cut(forged, ".")
	if _, err := VerifyToken(forgedPayload+"."+sig, testSecret, now); err == nil || payload == forgedPayload {
		t.Fatal("forged token accepted")
	}
	if _, err := VerifyToken(good, testSecret, now.Add(2*time.Hour)); err == nil {
		t.Fatal("expired token accepted")
	}
	long := MakeToken(Claims{Room: "r", Video: "v", Name: strings.Repeat("a", 31), UID: "g:1", Exp: now.Add(time.Hour).Unix()}, testSecret)
	if _, err := VerifyToken(long, testSecret, now); err == nil {
		t.Fatal("31-character name accepted")
	}
}

func TestRejectsBadPassAndOtherWebsites(t *testing.T) {
	ts := startServer(t)
	if _, err := dial(t, ts, "nonsense"); err == nil {
		t.Fatal("connected without a valid pass")
	}
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws?token=" + token("r1", "u:1", "A", true)
	_, _, err := websocket.Dial(context.Background(), url, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {"https://evil.example"}},
	})
	if err == nil {
		t.Fatal("connected from another website")
	}
}

func TestHostControlsAndEveryoneGetsTheState(t *testing.T) {
	ts := startServer(t)
	host := mustDial(t, ts, token("r1", "u:1", "Host", true))
	if !host.expect("welcome")["you"].(map[string]any)["isHost"].(bool) {
		t.Fatal("creator is not host")
	}
	guest := mustDial(t, ts, token("r1", "g:2", "Guest", false))
	guest.expect("welcome")

	// Guest can't control in host mode
	guest.send(map[string]any{"type": "play", "position": 5.0})
	if !strings.Contains(guest.expect("error")["message"].(string), "Only the host") {
		t.Fatal("guest was allowed to play")
	}

	// Host plays: both get the same state
	host.send(map[string]any{"type": "play", "position": 12.5})
	for _, b := range []*browser{host, guest} {
		st := b.expect("state")["state"].(map[string]any)
		if st["playing"] != true || st["position"] != 12.5 || st["version"] != 1.0 {
			t.Fatalf("wrong state: %v", st)
		}
	}

	// Host gives control to everyone; now the guest can seek
	host.send(map[string]any{"type": "setControl", "mode": "all"})
	guest.expectRoom(func(m map[string]any) bool { return m["controlMode"] == "all" })
	guest.send(map[string]any{"type": "seek", "position": 30.0})
	if st := host.expect("state"); st["by"] != "Guest" || st["state"].(map[string]any)["position"] != 30.0 {
		t.Fatalf("guest seek didn't reach the host: %v", st)
	}

	// Guest can't change the control mode
	guest.send(map[string]any{"type": "setControl", "mode": "host"})
	guest.expect("error")
}

func TestLateJoinerGetsWhereThePlaybackIsNow(t *testing.T) {
	ts := startServer(t)
	host := mustDial(t, ts, token("r1", "u:1", "Host", true))
	host.expect("welcome")
	host.send(map[string]any{"type": "play", "position": 10.0})
	host.expect("state")

	time.Sleep(300 * time.Millisecond)
	late := mustDial(t, ts, token("r1", "g:2", "Late", false))
	w := late.expect("welcome")
	st := w["state"].(map[string]any)
	ps := PlayState{Playing: st["playing"].(bool), Position: st["position"].(float64), UpdatedAt: int64(st["updatedAt"].(float64))}
	now := ps.PositionAt(int64(w["serverTime"].(float64)))
	if now < 10.25 || now > 10.5 {
		t.Fatalf("late joiner would start at %.3f, expected about 10.3", now)
	}
}

func TestHostLeavingHandsOverAfterGrace(t *testing.T) {
	ts := startServerWithGrace(t, 200*time.Millisecond)
	host := mustDial(t, ts, token("r1", "u:1", "Host", true))
	host.expect("welcome")
	second := mustDial(t, ts, token("r1", "g:2", "Second", false))
	second.expect("welcome")
	third := mustDial(t, ts, token("r1", "g:3", "Third", false))
	third.expect("welcome")

	host.conn.Close(websocket.StatusNormalClosure, "")
	// After the grace period, host goes to whoever joined first (Second)
	m := third.expectRoom(func(m map[string]any) bool { return m["hostUid"] == "g:2" })
	if memberCount(m) != 2 {
		t.Fatalf("expected 2 people left, got %d", memberCount(m))
	}

	// The creator comes back and gets host back
	back := mustDial(t, ts, token("r1", "u:1", "Host", true))
	if !back.expect("welcome")["you"].(map[string]any)["isHost"].(bool) {
		t.Fatal("creator didn't get host back")
	}
}

func TestQuickReconnectKeepsHost(t *testing.T) {
	ts := startServer(t) // normal 10 s grace
	host := mustDial(t, ts, token("r1", "u:1", "Host", false))
	host.expect("welcome")
	guest := mustDial(t, ts, token("r1", "g:2", "Guest", false))
	guest.expect("welcome")

	host.conn.Close(websocket.StatusNormalClosure, "")
	time.Sleep(100 * time.Millisecond)
	again := mustDial(t, ts, token("r1", "u:1", "Host", false)) // not the creator, but still host
	if !again.expect("welcome")["you"].(map[string]any)["isHost"].(bool) {
		t.Fatal("host lost host after a quick reconnect")
	}
}

func TestSamePersonTwiceReplacesTheOldConnection(t *testing.T) {
	ts := startServer(t)
	first := mustDial(t, ts, token("r1", "u:1", "Me", true))
	first.expect("welcome")
	second := mustDial(t, ts, token("r1", "u:1", "Me", true))
	second.expect("welcome")

	// The first connection gets closed (its message channel closes)
	deadline := time.After(2 * time.Second)
	for open := true; open; {
		select {
		case _, open = <-first.msgs:
		case <-deadline:
			t.Fatal("old connection wasn't closed")
		}
	}
	// And the room still has just one of me
	second.expectRoom(func(m map[string]any) bool { return memberCount(m) == 1 })
}

func TestRoomIsLimitedToFive(t *testing.T) {
	ts := startServer(t)
	for i := 1; i <= 5; i++ {
		mustDial(t, ts, token("r1", "g:"+string(rune('0'+i)), "P", false)).expect("welcome")
	}
	sixth := mustDial(t, ts, token("r1", "g:9", "Sixth", false))
	select {
	case m, ok := <-sixth.msgs:
		if ok {
			t.Fatalf("6th person got in: %v", m)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("6th person wasn't turned away")
	}
}

func TestPingPongForClockSync(t *testing.T) {
	ts := startServer(t)
	b := mustDial(t, ts, token("r1", "u:1", "A", true))
	b.expect("welcome")
	before := float64(nowMs())
	b.send(map[string]any{"type": "ping", "id": 7, "t0": 123.0})
	p := b.expect("pong")
	if p["id"] != 7.0 || p["t0"] != 123.0 || p["t1"].(float64) < before || p["t2"].(float64) < p["t1"].(float64) {
		t.Fatalf("bad pong: %v", p)
	}
}

func TestMakeHostAndBadInput(t *testing.T) {
	ts := startServer(t)
	host := mustDial(t, ts, token("r1", "u:1", "Host", true))
	host.expect("welcome")
	guest := mustDial(t, ts, token("r1", "g:2", "Guest", false))
	guest.expect("welcome")

	host.send(map[string]any{"type": "play"}) // no position
	host.expect("error")
	host.send(map[string]any{"type": "dance"})
	host.expect("error")

	host.send(map[string]any{"type": "makeHost", "uid": "g:2"})
	guest.expectRoom(func(m map[string]any) bool { return m["hostUid"] == "g:2" })
	host.send(map[string]any{"type": "pause", "position": 1.0})
	host.expect("error") // old host can't control any more
}

func TestFloodingIsLimited(t *testing.T) {
	ts := startServer(t)
	b := mustDial(t, ts, token("r1", "u:1", "A", true))
	b.expect("welcome")
	for i := 0; i < 80; i++ {
		b.send(map[string]any{"type": "seek", "position": float64(i)})
	}
	for {
		if m := b.expect("error"); strings.Contains(m["message"].(string), "Slow down") {
			return
		}
	}
}

func TestPositionsAreClamped(t *testing.T) {
	ts := startServer(t)
	b := mustDial(t, ts, token("r1", "u:1", "A", true))
	b.expect("welcome")
	b.send(map[string]any{"type": "seek", "position": -50.0})
	if p := b.expect("state")["state"].(map[string]any)["position"]; p != 0.0 {
		t.Fatalf("negative position not clamped: %v", p)
	}
}

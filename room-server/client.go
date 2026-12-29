package main

// One browser connection. Each connection gets two goroutines (Go's lightweight
// threads): one reads messages from the browser, one writes messages to it.
// Other code never writes to the socket directly; it puts messages on the `out`
// channel (a queue), and the writer goroutine sends them in order.

import (
	"context"
	"encoding/json"
	"log"
	"net/http"
	"sync"
	"time"

	"github.com/coder/websocket"
)

type Client struct {
	claims        Claims
	reactionLimit limiter // at most 3 reactions a second (bursts of 6)
	out           chan []byte
	closeOnce     sync.Once
	done          chan struct{}
	closeCode     websocket.StatusCode
	closeWhy      string
}

func newClient(claims Claims) *Client {
	return &Client{
		claims: claims, out: make(chan []byte, 256), done: make(chan struct{}),
		reactionLimit: limiter{tokens: 6, last: time.Now(), rate: 3, burst: 6},
	}
}

// send queues a message without ever blocking. If the browser is so slow that
// 256 messages are waiting, it's dropped; it will reconnect and catch up.
func (c *Client) send(msg []byte) {
	select {
	case c.out <- msg:
	case <-c.done:
	default:
		c.closeWith(websocket.StatusPolicyViolation, "too slow")
	}
}

func (c *Client) closeWith(code websocket.StatusCode, why string) {
	c.closeOnce.Do(func() {
		c.closeCode, c.closeWhy = code, why
		close(c.done)
	})
}

// A simple rate limit ("token bucket"): `rate` messages a second, bursts up to `burst`
type limiter struct {
	tokens      float64
	last        time.Time
	rate, burst float64
}

func (l *limiter) allow(now time.Time) bool {
	l.tokens = min(l.burst, l.tokens+now.Sub(l.last).Seconds()*l.rate)
	l.last = now
	if l.tokens < 1 {
		return false
	}
	l.tokens--
	return true
}

type Server struct {
	hub            *Hub
	secret         []byte
	originPatterns []string
}

// GET /ws?token=...  -> check the pass, upgrade to a WebSocket, join the room
func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	claims, err := VerifyToken(r.URL.Query().Get("token"), s.secret, time.Now())
	if err != nil {
		http.Error(w, err.Error(), http.StatusUnauthorized)
		return
	}
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		OriginPatterns: s.originPatterns, // only our website may connect
	})
	if err != nil {
		return // Accept already sent the error response
	}
	conn.SetReadLimit(16 * 1024) // voice setup messages (SDP) can be a few KB; refuse anything bigger

	c := newClient(claims)
	room, ok := s.hub.Join(c, claims)
	if !ok {
		conn.Close(4003, "room is full (5 people max)")
		return
	}
	log.Printf("join room=%s uid=%s", claims.Room, claims.UID)

	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()
	go c.writeLoop(ctx, conn)

	// Normal messages: 20 a second. Voice setup sends bursts of small messages when
	// connecting to several people at once, so it gets its own, bigger allowance.
	lim := limiter{tokens: 40, last: time.Now(), rate: 20, burst: 40}
	signalLim := limiter{tokens: 200, last: time.Now(), rate: 100, burst: 200}
	var lastWarned time.Time
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			break
		}
		received := nowMs()
		var in Incoming
		parseErr := json.Unmarshal(data, &in)

		// Voice setup ("signal") has its own, bigger allowance; everything else, bad JSON included, uses the normal one
		limit := &lim
		if parseErr == nil && in.Type == "signal" {
			limit = &signalLim
		}
		if now := time.Now(); !limit.allow(now) {
			if now.Sub(lastWarned) > time.Second { // warn at most once a second
				c.sendError("Slow down: too many messages.")
				lastWarned = now
			}
			continue
		}
		if parseErr != nil {
			c.sendError("Messages must be JSON.")
			continue
		}
		if msg := room.Handle(c, in, received); msg != "" {
			c.sendError(msg)
		}
	}

	room.Leave(c)
	c.closeWith(websocket.StatusNormalClosure, "")
	log.Printf("leave room=%s uid=%s", claims.Room, claims.UID)
}

func (c *Client) sendError(msg string) {
	data, _ := json.Marshal(map[string]string{"type": "error", "message": msg})
	c.send(data)
}

func (c *Client) writeLoop(ctx context.Context, conn *websocket.Conn) {
	for {
		select {
		case msg := <-c.out:
			wctx, cancel := context.WithTimeout(ctx, 5*time.Second)
			err := conn.Write(wctx, websocket.MessageText, msg)
			cancel()
			if err != nil {
				conn.CloseNow()
				return
			}
		case <-c.done:
			conn.Close(c.closeCode, c.closeWhy)
			return
		case <-ctx.Done():
			return
		}
	}
}

package main

// A room: who's in it, who's host, and the playback state everyone follows.
// The server is the source of truth. Clients send requests ("play at 12.3s");
// the server updates the state and sends it to everyone.

import (
	"encoding/json"
	"math"
	"sort"
	"sync"
	"time"
)

// A disconnected person gets this long to come back before being removed
// (and, if they were host, before host is handed over)
const DefaultGrace = 10 * time.Second

const (
	MaxMembers = 5 // rooms are for 2 to 5 people

	EmptyRoomTTL = 30 * time.Minute // empty rooms are forgotten after this
	MaxPosition  = 10 * 60 * 1.5    // seconds; videos are at most 10 minutes
)

// PlayState is the shared playback state. Position is where the video was at
// UpdatedAt (server time). If Playing, the expected position now is
// Position + (now - UpdatedAt). Clients do that math with their clock offset.
type PlayState struct {
	VideoID   string  `json:"videoId"`
	Playing   bool    `json:"playing"`
	Position  float64 `json:"position"`  // seconds
	UpdatedAt int64   `json:"updatedAt"` // server time, ms since 1970
	Version   int64   `json:"version"`   // goes up by 1 on every change
}

// Expected position at server time `atMs`
func (s PlayState) PositionAt(atMs int64) float64 {
	if !s.Playing {
		return s.Position
	}
	return s.Position + float64(atMs-s.UpdatedAt)/1000
}

type Member struct {
	UID        string
	Name       string
	Creator    bool
	InVoice    bool // joined the voice chat
	Muted      bool
	JoinedAt   time.Time
	client     *Client // nil while disconnected
	leaveTimer *time.Timer
}

type Room struct {
	ID          string
	mu          sync.Mutex // only one goroutine changes the room at a time
	state       PlayState
	members     map[string]*Member // by UID
	hostUID     string
	controlMode string // "host": only the host controls; "all": everyone does
	emptyTimer  *time.Timer
	hub         *Hub
}

type MemberInfo struct {
	UID     string `json:"uid"`
	Name    string `json:"name"`
	IsHost  bool   `json:"isHost"`
	InVoice bool   `json:"inVoice"`
	Muted   bool   `json:"muted"`
}

// Must be called with r.mu held (the "Locked" suffix is a reminder)
func (r *Room) infoLocked() map[string]any {
	list := []MemberInfo{}
	for _, m := range r.members {
		if m.client != nil {
			list = append(list, MemberInfo{UID: m.UID, Name: m.Name, IsHost: m.UID == r.hostUID, InVoice: m.InVoice, Muted: m.Muted})
		}
	}
	sort.Slice(list, func(i, j int) bool { return r.members[list[i].UID].JoinedAt.Before(r.members[list[j].UID].JoinedAt) })
	return map[string]any{"type": "room", "hostUid": r.hostUID, "controlMode": r.controlMode, "members": list}
}

func (r *Room) connectedLocked() int {
	n := 0
	for _, m := range r.members {
		if m.client != nil {
			n++
		}
	}
	return n
}

func (r *Room) broadcastLocked(msg any) {
	data, _ := json.Marshal(msg)
	for _, m := range r.members {
		if m.client != nil {
			m.client.send(data)
		}
	}
}

// Join adds (or reconnects) someone. Returns false if the room is full.
func (r *Room) Join(c *Client, claims Claims) bool {
	r.mu.Lock()
	defer r.mu.Unlock()

	m := r.members[claims.UID]
	if m == nil && r.connectedLocked() >= MaxMembers {
		return false
	}
	if r.emptyTimer != nil {
		r.emptyTimer.Stop()
		r.emptyTimer = nil
	}
	if m == nil {
		m = &Member{UID: claims.UID, JoinedAt: time.Now()}
		r.members[claims.UID] = m
	}
	if m.leaveTimer != nil { // came back in time: cancel their removal
		m.leaveTimer.Stop()
		m.leaveTimer = nil
	}
	if m.client != nil { // same person, new tab or reconnect: the old connection is replaced
		m.client.closeWith(4001, "opened somewhere else")
	}
	m.client = c
	m.Name = claims.Name
	m.Creator = claims.Creator

	// The room's creator always gets host back; otherwise the first person in is host
	if claims.Creator || r.hostUID == "" || r.members[r.hostUID] == nil {
		r.hostUID = claims.UID
	}

	welcome, _ := json.Marshal(map[string]any{
		"type": "welcome", "you": MemberInfo{UID: m.UID, Name: m.Name, IsHost: r.hostUID == m.UID},
		"state": r.state, "serverTime": nowMs(),
	})
	c.send(welcome)
	r.broadcastLocked(r.infoLocked())
	return true
}

// Leave is called when a connection closes. The person stays in the room for
// the grace period (so a quick reconnect keeps their place, and host), then is removed.
func (r *Room) Leave(c *Client) {
	r.mu.Lock()
	defer r.mu.Unlock()
	m := r.members[c.claims.UID]
	if m == nil || m.client != c { // already replaced by a newer connection
		return
	}
	m.client = nil
	m.InVoice, m.Muted = false, false // voice connections die with the socket; rejoining voice is explicit
	r.broadcastLocked(r.infoLocked())
	m.leaveTimer = time.AfterFunc(r.hub.grace, func() { r.remove(m.UID) })
}

func (r *Room) remove(uid string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	m := r.members[uid]
	if m == nil || m.client != nil {
		return
	}
	delete(r.members, uid)
	if r.hostUID == uid { // hand host to whoever joined earliest and is still here
		r.hostUID = ""
		var first *Member
		for _, o := range r.members {
			if o.client != nil && (first == nil || o.JoinedAt.Before(first.JoinedAt)) {
				first = o
			}
		}
		if first != nil {
			r.hostUID = first.UID
		}
	}
	r.broadcastLocked(r.infoLocked())
	if len(r.members) == 0 {
		r.emptyTimer = time.AfterFunc(EmptyRoomTTL, func() { r.hub.dropIfEmpty(r) })
	}
}

func (r *Room) canControlLocked(uid string) bool {
	return r.controlMode == "all" || uid == r.hostUID
}

// Incoming is a message from a browser. Only the fields its type needs are set.
type Incoming struct {
	Type     string          `json:"type"`
	Position *float64        `json:"position"`
	Mode     string          `json:"mode"`
	UID      string          `json:"uid"`
	ID       int64           `json:"id"`
	T0       float64         `json:"t0"`
	To       string          `json:"to"`    // signal: who it's for
	Data     json.RawMessage `json:"data"`  // signal: WebRTC offer/answer/ICE candidate, passed on untouched
	Emoji    string          `json:"emoji"` // reaction
	On       *bool           `json:"on"`    // voice: joined or left
	Muted    *bool           `json:"muted"` // voice: muted or not
}

// The only reactions allowed (keeps the room free of arbitrary text)
var reactions = map[string]bool{"👍": true, "😂": true, "😮": true, "😢": true, "❤️": true, "🔥": true}

// Handle one message. Returns an error message to send back to just that person, or "".
func (r *Room) Handle(c *Client, in Incoming, receivedMs int64) string {
	if in.Type == "ping" { // clock check: no lock needed, answer right away
		data, _ := json.Marshal(map[string]any{"type": "pong", "id": in.ID, "t0": in.T0, "t1": receivedMs, "t2": nowMs()})
		c.send(data)
		return ""
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	uid := c.claims.UID

	switch in.Type {
	case "play", "pause", "seek":
		if !r.canControlLocked(uid) {
			return "Only the host can control playback right now."
		}
		if in.Position == nil || math.IsNaN(*in.Position) || math.IsInf(*in.Position, 0) {
			return "Missing position."
		}
		pos := math.Max(0, math.Min(*in.Position, MaxPosition))
		switch in.Type {
		case "play":
			r.state.Playing = true
		case "pause":
			r.state.Playing = false
		}
		r.state.Position = pos
		r.state.UpdatedAt = receivedMs
		r.state.Version++
		r.broadcastLocked(map[string]any{"type": "state", "state": r.state, "by": c.claims.Name, "action": in.Type})

	case "setControl":
		if uid != r.hostUID {
			return "Only the host can change who controls playback."
		}
		if in.Mode != "host" && in.Mode != "all" {
			return "Unknown control mode."
		}
		r.controlMode = in.Mode
		r.broadcastLocked(r.infoLocked())

	case "makeHost":
		if uid != r.hostUID {
			return "Only the host can hand over host."
		}
		if m := r.members[in.UID]; m == nil || m.client == nil {
			return "That person isn't in the room."
		}
		r.hostUID = in.UID
		r.broadcastLocked(r.infoLocked())

	case "voice":
		// Someone joined/left voice or (un)muted; everyone needs to know who to connect to
		m := r.members[uid]
		if in.On != nil {
			m.InVoice = *in.On
			if !m.InVoice {
				m.Muted = false
			}
		}
		if in.Muted != nil {
			m.Muted = *in.Muted
		}
		r.broadcastLocked(r.infoLocked())

	case "signal":
		// Voice connection setup (WebRTC offers, answers and network candidates) between two people.
		// The server only passes it along; the audio itself goes directly between browsers.
		target := r.members[in.To]
		if target == nil || target.client == nil || in.To == uid {
			return "That person isn't in the room."
		}
		if len(in.Data) == 0 {
			return "Missing signal data."
		}
		data, _ := json.Marshal(map[string]any{"type": "signal", "from": uid, "data": in.Data})
		target.client.send(data)

	case "reaction":
		if !reactions[in.Emoji] {
			return "Unknown reaction."
		}
		if !c.reactionLimit.allow(time.Now()) {
			return "" // too many reactions: quietly drop
		}
		r.broadcastLocked(map[string]any{"type": "reaction", "from": uid, "name": c.claims.Name, "emoji": in.Emoji})

	default:
		return "Unknown message."
	}
	return ""
}

// Hub holds all rooms, created when the first person joins.
type Hub struct {
	mu    sync.Mutex
	rooms map[string]*Room
	grace time.Duration
}

func NewHub(grace time.Duration) *Hub { return &Hub{rooms: map[string]*Room{}, grace: grace} }

// Join finds (or creates) the room and adds the person, all while holding the hub
// lock, so a room can't be cleaned up in the moment between finding it and joining.
// Lock order is always hub, then room, which avoids deadlocks.
func (h *Hub) Join(c *Client, claims Claims) (*Room, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r := h.getLocked(claims)
	return r, r.Join(c, claims)
}

func (h *Hub) getLocked(claims Claims) *Room {
	r := h.rooms[claims.Room]
	if r == nil {
		// New room (or the server restarted): start paused at 0 on the room's video
		r = &Room{
			ID: claims.Room, members: map[string]*Member{}, controlMode: "host", hub: h,
			state: PlayState{VideoID: claims.Video, UpdatedAt: nowMs()},
		}
		h.rooms[claims.Room] = r
	}
	return r
}

func (h *Hub) dropIfEmpty(r *Room) {
	h.mu.Lock()
	defer h.mu.Unlock()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.members) == 0 && h.rooms[r.ID] == r {
		delete(h.rooms, r.ID)
	}
}

func (h *Hub) Stats() (rooms, people int) {
	h.mu.Lock()
	list := make([]*Room, 0, len(h.rooms))
	for _, r := range h.rooms {
		list = append(list, r)
	}
	h.mu.Unlock()
	for _, r := range list {
		r.mu.Lock()
		people += r.connectedLocked()
		r.mu.Unlock()
	}
	return len(list), people
}

func nowMs() int64 { return time.Now().UnixMilli() }

package main

// Join passes ("tokens"). The Next.js app signs them; this server only checks them.
// A pass is: base64(JSON details) + "." + base64(HMAC-SHA256 signature of the first part).
// Because only the app and this server know the secret, nobody can forge a pass,
// so this server never needs to talk to the database.

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"time"
	"unicode/utf8"
)

// Claims is what a pass says about the person joining.
// The `json:"r"` parts tell Go which JSON field fills each Go field.
type Claims struct {
	Room    string `json:"r"`   // room id
	Video   string `json:"v"`   // video id the room plays
	Name    string `json:"n"`   // nickname shown to others
	UID     string `json:"u"`   // stable id: "u:<user id>" or "g:<guest id>"
	Creator bool   `json:"c"`   // created this room (gets host back when they rejoin)
	Exp     int64  `json:"exp"` // expiry, Unix seconds
}

var errBadToken = errors.New("invalid or expired join pass")

func sign(payload string, secret []byte) string {
	mac := hmac.New(sha256.New, secret)
	mac.Write([]byte(payload))
	return base64.RawURLEncoding.EncodeToString(mac.Sum(nil))
}

// MakeToken creates a pass. The real ones come from Next.js; this is used by tests.
func MakeToken(c Claims, secret []byte) string {
	body, _ := json.Marshal(c)
	payload := base64.RawURLEncoding.EncodeToString(body)
	return payload + "." + sign(payload, secret)
}

// VerifyToken checks the signature and expiry, and returns the details.
func VerifyToken(token string, secret []byte, now time.Time) (Claims, error) {
	var c Claims
	payload, sig, ok := strings.Cut(token, ".")
	if !ok || len(secret) == 0 {
		return c, errBadToken
	}
	// hmac.Equal compares in constant time, so timing can't leak the right signature
	if !hmac.Equal([]byte(sign(payload, secret)), []byte(sig)) {
		return c, errBadToken
	}
	body, err := base64.RawURLEncoding.DecodeString(payload)
	if err != nil || json.Unmarshal(body, &c) != nil {
		return c, errBadToken
	}
	if c.Exp < now.Unix() || c.Room == "" || c.Video == "" || c.UID == "" ||
		c.Name == "" || utf8.RuneCountInString(c.Name) > 30 {
		return c, errBadToken
	}
	return c, nil
}

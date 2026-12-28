// WatchRoom room server: keeps each watch party's playback state and sends it to
// everyone in the room over WebSockets. One instance is enough for this project;
// see the README for how Redis pub/sub would let several instances share rooms.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"
)

func main() {
	loadDotEnv(".env")
	secret := os.Getenv("ROOM_TOKEN_SECRET")
	if len(secret) < 32 {
		log.Fatal("ROOM_TOKEN_SECRET must be set (32+ characters, same value as the web app)")
	}
	port := envOr("PORT", "8080")

	srv := &Server{
		hub:            NewHub(DefaultGrace),
		secret:         []byte(secret),
		originPatterns: splitList(envOr("ALLOWED_ORIGINS", "localhost:4000")),
	}
	httpServer := &http.Server{Addr: ":" + port, Handler: srv.routes(), ReadHeaderTimeout: 10 * time.Second}

	go func() {
		log.Printf("room server listening on :%s (allowed origins: %v)", port, srv.originPatterns)
		if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()

	// Stop cleanly on Ctrl+C or when the host shuts the server down
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt, syscall.SIGTERM)
	<-stop
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	httpServer.Shutdown(ctx)
}

func (s *Server) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /ws", s.handleWS)
	// The web app calls this first to wake the server (free hosts sleep when idle)
	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		rooms, people := s.hub.Stats()
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Access-Control-Allow-Origin", "*")
		json.NewEncoder(w).Encode(map[string]any{"ok": true, "rooms": rooms, "people": people})
	})
	return mux
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func splitList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}

// Reads KEY=value lines from a .env file, without overriding variables that are already set.
func loadDotEnv(path string) {
	f, err := os.Open(path)
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if ok && os.Getenv(strings.TrimSpace(k)) == "" {
			os.Setenv(strings.TrimSpace(k), strings.Trim(strings.TrimSpace(v), `"'`))
		}
	}
}

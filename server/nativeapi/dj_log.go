package nativeapi

import (
	"bufio"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/core/djmix"
	"github.com/navidrome/navidrome/log"
)

const (
	djLogFilename   = "dj-mix-log.jsonl"
	djLogMaxBytes   = 2 << 20 // 2 MiB per file; rotates once to .1 (~4 MiB max on disk)
	djLogMaxPostLen = 8192
	djLogMaxReturn  = 500
)

var djLogMu sync.Mutex

// djLogEntry records one planner decision or browser mixer runtime event in the rolling mix log.
type djLogEntry struct {
	Timestamp   string            `json:"ts"`
	Kind        string            `json:"kind"` // "next", "plan_to", "set", "sequence", or client event ("mix_start", "mix_fallback", ...)
	FromID      string            `json:"fromId,omitempty"`
	FromLabel   string            `json:"from,omitempty"`
	ToID        string            `json:"toId,omitempty"`
	ToLabel     string            `json:"to,omitempty"`
	Transition  *djmix.Transition `json:"transition,omitempty"`
	Score       *djmix.Score      `json:"score,omitempty"`
	PlannedType string            `json:"plannedType,omitempty"`
	ActualType  string            `json:"actualType,omitempty"`
	Warp        map[string]any    `json:"warp,omitempty"`
	Step        int               `json:"step,omitempty"`
	Note        string            `json:"note,omitempty"`
}

func djLogPath() string {
	dir := conf.Server.DataFolder.String()
	if dir == "" {
		return ""
	}
	return filepath.Join(dir, djLogFilename)
}

func djSongLabel(lib map[string]*djmix.Analysis, id string) string {
	if a := lib[id]; a != nil {
		if a.Source.Artist != "" && a.Source.Title != "" {
			return a.Source.Artist + " - " + a.Source.Title
		}
		if a.Source.Title != "" {
			return a.Source.Title
		}
	}
	return id
}

func appendDJLog(entries ...djLogEntry) {
	p := djLogPath()
	if p == "" || len(entries) == 0 {
		return
	}
	djLogMu.Lock()
	defer djLogMu.Unlock()

	if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
		return
	}
	if st, err := os.Stat(p); err == nil && st.Size() >= djLogMaxBytes {
		_ = os.Rename(p, p+".1")
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o640)
	if err != nil {
		return
	}
	defer f.Close()

	now := time.Now().UTC().Format(time.RFC3339Nano)
	enc := json.NewEncoder(f)
	for _, e := range entries {
		if e.Timestamp == "" {
			e.Timestamp = now
		}
		_ = enc.Encode(e)
	}
}

func readDJLogTail(limit int) []json.RawMessage {
	p := djLogPath()
	if p == "" {
		return []json.RawMessage{}
	}
	if limit <= 0 {
		limit = 100
	}
	if limit > djLogMaxReturn {
		limit = djLogMaxReturn
	}
	djLogMu.Lock()
	defer djLogMu.Unlock()

	var lines []json.RawMessage
	readFile := func(path string) {
		f, err := os.Open(path)
		if err != nil {
			return
		}
		defer f.Close()
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 0, 64*1024), 512*1024)
		for sc.Scan() {
			raw := append([]byte(nil), sc.Bytes()...)
			if len(raw) > 0 && json.Valid(raw) {
				lines = append(lines, json.RawMessage(raw))
			}
		}
	}
	// Read rotated file first so combined slice is oldest -> newest.
	readFile(p + ".1")
	readFile(p)
	if len(lines) > limit {
		lines = lines[len(lines)-limit:]
	}
	if lines == nil {
		return []json.RawMessage{}
	}
	return lines
}

func (api *Router) postDJLog(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, djLogMaxPostLen+1))
	if err != nil || len(body) == 0 || len(body) > djLogMaxPostLen {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	var payload struct {
		Kind        string         `json:"kind"`
		FromID      string         `json:"fromId"`
		ToID        string         `json:"toId"`
		PlannedType string         `json:"plannedType"`
		ActualType  string         `json:"actualType"`
		Warp        map[string]any `json:"warp"`
		Note        string         `json:"note"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || payload.Kind == "" {
		http.Error(w, "Invalid JSON body", http.StatusBadRequest)
		return
	}
	songs, _ := api.djLibrary.Songs(r.Context())
	appendDJLog(djLogEntry{
		Kind:        payload.Kind,
		FromID:      payload.FromID,
		FromLabel:   djSongLabel(songs, payload.FromID),
		ToID:        payload.ToID,
		ToLabel:     djSongLabel(songs, payload.ToID),
		PlannedType: payload.PlannedType,
		ActualType:  payload.ActualType,
		Warp:        payload.Warp,
		Note:        payload.Note,
	})
	w.WriteHeader(http.StatusNoContent)
}

func (api *Router) getDJLogs(w http.ResponseWriter, r *http.Request) {
	limit := 100
	if v := r.URL.Query().Get("limit"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 1 || n > djLogMaxReturn {
			http.Error(w, "bad limit", http.StatusBadRequest)
			return
		}
		limit = n
	}
	entries := readDJLogTail(limit)
	if entries == nil {
		log.Warn(r.Context(), "Empty DJ log response")
		entries = []json.RawMessage{}
	}
	writeJSON(w, r, map[string]any{"entries": entries})
}

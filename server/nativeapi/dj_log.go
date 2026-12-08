package nativeapi

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/consts"
	"github.com/navidrome/navidrome/core/djmix"
	"github.com/navidrome/navidrome/log"
)

const (
	djLogFilename   = "dj-mix-log.jsonl"
	djLogMaxBytes   = 2 << 20 // 2 MiB per file; rotates once to .1 (~4 MiB max on disk)
	djLogMaxPostLen = 8192
)

var djLogMu sync.Mutex

// djLogEntry records one planner decision, browser mixer runtime event, or passive listening outcome
// in the rolling mix log.
type djLogEntry struct {
	Timestamp       string            `json:"ts"`
	AppVersion      string            `json:"appVersion,omitempty"`
	UIVersion       string            `json:"uiVersion,omitempty"`
	SessionID       string            `json:"sessionId,omitempty"`
	Kind            string            `json:"kind"` // "next", "plan_to", "set", "sequence", "mix_start", "mix_fallback", "play_outcome", "queue_override", ...
	FromID          string            `json:"fromId,omitempty"`
	FromLabel       string            `json:"from,omitempty"`
	ToID            string            `json:"toId,omitempty"`
	ToLabel         string            `json:"to,omitempty"`
	ReplacedByID    string            `json:"replacedById,omitempty"`
	ReplacedByLabel string            `json:"replacedBy,omitempty"`
	Transition      *djmix.Transition `json:"transition,omitempty"`
	Score           *djmix.Score      `json:"score,omitempty"`
	PlannedType     string            `json:"plannedType,omitempty"`
	ActualType      string            `json:"actualType,omitempty"`
	Warp            map[string]any    `json:"warp,omitempty"`
	Outcome         string            `json:"outcome,omitempty"` // "completed", "early_skip", "mid_skip", "skip_during_mix"
	Reason          string            `json:"reason,omitempty"`  // "replaced", "removed", "reordered"
	PlayedSec       *float64          `json:"playedSec,omitempty"`
	DurationSec     *float64          `json:"durationSec,omitempty"`
	AutoAdded       *bool             `json:"autoAdded,omitempty"`
	ActiveSession   *bool             `json:"activeSession,omitempty"`
	Step            int               `json:"step,omitempty"`
	Note            string            `json:"note,omitempty"`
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
		if e.AppVersion == "" {
			e.AppVersion = consts.Version
		}
		_ = enc.Encode(e)
	}
}

func (api *Router) postDJLog(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, djLogMaxPostLen+1))
	if err != nil || len(body) == 0 || len(body) > djLogMaxPostLen {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	var payload struct {
		Kind          string         `json:"kind"`
		UIVersion     string         `json:"uiVersion"`
		SessionID     string         `json:"sessionId"`
		FromID        string         `json:"fromId"`
		ToID          string         `json:"toId"`
		ReplacedByID  string         `json:"replacedById"`
		PlannedType   string         `json:"plannedType"`
		ActualType    string         `json:"actualType"`
		Warp          map[string]any `json:"warp"`
		Outcome       string         `json:"outcome"`
		Reason        string         `json:"reason"`
		PlayedSec     *float64       `json:"playedSec"`
		DurationSec   *float64       `json:"durationSec"`
		AutoAdded     *bool          `json:"autoAdded"`
		ActiveSession *bool          `json:"activeSession"`
		Note          string         `json:"note"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || payload.Kind == "" {
		http.Error(w, "Invalid JSON body", http.StatusBadRequest)
		return
	}
	songs, _ := api.djLibrary.Songs(r.Context())
	entry := djLogEntry{
		Kind:          payload.Kind,
		UIVersion:     payload.UIVersion,
		SessionID:     payload.SessionID,
		FromID:        payload.FromID,
		FromLabel:     djSongLabel(songs, payload.FromID),
		ToID:          payload.ToID,
		ToLabel:       djSongLabel(songs, payload.ToID),
		ReplacedByID:  payload.ReplacedByID,
		PlannedType:   payload.PlannedType,
		ActualType:    payload.ActualType,
		Warp:          payload.Warp,
		Outcome:       payload.Outcome,
		Reason:        payload.Reason,
		PlayedSec:     payload.PlayedSec,
		DurationSec:   payload.DurationSec,
		AutoAdded:     payload.AutoAdded,
		ActiveSession: payload.ActiveSession,
		Note:          payload.Note,
	}
	if payload.ReplacedByID != "" {
		entry.ReplacedByLabel = djSongLabel(songs, payload.ReplacedByID)
	}
	appendDJLog(entry)
	w.WriteHeader(http.StatusNoContent)
}

func readDJLogBytes() ([]byte, error) {
	p := djLogPath()
	if p == "" {
		return nil, nil
	}
	djLogMu.Lock()
	defer djLogMu.Unlock()

	var buf bytes.Buffer
	for _, path := range []string{p + ".1", p} {
		data, err := os.ReadFile(path)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				continue
			}
			return nil, err
		}
		if len(data) == 0 {
			continue
		}
		if buf.Len() > 0 && buf.Bytes()[buf.Len()-1] != '\n' {
			buf.WriteByte('\n')
		}
		buf.Write(data)
	}
	return buf.Bytes(), nil
}

func (api *Router) getDJUploadLogs(w http.ResponseWriter, r *http.Request) {
	data, err := readDJLogBytes()
	if err != nil {
		log.Error(r.Context(), "Error reading DJ mix logs", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Content-Disposition", `attachment; filename="dj-mix-log.jsonl"`)
	_, _ = w.Write(data)
}

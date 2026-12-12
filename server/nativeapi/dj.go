package nativeapi

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/Masterminds/squirrel"
	"github.com/go-chi/chi/v5"
	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/consts"
	"github.com/navidrome/navidrome/core/djmix"
	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model"
)

// maxDJAnalysisSize bounds an uploaded analysis. A typical one is 30-60 KB (beats, bars, a 1280-number embedding).
const maxDJAnalysisSize = 4 << 20

// maxDJStemSize bounds one intro/outro stem clip (45 s of 44.1 kHz / 16-bit FLAC is typically 1-8 MB).
const maxDJStemSize = 16 << 20

// maxDJStatusSize bounds the desktop worker status snapshot uploaded by contrib/djanalysis.
const maxDJStatusSize = 16 << 10

const maxSequenceTracks = 500

var validStemParts = map[string]bool{
	"intro_vocals": true,
	"intro_inst":   true,
	"intro_drums":  true,
	"outro_vocals": true,
	"outro_inst":   true,
	"outro_drums":  true,
}

// addDJUploadRoute adds the endpoints contrib/djanalysis uploads through. They sit outside the user login and
// take conf.Server.DJ.UploadKey as a bearer token instead, so the desktop tool needs no admin account. Without
// a key they don't exist.
//
//	GET /dj/upload                  {"<song id>": "<sha256 of the stored analysis>", ...}
//	GET /dj/upload/stems            {"<song id>": {"<part>": <size bytes>, ...}, ...}
//	GET /dj/upload/lyrics           {"<song id>": {"sha256", "lang", "text"}, ...} for songs with lyrics
//	GET /dj/upload/feedback         all stored DJ feedback ratings as JSON Lines (oldest first)
//	GET /dj/upload/logs             rolling DJ mix & passive outcome logs (.1 + current) as JSON Lines
//	PUT /dj/upload/status           current worker progress, last run summary, and next scheduled run
//	PUT /dj/upload/{id}             the analysis JSON for song id
//	PUT /dj/upload/{id}/stems/{part} optional intro/outro FLAC stem clip (Phase 3)
func (api *Router) addDJUploadRoute(r chi.Router) {
	if conf.Server.DJ.UploadKey == "" {
		return
	}
	r.With(djUploadKeyMiddleware).Route("/dj/upload", func(r chi.Router) {
		r.Get("/", api.getDJChecksums)
		r.Get("/stems", api.getDJStemManifest)
		r.Get("/lyrics", api.getDJLyrics)
		r.Get("/feedback", api.getDJUploadFeedback)
		r.Get("/logs", api.getDJUploadLogs)
		r.Put("/status", api.putDJStatus)
		r.Put("/{id}", api.putDJAnalysis)
		r.Put("/{id}/stems/{part}", api.putDJStem)
	})
}

// addDJStatusRoute exposes library DJ analysis coverage and the latest desktop worker status to admins.
func (api *Router) addDJStatusRoute(r chi.Router) {
	r.Get("/dj/status", api.getDJStatus)
}

// addDJAnalysisRoute adds the endpoints the web player mixes with: a song's analysis (without the embedding),
// single-step and multi-track rolling set planning, Smart DJ Order playlist/queue sequencing, and optional
// intro/outro stem streaming.
//
//	GET  /dj/analysis/{id}
//	GET  /dj/next?current=<id>&rate=<rate>&semitones=<n>&exclude=<id>...&history=<id>...[&next=<id>][&lastTransition=<t>]
//	GET  /dj/set?current=<id>&count=<n>&rate=<rate>&semitones=<n>&step=<n>&exclude=<id>...&history=<id>...
//	     [&walk=<preset>&walkOrigin=<id>&walkStart=<n>&walkLength=<n>]
//	POST /dj/sequence
//	GET  /dj/stems/{id}/{part}
func (api *Router) addDJAnalysisRoute(r chi.Router) {
	r.Get("/dj/analysis/{id}", api.getDJAnalysis)
	r.Put("/dj/analysis/{id}/mood", api.putDJMood)
	r.Get("/dj/next", api.getDJNext)
	r.Get("/dj/set", api.getDJSet)
	r.Post("/dj/sequence", api.postDJSequence)
	r.Get("/dj/stems/{id}/{part}", api.getDJStem)
	r.Post("/dj/log", api.postDJLog)
	api.addDJFeedbackRoute(r)
}

func (api *Router) getDJNext(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	req := djmix.Request{
		Current:        q.Get("current"),
		Rate:           1,
		Exclude:        splitIDs(q["exclude"]),
		History:        splitIDs(q["history"]),
		LastTransition: q.Get("lastTransition"),
		Explain:        q.Get("explain") == "1",
	}
	if req.Current == "" {
		http.Error(w, "current is required", http.StatusBadRequest)
		return
	}
	if v := q.Get("rate"); v != "" {
		rate, err := strconv.ParseFloat(v, 64)
		if err != nil || rate <= 0 || rate > 4 {
			http.Error(w, "bad rate", http.StatusBadRequest)
			return
		}
		req.Rate = rate
	}
	if v := q.Get("semitones"); v != "" {
		semis, err := strconv.Atoi(v)
		if err != nil || semis < -12 || semis > 12 {
			http.Error(w, "bad semitones", http.StatusBadRequest)
			return
		}
		req.Semitones = semis
	}
	songs, err := api.djLibrary.Songs(ctx)
	if err != nil {
		log.Error(ctx, "Error loading DJ analyses", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	allowed, stats := api.djUserLibrary(ctx, songs)
	req.Stats = stats
	req.Now = time.Now()
	var plan *djmix.Plan
	kind := "next"
	if next := q.Get("next"); next != "" {
		if !allowed(next) {
			http.Error(w, "Next song not found", http.StatusNotFound)
			return
		}
		kind = "plan_to"
		plan, err = djmix.PlanTo(songs, req, next)
	} else {
		plan, err = djmix.Choose(songs, req, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())), allowed)
	}
	if err == nil && plan != nil {
		tr := plan.Transition
		sc := plan.Score
		appendDJLog(djLogEntry{
			Kind:       kind,
			FromID:     req.Current,
			FromLabel:  djSongLabel(songs, req.Current),
			ToID:       plan.SongID,
			ToLabel:    djSongLabel(songs, plan.SongID),
			Transition: &tr,
			Score:      &sc,
		})
	}
	writePlanErrorOrJSON(w, r, plan, err)
}

// djUserLibrary loads the user's visible non-missing tracks once to answer visibility checks and supply
// per-user listening stats (play counts & last-played dates) for novelty/familiarity balancing.
func (api *Router) djUserLibrary(ctx context.Context, songs map[string]*djmix.Analysis) (func(string) bool, map[string]djmix.TrackStats) {
	mf := api.ds.MediaFile(ctx)
	all, err := mf.GetAll()
	if err != nil {
		// Fall back to per-ID Get if GetAll is unavailable.
		return func(id string) bool {
			m, err := mf.Get(id)
			return err == nil && !m.Missing
		}, nil
	}
	visible := make(map[string]bool, len(all))
	stats := make(map[string]djmix.TrackStats, len(all))
	for _, m := range all {
		if m.Missing {
			continue
		}
		visible[m.ID] = true
		if _, ok := songs[m.ID]; ok {
			st := djmix.TrackStats{PlayCount: m.PlayCount}
			if m.PlayDate != nil {
				st.LastPlayed = *m.PlayDate
			}
			stats[m.ID] = st
		}
	}
	return func(id string) bool { return visible[id] }, stats
}

func (api *Router) getDJSet(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	q := r.URL.Query()
	req := djmix.SetRequest{
		Current:        q.Get("current"),
		Rate:           1,
		Count:          4,
		Exclude:        splitIDs(q["exclude"]),
		History:        splitIDs(q["history"]),
		LastTransition: q.Get("lastTransition"),
		Explain:        q.Get("explain") == "1",
	}
	if req.Current == "" {
		http.Error(w, "current is required", http.StatusBadRequest)
		return
	}
	if v := q.Get("rate"); v != "" {
		rate, err := strconv.ParseFloat(v, 64)
		if err != nil || rate <= 0 || rate > 4 {
			http.Error(w, "bad rate", http.StatusBadRequest)
			return
		}
		req.Rate = rate
	}
	if v := q.Get("semitones"); v != "" {
		semis, err := strconv.Atoi(v)
		if err != nil || semis < -12 || semis > 12 {
			http.Error(w, "bad semitones", http.StatusBadRequest)
			return
		}
		req.Semitones = semis
	}
	if v := q.Get("count"); v != "" {
		count, err := strconv.Atoi(v)
		if err != nil || count < 1 || count > djmix.MaxSetCount {
			http.Error(w, "bad count", http.StatusBadRequest)
			return
		}
		req.Count = count
	}
	if v := q.Get("step"); v != "" {
		step, err := strconv.Atoi(v)
		if err != nil || step < 0 {
			http.Error(w, "bad step", http.StatusBadRequest)
			return
		}
		req.Step = step
	}
	songs, err := api.djLibrary.Songs(ctx)
	if err != nil {
		log.Error(ctx, "Error loading DJ analyses", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	if walk := q.Get("walk"); walk != "" {
		traj, status, msg := djTrajectory(songs, walk, q)
		if traj == nil {
			http.Error(w, msg, status)
			return
		}
		req.Trajectory = traj
	}
	allowed, stats := api.djUserLibrary(ctx, songs)
	req.Stats = stats
	req.Now = time.Now()
	set, err := djmix.PlanSet(songs, req, rand.New(rand.NewPCG(rand.Uint64(), rand.Uint64())), allowed)
	if err == nil && set != nil && req.Trajectory != nil {
		for _, p := range set.Tracks {
			if p.Explain != nil {
				p.Explain.Walk = q.Get("walk")
			}
		}
	}
	if err == nil && set != nil && len(set.Tracks) > 0 {
		entries := make([]djLogEntry, 0, len(set.Tracks))
		prevID := req.Current
		for i, p := range set.Tracks {
			tr := p.Transition
			sc := p.Score
			entries = append(entries, djLogEntry{
				Kind:       "set",
				FromID:     prevID,
				FromLabel:  djSongLabel(songs, prevID),
				ToID:       p.SongID,
				ToLabel:    djSongLabel(songs, p.SongID),
				Transition: &tr,
				Score:      &sc,
				Step:       req.Step + i + 1,
			})
			prevID = p.SongID
		}
		appendDJLog(entries...)
	}
	writePlanErrorOrJSON(w, r, set, err)
}

func (api *Router) postDJSequence(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	body, err := io.ReadAll(io.LimitReader(r.Body, (1<<20)+1))
	if err != nil || len(body) > 1<<20 {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	var req djmix.SequenceRequest
	if err := json.Unmarshal(body, &req); err != nil {
		http.Error(w, "Invalid JSON body", http.StatusBadRequest)
		return
	}
	if len(req.TrackIDs) == 0 {
		http.Error(w, "trackIds is required", http.StatusBadRequest)
		return
	}
	if len(req.TrackIDs) > maxSequenceTracks {
		http.Error(w, "too many tracks", http.StatusBadRequest)
		return
	}
	if req.Rate < 0 || req.Rate > 4 {
		http.Error(w, "bad rate", http.StatusBadRequest)
		return
	}
	if req.Semitones < -12 || req.Semitones > 12 {
		http.Error(w, "bad semitones", http.StatusBadRequest)
		return
	}
	songs, err := api.djLibrary.Songs(ctx)
	if err != nil {
		log.Error(ctx, "Error loading DJ analyses", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	// Filter to songs visible to this user.
	mf := api.ds.MediaFile(ctx)
	visible := make([]string, 0, len(req.TrackIDs))
	for _, id := range req.TrackIDs {
		if m, err := mf.Get(id); err == nil && !m.Missing {
			visible = append(visible, id)
		}
	}
	req.TrackIDs = visible
	res, err := djmix.Sequence(songs, req)
	if err != nil {
		log.Error(ctx, "Error sequencing DJ tracks", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	if len(res.Plans) > 0 {
		entries := make([]djLogEntry, 0, len(res.Plans))
		for i, p := range res.Plans {
			tr := p.Transition
			sc := p.Score
			entries = append(entries, djLogEntry{
				Kind:       "sequence",
				FromID:     p.From,
				FromLabel:  djSongLabel(songs, p.From),
				ToID:       p.To,
				ToLabel:    djSongLabel(songs, p.To),
				Transition: &tr,
				Score:      &sc,
				Step:       i + 1,
			})
		}
		appendDJLog(entries...)
	}
	writeJSON(w, r, res)
}

// djTrajectory builds the mood walk a /dj/set request names: the walk preset (djmix.Walk*), the song it began
// from (walkOrigin, defaulting to current), the set step of that song (walkStart, default 0) and the number of
// steps it takes (walkLength, 2..djmix.MaxSetCount, default 8). On a bad request it returns nil with the HTTP
// status and message to answer with.
func djTrajectory(songs map[string]*djmix.Analysis, walk string, q url.Values) (*djmix.Trajectory, int, string) {
	origin := q.Get("walkOrigin")
	if origin == "" {
		origin = q.Get("current")
	}
	start, length := 0, 8
	if v := q.Get("walkStart"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			return nil, http.StatusBadRequest, "bad walkStart"
		}
		start = n
	}
	if v := q.Get("walkLength"); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 2 || n > djmix.MaxSetCount {
			return nil, http.StatusBadRequest, "bad walkLength"
		}
		length = n
	}
	traj, err := djmix.NewTrajectory(walk, songs[origin], start, length)
	switch {
	case errors.Is(err, djmix.ErrUnknownWalk):
		return nil, http.StatusBadRequest, "bad walk"
	case errors.Is(err, djmix.ErrNotAnalysed):
		return nil, http.StatusNotFound, "The song the walk started from has not been analysed"
	case err != nil:
		return nil, http.StatusInternalServerError, "Internal server error"
	}
	return traj, 0, ""
}

func writePlanErrorOrJSON(w http.ResponseWriter, r *http.Request, payload any, err error) {
	switch {
	case errors.Is(err, djmix.ErrNextNotAnalysed):
		http.Error(w, "The next song has not been analysed", http.StatusNotFound)
		return
	case errors.Is(err, djmix.ErrNotAnalysed):
		http.Error(w, "The playing song has not been analysed", http.StatusNotFound)
		return
	case errors.Is(err, djmix.ErrNoCandidates):
		http.Error(w, "No song left to mix into", http.StatusNotFound)
		return
	case err != nil:
		log.Error(r.Context(), "Error planning DJ transition", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	writeJSON(w, r, payload)
}

func djStemPath(songID, part string) (string, bool) {
	if !validStemParts[part] {
		return "", false
	}
	if songID == "" || strings.ContainsAny(songID, "/\\") || strings.Contains(songID, "..") {
		return "", false
	}
	base := filepath.Join(conf.Server.DataFolder.String(), "dj-stems")
	target := filepath.Join(base, songID, part+".flac")
	if !strings.HasPrefix(filepath.Clean(target), filepath.Clean(base)+string(filepath.Separator)) {
		return "", false
	}
	return target, true
}

func (api *Router) getDJStemManifest(w http.ResponseWriter, r *http.Request) {
	base := filepath.Join(conf.Server.DataFolder.String(), "dj-stems")
	manifest := make(map[string]map[string]int64)
	songDirs, err := os.ReadDir(base)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Error(r.Context(), "Error reading DJ stem directory", err)
			http.Error(w, "Internal server error", http.StatusInternalServerError)
			return
		}
		writeJSON(w, r, manifest)
		return
	}
	for _, sd := range songDirs {
		if !sd.IsDir() {
			continue
		}
		songID := sd.Name()
		files, err := os.ReadDir(filepath.Join(base, songID))
		if err != nil {
			continue
		}
		parts := make(map[string]int64)
		for _, f := range files {
			if f.IsDir() || !strings.HasSuffix(f.Name(), ".flac") {
				continue
			}
			part := strings.TrimSuffix(f.Name(), ".flac")
			if !validStemParts[part] {
				continue
			}
			info, err := f.Info()
			if err != nil {
				continue
			}
			parts[part] = info.Size()
		}
		if len(parts) > 0 {
			manifest[songID] = parts
		}
	}
	writeJSON(w, r, manifest)
}

func (api *Router) putDJStem(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	part := chi.URLParam(r, "part")
	target, ok := djStemPath(id, part)
	if !ok {
		http.Error(w, "Invalid stem part or song id", http.StatusBadRequest)
		return
	}
	exists, err := api.ds.MediaFile(ctx).Exists(id)
	if err != nil {
		log.Error(ctx, "Error checking song for DJ stem upload", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	if !exists {
		http.Error(w, "Song not found", http.StatusNotFound)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, maxDJStemSize+1))
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	if len(body) == 0 {
		http.Error(w, "Empty stem payload", http.StatusBadRequest)
		return
	}
	if len(body) > maxDJStemSize {
		http.Error(w, "Stem clip too large", http.StatusRequestEntityTooLarge)
		return
	}
	if err := os.MkdirAll(filepath.Dir(target), 0o750); err != nil {
		log.Error(ctx, "Error creating DJ stem directory", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	tmp := target + ".tmp"
	if err := os.WriteFile(tmp, body, 0o640); err != nil {
		log.Error(ctx, "Error writing DJ stem clip", "id", id, "part", part, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	if err := os.Rename(tmp, target); err != nil {
		_ = os.Remove(tmp)
		log.Error(ctx, "Error committing DJ stem clip", "id", id, "part", part, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (api *Router) getDJStem(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	part := chi.URLParam(r, "part")
	target, ok := djStemPath(id, part)
	if !ok {
		http.Error(w, "Invalid stem part", http.StatusBadRequest)
		return
	}
	if exists, err := api.ds.MediaFile(ctx).Exists(id); err != nil || !exists {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	if _, err := os.Stat(target); err != nil {
		http.Error(w, "Stem not found", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "audio/flac")
	http.ServeFile(w, r, target)
}

// splitIDs accepts both repeated parameters and comma-separated lists.
func splitIDs(values []string) []string {
	var out []string
	for _, v := range values {
		for _, id := range strings.Split(v, ",") {
			if id = strings.TrimSpace(id); id != "" {
				out = append(out, id)
			}
		}
	}
	return out
}

func djUploadKeyMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		token, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		if !ok || subtle.ConstantTimeCompare([]byte(token), []byte(conf.Server.DJ.UploadKey)) != 1 {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (api *Router) getDJChecksums(w http.ResponseWriter, r *http.Request) {
	sums, err := api.ds.DJAnalysis(r.Context()).Checksums()
	if err != nil {
		log.Error(r.Context(), "Error listing DJ analyses", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	writeJSON(w, r, sums)
}

func (api *Router) putDJAnalysis(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	body, err := io.ReadAll(io.LimitReader(r.Body, maxDJAnalysisSize+1))
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	if len(body) > maxDJAnalysisSize {
		http.Error(w, "Analysis too large", http.StatusRequestEntityTooLarge)
		return
	}
	var doc struct {
		Schema *int `json:"schema"`
	}
	if err := json.Unmarshal(body, &doc); err != nil || doc.Schema == nil {
		http.Error(w, "Expected a JSON object with a schema version", http.StatusBadRequest)
		return
	}
	exists, err := api.ds.MediaFile(ctx).Exists(id)
	if err != nil {
		log.Error(ctx, "Error checking song for DJ analysis", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	if !exists {
		http.Error(w, "Song not found", http.StatusNotFound)
		return
	}
	// Preserve any user mood_override saved via PUT /dj/analysis/{id}/mood when refreshing automated analysis.
	if prev, err := api.ds.DJAnalysis(ctx).Get(id); err == nil {
		var prevDoc, newDoc map[string]json.RawMessage
		if json.Unmarshal([]byte(prev.Analysis), &prevDoc) == nil && json.Unmarshal(body, &newDoc) == nil {
			if override, ok := prevDoc["mood_override"]; ok && len(override) > 0 {
				newDoc["mood_override"] = override
				if merged, err := json.Marshal(newDoc); err == nil {
					body = merged
				}
			}
		}
	}
	if err := api.ds.DJAnalysis(ctx).Put(id, body); err != nil {
		log.Error(ctx, "Error storing DJ analysis", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	api.djLibrary.Invalidate()
	w.WriteHeader(http.StatusNoContent)
}

func (api *Router) putDJMood(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	if exists, err := api.ds.MediaFile(ctx).Exists(id); err != nil || !exists {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	a, err := api.ds.DJAnalysis(ctx).Get(id)
	if errors.Is(err, model.ErrNotFound) {
		http.Error(w, "Not analysed", http.StatusNotFound)
		return
	}
	if err != nil {
		log.Error(ctx, "Error reading DJ analysis", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 8192))
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	var payload struct {
		Reset      bool        `json:"reset"`
		Mood       *djmix.Mood `json:"mood"`
		Sad        *float64    `json:"sad"`
		Happy      *float64    `json:"happy"`
		Relaxed    *float64    `json:"relaxed"`
		Aggressive *float64    `json:"aggressive"`
		Party      *float64    `json:"party"`
		Danceable  *float64    `json:"danceable"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		http.Error(w, "Invalid JSON body", http.StatusBadRequest)
		return
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal([]byte(a.Analysis), &doc); err != nil {
		log.Error(ctx, "Stored DJ analysis is not a JSON object", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	if payload.Reset {
		delete(doc, "mood_override")
	} else {
		var m djmix.Mood
		if payload.Mood != nil {
			m = *payload.Mood
		} else {
			if payload.Sad != nil {
				m.Sad = *payload.Sad
			}
			if payload.Happy != nil {
				m.Happy = *payload.Happy
			}
			if payload.Relaxed != nil {
				m.Relaxed = *payload.Relaxed
			}
			if payload.Aggressive != nil {
				m.Aggressive = *payload.Aggressive
			}
			if payload.Party != nil {
				m.Party = *payload.Party
			}
			if payload.Danceable != nil {
				m.Danceable = *payload.Danceable
			}
		}
		clamp := func(v float64) float64 {
			if v < 0 {
				return 0
			}
			if v > 1 {
				return 1
			}
			return v
		}
		m = djmix.Mood{
			Sad:        clamp(m.Sad),
			Happy:      clamp(m.Happy),
			Relaxed:    clamp(m.Relaxed),
			Aggressive: clamp(m.Aggressive),
			Party:      clamp(m.Party),
			Danceable:  clamp(m.Danceable),
		}
		raw, err := json.Marshal(m)
		if err != nil {
			http.Error(w, "Internal server error", http.StatusInternalServerError)
			return
		}
		doc["mood_override"] = raw
	}
	updated, err := json.Marshal(doc)
	if err != nil {
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	if err := api.ds.DJAnalysis(ctx).Put(id, updated); err != nil {
		log.Error(ctx, "Error saving DJ mood override", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	api.djLibrary.Invalidate()
	stripPlannerOnly(doc)
	writeJSON(w, r, doc)
}

func (api *Router) getDJAnalysis(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	id := chi.URLParam(r, "id")
	// The song must be one this user can see.
	if exists, err := api.ds.MediaFile(ctx).Exists(id); err != nil || !exists {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	a, err := api.ds.DJAnalysis(ctx).Get(id)
	if errors.Is(err, model.ErrNotFound) {
		http.Error(w, "Not analysed", http.StatusNotFound)
		return
	}
	if err != nil {
		log.Error(ctx, "Error reading DJ analysis", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	var doc map[string]json.RawMessage
	if err := json.Unmarshal([]byte(a.Analysis), &doc); err != nil {
		log.Error(ctx, "Stored DJ analysis is not a JSON object", "id", id, err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	stripPlannerOnly(doc)
	writeJSON(w, r, doc)
}

// stripPlannerOnly removes from an analysis document what only the planner reads (the sound embedding and the
// lyric mood's embedding), before it is sent to the player.
func stripPlannerOnly(doc map[string]json.RawMessage) {
	delete(doc, "embedding")
	if raw, ok := doc["lyrics_mood"]; ok {
		var lm map[string]json.RawMessage
		if json.Unmarshal(raw, &lm) == nil {
			delete(lm, "embedding")
			if b, err := json.Marshal(lm); err == nil {
				doc["lyrics_mood"] = b
			}
		}
	}
}

func (api *Router) putDJStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	body, err := io.ReadAll(io.LimitReader(r.Body, maxDJStatusSize+1))
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return
	}
	if len(body) > maxDJStatusSize {
		http.Error(w, "Status payload too large", http.StatusRequestEntityTooLarge)
		return
	}
	var doc struct {
		State string `json:"state"`
	}
	if err := json.Unmarshal(body, &doc); err != nil || strings.TrimSpace(doc.State) == "" {
		http.Error(w, "Expected a JSON object with a non-empty state", http.StatusBadRequest)
		return
	}
	if err := api.ds.Property(ctx).Put(consts.DJAnalysisStatusKey, string(body)); err != nil {
		log.Error(ctx, "Error storing DJ analysis status", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type djStatusResponse struct {
	TotalSongs    int64           `json:"totalSongs"`
	AnalysedSongs int64           `json:"analysedSongs"`
	PendingSongs  int64           `json:"pendingSongs"`
	Worker        json.RawMessage `json:"worker,omitempty"`
}

func (api *Router) getDJStatus(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	total, err := api.ds.MediaFile(ctx).CountAll(model.QueryOptions{
		Filters: squirrel.Eq{"media_file.missing": false},
	})
	if err != nil {
		log.Error(ctx, "Error counting songs for DJ status", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	sums, err := api.ds.DJAnalysis(ctx).Checksums()
	if err != nil {
		log.Error(ctx, "Error counting DJ analyses", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	analysed := min(int64(len(sums)), total)
	resp := djStatusResponse{
		TotalSongs:    total,
		AnalysedSongs: analysed,
		PendingSongs:  max(total-analysed, 0),
	}
	if raw, err := api.ds.Property(ctx).Get(consts.DJAnalysisStatusKey); err == nil && raw != "" && json.Valid([]byte(raw)) {
		resp.Worker = json.RawMessage(raw)
	} else if err != nil && !errors.Is(err, model.ErrNotFound) {
		log.Error(ctx, "Error reading DJ analysis status", err)
	}
	writeJSON(w, r, resp)
}

func writeJSON(w http.ResponseWriter, r *http.Request, v any) {
	w.Header().Set("Content-Type", "application/json")
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Error(r.Context(), "Error encoding response", err)
	}
}

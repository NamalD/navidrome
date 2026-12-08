package nativeapi

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"
	"github.com/navidrome/navidrome/consts"
	"github.com/navidrome/navidrome/core/djmix"
	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model"
)

const (
	djFeedbackMaxBody    = 64 << 10 // the client snapshot (plan, warp telemetry) is a few KiB
	djFeedbackMaxComment = 2000     // characters
	djFeedbackMaxTags    = 12
	djFeedbackMaxTagLen  = 40
)

// addDJFeedbackRoute adds the listener's ratings of DJ mix decisions: POST stores a thumbs up or down on the
// song the DJ picked or on the transition into it, PUT changes one (to add a comment or tags, or flip the
// thumb), and GET exports the user's ratings as JSON Lines, one rating per line, oldest first.
func (api *Router) addDJFeedbackRoute(r chi.Router) {
	r.Post("/dj/feedback", api.postDJFeedback)
	r.Put("/dj/feedback/{id}", api.putDJFeedback)
	r.Get("/dj/feedback", api.getDJFeedback)
}

type djFeedbackEdit struct {
	Rating  int      `json:"rating"`
	Comment string   `json:"comment"`
	Tags    []string `json:"tags"`
}

func (e *djFeedbackEdit) clean() error {
	if e.Rating != 1 && e.Rating != -1 {
		return errors.New("rating must be 1 or -1")
	}
	e.Comment = strings.TrimSpace(e.Comment)
	if utf8.RuneCountInString(e.Comment) > djFeedbackMaxComment {
		return errors.New("comment too long")
	}
	tags := make([]string, 0, len(e.Tags))
	for _, t := range e.Tags {
		t = strings.ToLower(strings.TrimSpace(t))
		if t == "" || utf8.RuneCountInString(t) > djFeedbackMaxTagLen || slices.Contains(tags, t) {
			continue
		}
		tags = append(tags, t)
	}
	if len(tags) > djFeedbackMaxTags {
		return errors.New("too many tags")
	}
	e.Tags = tags
	return nil
}

func readDJFeedbackBody(w http.ResponseWriter, r *http.Request, v any) bool {
	body, err := io.ReadAll(io.LimitReader(r.Body, djFeedbackMaxBody+1))
	if err != nil {
		http.Error(w, "Bad request", http.StatusBadRequest)
		return false
	}
	if len(body) > djFeedbackMaxBody {
		http.Error(w, "Feedback too large", http.StatusRequestEntityTooLarge)
		return false
	}
	if err := json.Unmarshal(body, v); err != nil {
		http.Error(w, "Invalid JSON body", http.StatusBadRequest)
		return false
	}
	return true
}

func (api *Router) postDJFeedback(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var payload struct {
		djFeedbackEdit
		FromID string          `json:"fromId"`
		ToID   string          `json:"toId"`
		Target string          `json:"target"`
		Client json.RawMessage `json:"client"` // what the player knew: plan, mix telemetry, walk, when rated
	}
	if !readDJFeedbackBody(w, r, &payload) {
		return
	}
	if payload.FromID == "" || payload.ToID == "" {
		http.Error(w, "fromId and toId are required", http.StatusBadRequest)
		return
	}
	if payload.Target != model.DJFeedbackTargetSong && payload.Target != model.DJFeedbackTargetTransition {
		http.Error(w, "target must be song or transition", http.StatusBadRequest)
		return
	}
	if err := payload.clean(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	// Both songs must be ones this user can see.
	for _, id := range []string{payload.FromID, payload.ToID} {
		if exists, err := api.ds.MediaFile(ctx).Exists(id); err != nil || !exists {
			http.Error(w, "Not found", http.StatusNotFound)
			return
		}
	}

	snapshot := struct {
		djmix.PairFeatures
		Client json.RawMessage `json:"client,omitempty"`
	}{}
	if songs, err := api.djLibrary.Songs(ctx); err != nil {
		log.Warn(ctx, "DJ feedback stored without analysis features", err)
	} else {
		snapshot.PairFeatures = djmix.PairFeaturesFor(songs[payload.FromID], songs[payload.ToID])
	}
	if len(payload.Client) > 0 && json.Valid(payload.Client) && string(payload.Client) != "null" {
		snapshot.Client = payload.Client
	}
	snap, err := json.Marshal(snapshot)
	if err != nil {
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	f := model.DJFeedback{
		FromID:     payload.FromID,
		ToID:       payload.ToID,
		Target:     payload.Target,
		Rating:     payload.Rating,
		Comment:    payload.Comment,
		Tags:       payload.Tags,
		Context:    snap,
		AppVersion: consts.Version,
	}
	if err := api.ds.DJFeedback(ctx).Add(&f); err != nil {
		log.Error(ctx, "Error storing DJ feedback", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	_ = json.NewEncoder(w).Encode(f)
}

func (api *Router) putDJFeedback(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var edit djFeedbackEdit
	if !readDJFeedbackBody(w, r, &edit) {
		return
	}
	if err := edit.clean(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	f, err := api.ds.DJFeedback(ctx).Update(chi.URLParam(r, "id"), edit.Rating, edit.Comment, edit.Tags)
	if errors.Is(err, model.ErrNotFound) {
		http.Error(w, "Not found", http.StatusNotFound)
		return
	}
	if err != nil {
		log.Error(ctx, "Error updating DJ feedback", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	writeJSON(w, r, f)
}

func writeDJFeedbackNDJSON(w http.ResponseWriter, r *http.Request, all []model.DJFeedback) {
	w.Header().Set("Content-Type", "application/x-ndjson")
	w.Header().Set("Content-Disposition", `attachment; filename="dj-feedback.jsonl"`)
	enc := json.NewEncoder(w)
	for _, f := range all {
		if err := enc.Encode(f); err != nil {
			log.Error(r.Context(), "Error writing DJ feedback export", err)
			return
		}
	}
}

func (api *Router) getDJFeedback(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	all, err := api.ds.DJFeedback(ctx).GetAll()
	if err != nil && !errors.Is(err, model.ErrNotFound) {
		log.Error(ctx, "Error reading DJ feedback", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	writeDJFeedbackNDJSON(w, r, all)
}

func (api *Router) getDJUploadFeedback(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	all, err := api.ds.DJFeedback(ctx).GetAllUsers()
	if err != nil && !errors.Is(err, model.ErrNotFound) {
		log.Error(ctx, "Error reading DJ feedback", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	writeDJFeedbackNDJSON(w, r, all)
}

package nativeapi

import (
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/consts"
	"github.com/navidrome/navidrome/core/downloader"
	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model"
)

// maxSuggestionsSize bounds an uploaded suggestions list. A week's 15 albums are about 5 KB.
const maxSuggestionsSize = 256 << 10

// Downloader endpoints (admin only): find albums with the download service and have it add them to the library
func (api *Router) addDownloaderRoute(r chi.Router) {
	if api.downloader == nil || !api.downloader.Enabled() {
		return
	}
	r.Route("/downloader", func(r chi.Router) {
		r.Get("/search", searchDownloads(api.downloader))
		r.Get("/job", getDownloadJobs(api.downloader))
		r.Post("/job", startDownload(api.downloader))
		r.Get("/suggestions", api.getDownloadSuggestions)
	})
}

// addSuggestionsUploadRoute adds the endpoint contrib/nowplaylist uploads the weekly album suggestions through:
//
//	PUT /suggestions/upload  a downloader.Suggestions JSON, replacing the previous list
//
// Like the DJ analysis uploads it sits outside the user login and takes conf.Server.DJ.UploadKey as a bearer
// token, the key the desktop tools share. It doesn't exist without a key or a download service.
func (api *Router) addSuggestionsUploadRoute(r chi.Router) {
	if conf.Server.DJ.UploadKey == "" || api.downloader == nil || !api.downloader.Enabled() {
		return
	}
	r.With(djUploadKeyMiddleware).Put("/suggestions/upload", api.putDownloadSuggestions)
}

func (api *Router) putDownloadSuggestions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var s downloader.Suggestions
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSuggestionsSize))
	if err := dec.Decode(&s); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			http.Error(w, "suggestions too large", http.StatusRequestEntityTooLarge)
			return
		}
		http.Error(w, "invalid suggestions JSON", http.StatusBadRequest)
		return
	}
	if err := s.Validate(); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	if s.Albums == nil {
		s.Albums = []downloader.SuggestedAlbum{}
	}
	body, err := json.Marshal(s)
	if err != nil {
		http.Error(w, "invalid suggestions", http.StatusBadRequest)
		return
	}
	if err := api.ds.Property(ctx).Put(consts.DownloaderSuggestionsKey, string(body)); err != nil {
		log.Error(ctx, "Error storing album suggestions", err)
		http.Error(w, "could not store suggestions", http.StatusInternalServerError)
		return
	}
	log.Info(ctx, "Stored album suggestions", "albums", len(s.Albums), "generatedAt", s.GeneratedAt)
	w.WriteHeader(http.StatusNoContent)
}

// getDownloadSuggestions answers the latest uploaded list, filtered against the current library and
// re-ordered by live likeliness, or an empty list before the first upload.
func (api *Router) getDownloadSuggestions(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	body, err := api.ds.Property(ctx).Get(consts.DownloaderSuggestionsKey)
	if errors.Is(err, model.ErrNotFound) || (err == nil && body == "") {
		writeDownloaderResponse(w, r, http.StatusOK, downloader.Suggestions{Albums: []downloader.SuggestedAlbum{}})
		return
	}
	if err != nil {
		log.Error(ctx, "Error reading album suggestions", err)
		http.Error(w, "could not read suggestions", http.StatusInternalServerError)
		return
	}
	var s downloader.Suggestions
	if err := json.Unmarshal([]byte(body), &s); err != nil {
		log.Error(ctx, "Error decoding stored album suggestions", err)
		http.Error(w, "could not read suggestions", http.StatusInternalServerError)
		return
	}
	albums, err := api.ds.Album(ctx).GetAll()
	if err != nil {
		log.Warn(ctx, "Could not read library albums for suggestions filtering", err)
	}
	artists, err := api.ds.Artist(ctx).GetAll()
	if err != nil {
		log.Warn(ctx, "Could not read library artists for suggestions ranking", err)
	}
	filtered := downloader.FilterAndRankSuggestions(s, albums, artists, time.Now(), downloader.DefaultDisplaySuggestions)
	writeDownloaderResponse(w, r, http.StatusOK, filtered)
}

func searchDownloads(dl downloader.Downloader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		query := strings.TrimSpace(r.URL.Query().Get("q"))
		if query == "" {
			http.Error(w, "missing parameter q", http.StatusBadRequest)
			return
		}
		results, err := dl.Search(ctx, query)
		if err != nil {
			log.Error(ctx, "Error searching the download service", "query", query, err)
			http.Error(w, "Download service unavailable", http.StatusBadGateway)
			return
		}
		writeDownloaderResponse(w, r, http.StatusOK, results)
	}
}

func getDownloadJobs(dl downloader.Downloader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		jobs, err := dl.Jobs(ctx)
		if err != nil {
			log.Error(ctx, "Error listing downloads", err)
			http.Error(w, "Download service unavailable", http.StatusBadGateway)
			return
		}
		writeDownloaderResponse(w, r, http.StatusOK, jobs)
	}
}

func startDownload(dl downloader.Downloader) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		ctx := r.Context()
		var req downloader.Request
		if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
			http.Error(w, "invalid request body", http.StatusBadRequest)
			return
		}
		job, err := dl.Start(ctx, req)
		if errors.Is(err, downloader.ErrInvalidURL) {
			http.Error(w, "url must be an https link", http.StatusBadRequest)
			return
		}
		if err != nil {
			log.Error(ctx, "Error starting download", "url", req.URL, err)
			http.Error(w, "Download service unavailable", http.StatusBadGateway)
			return
		}
		writeDownloaderResponse(w, r, http.StatusCreated, job)
	}
}

func writeDownloaderResponse(w http.ResponseWriter, r *http.Request, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(v); err != nil {
		log.Error(r.Context(), "Error encoding downloader response", err)
	}
}

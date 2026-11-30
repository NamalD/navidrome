package downloader

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/log"
)

const (
	lastFMBaseURL           = "https://ws.audioscrobbler.com/2.0/"
	lastFMSearchBudget      = 4 * time.Second
	lastFMRequestTimeout    = 3 * time.Second
	lastFMConcurrency       = 4
	lastFMCacheTTL          = 24 * time.Hour
	lastFMCacheMaxEntries   = 2000
	lastFMErrAlbumNotFound  = 6
	lastFMErrRateLimit      = 29
)

type cachedListens struct {
	count   int64
	expires time.Time
}

type lastfmRanker struct {
	baseURL     string
	client      *http.Client
	budget      time.Duration
	concurrency int

	mu    sync.RWMutex
	cache map[string]cachedListens
}

func newLastFMRanker() *lastfmRanker {
	return &lastfmRanker{
		baseURL:     lastFMBaseURL,
		client:      &http.Client{Timeout: lastFMRequestTimeout},
		budget:      lastFMSearchBudget,
		concurrency: lastFMConcurrency,
		cache:       make(map[string]cachedListens),
	}
}

type flexInt64 int64

func (f *flexInt64) UnmarshalJSON(data []byte) error {
	s := strings.TrimSpace(string(data))
	if s == "" || s == "null" || s == `""` {
		*f = 0
		return nil
	}
	if unquoted, err := strconv.Unquote(s); err == nil {
		s = strings.TrimSpace(unquoted)
		if s == "" {
			*f = 0
			return nil
		}
	}
	n, err := strconv.ParseInt(s, 10, 64)
	if err != nil {
		*f = 0
		return nil
	}
	if n < 0 {
		n = 0
	}
	*f = flexInt64(n)
	return nil
}

type lastFMAlbumInfoResponse struct {
	Album struct {
		PlayCount flexInt64 `json:"playcount"`
	} `json:"album"`
	Error   int    `json:"error"`
	Message string `json:"message"`
}

var errLastFMTransient = errors.New("last.fm transient error")

func (r *lastfmRanker) enrichAndSort(ctx context.Context, results []Result) {
	if r == nil || len(results) == 0 {
		return
	}
	apiKey := conf.Server.LastFM.ApiKey
	if !conf.Server.LastFM.Enabled || apiKey == "" {
		return
	}

	enrichCtx, cancel := context.WithTimeout(ctx, r.budget)
	defer cancel()

	sem := make(chan struct{}, max(1, r.concurrency))
	var wg sync.WaitGroup

	for i := range results {
		artist := strings.TrimSpace(results[i].Artist)
		title := strings.TrimSpace(results[i].Title)
		if artist == "" || title == "" {
			continue
		}
		wg.Add(1)
		go func(idx int, artist, title string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-enrichCtx.Done():
				return
			}
			count, err := r.lookupAlbumListens(enrichCtx, apiKey, artist, title)
			if err != nil {
				log.Debug(ctx, "Last.fm album listens lookup skipped", "artist", artist, "album", title, err)
				return
			}
			results[idx].LastFMListens = count
		}(i, artist, title)
	}
	wg.Wait()

	slices.SortStableFunc(results, func(a, b Result) int {
		return cmp.Compare(b.LastFMListens, a.LastFMListens)
	})
}

func (r *lastfmRanker) lookupAlbumListens(ctx context.Context, apiKey, artist, title string) (int64, error) {
	key := strings.ToLower(artist) + "\x00" + strings.ToLower(title)
	if count, ok := r.cacheGet(key); ok {
		return count, nil
	}

	count, err := r.fetchAlbumListens(ctx, apiKey, artist, title)
	if err != nil {
		return 0, err
	}

	// Catalog results often list collaborating artists ("Artist A, Artist B"), while Last.fm indexes
	// the album under the primary artist.
	if count == 0 {
		if primary, _, found := strings.Cut(artist, ","); found {
			primary = strings.TrimSpace(primary)
			if primary != "" && !strings.EqualFold(primary, artist) {
				fallbackCount, fallbackErr := r.fetchAlbumListens(ctx, apiKey, primary, title)
				if fallbackErr != nil {
					return 0, fallbackErr
				}
				count = fallbackCount
			}
		}
	}

	r.cacheSet(key, count)
	return count, nil
}

func (r *lastfmRanker) fetchAlbumListens(ctx context.Context, apiKey, artist, title string) (int64, error) {
	params := url.Values{
		"method":      {"album.getInfo"},
		"artist":      {artist},
		"album":       {title},
		"autocorrect": {"1"},
		"api_key":     {apiKey},
		"format":      {"json"},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, r.baseURL+"?"+params.Encode(), nil)
	if err != nil {
		return 0, err
	}
	resp, err := r.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()

	var payload lastFMAlbumInfoResponse
	if err := json.NewDecoder(resp.Body).Decode(&payload); err != nil {
		return 0, err
	}
	if payload.Error == lastFMErrAlbumNotFound {
		return 0, nil
	}
	if payload.Error == lastFMErrRateLimit || payload.Error != 0 || resp.StatusCode >= 500 {
		return 0, errLastFMTransient
	}
	return int64(payload.Album.PlayCount), nil
}

func (r *lastfmRanker) cacheGet(key string) (int64, bool) {
	r.mu.RLock()
	entry, ok := r.cache[key]
	r.mu.RUnlock()
	if !ok || time.Now().After(entry.expires) {
		return 0, false
	}
	return entry.count, true
}

func (r *lastfmRanker) cacheSet(key string, count int64) {
	now := time.Now()
	r.mu.Lock()
	defer r.mu.Unlock()
	if len(r.cache) >= lastFMCacheMaxEntries {
		for k, v := range r.cache {
			if now.After(v.expires) {
				delete(r.cache, k)
			}
		}
		if len(r.cache) >= lastFMCacheMaxEntries {
			clear(r.cache)
		}
	}
	r.cache[key] = cachedListens{
		count:   count,
		expires: now.Add(lastFMCacheTTL),
	}
}

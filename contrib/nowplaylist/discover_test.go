package main

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/NamalD/navidrome/contrib/nowplaylist/lastfm"
	"github.com/NamalD/navidrome/contrib/nowplaylist/listenbrainz"
	"github.com/NamalD/navidrome/contrib/nowplaylist/score"
	"github.com/NamalD/navidrome/contrib/nowplaylist/store"
)

// fakeDiscovery answers the Last.fm and ListenBrainz calls discover makes from fixed tables.
type fakeDiscovery struct {
	similar   map[string][]string // seed -> similar artists, best first
	topAlbums map[string][]string // artist -> albums, most played first
	lb        bool                // whether ListenBrainz has recommendations
}

func (f *fakeDiscovery) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	switch {
	case q.Get("method") == "artist.getsimilar":
		var list []map[string]any
		for i, a := range f.similar[q.Get("artist")] {
			list = append(list, map[string]any{"name": a, "match": 1 - 0.1*float64(i)})
		}
		json.NewEncoder(w).Encode(map[string]any{"similarartists": map[string]any{"artist": list}})
	case q.Get("method") == "artist.gettopalbums":
		var list []map[string]any
		for _, a := range f.topAlbums[q.Get("artist")] {
			list = append(list, map[string]any{"name": a, "playcount": "1000", "artist": map[string]string{"name": q.Get("artist")},
				"url": "https://www.last.fm/music/" + a, "image": []map[string]string{{"#text": "http://insecure/img.png"}}})
		}
		json.NewEncoder(w).Encode(map[string]any{"topalbums": map[string]any{"album": list}})
	case r.URL.Path == "/1/cf/recommendation/user/alice/recording":
		if !f.lb {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		w.Write([]byte(`{"payload":{"mbids":[{"recording_mbid":"r1","score":0.5},{"recording_mbid":"r2","score":0.4},
			{"recording_mbid":"r3","score":0.3}]}}`))
	case r.URL.Path == "/1/metadata/recording/":
		w.Write([]byte(`{
			"r1":{"artist":{"name":"Tycho"},"recording":{"name":"Awake"},"release":{"name":"Awake","album_artist_name":"Tycho",
				"release_group_mbid":"rg1","caa_release_mbid":"c1","year":2014}},
			"r2":{"artist":{"name":"Tycho"},"recording":{"name":"Montana"},"release":{"name":"Awake","album_artist_name":"Tycho",
				"release_group_mbid":"rg1","year":2014}},
			"r3":{"artist":{"name":"Seed A"},"recording":{"name":"Hit"},"release":{"name":"Owned One","album_artist_name":"Seed A",
				"release_group_mbid":"rg3"}}}`))
	default:
		http.Error(w, "unexpected "+r.URL.String(), http.StatusNotFound)
	}
}

type discoverFixture struct {
	lfm   *lastfm.Client
	lb    *listenbrainz.Client
	db    *store.Store
	owned library
	at    time.Time
}

func newDiscoverFixture(t *testing.T, f *fakeDiscovery) discoverFixture {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	lfm := lastfm.NewClient("key")
	lfm.BaseURL = srv.URL + "/"
	lfm.MinInterval = 0
	lfm.Retries = 0
	lb := listenbrainz.NewClient()
	lb.BaseURL = srv.URL

	db, err := store.Open(filepath.Join(t.TempDir(), "history.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })
	at := time.Date(2026, 11, 30, 8, 0, 0, 0, time.UTC)
	var plays []lastfm.Scrobble
	addPlays := func(n int, artist, track, album string) {
		for i := 0; i < n; i++ {
			plays = append(plays, lastfm.Scrobble{PlayedAt: at.Add(-time.Duration(len(plays)+1) * time.Hour),
				Artist: artist, Track: track, Album: album})
		}
	}
	addPlays(10, "Seed A", "Hit", "Owned One")
	addPlays(4, "Seed B", "Song", "Seed B Album")
	addPlays(5, "Similar X", "Tune", "Heard Album")
	if _, err := db.Add(context.Background(), plays); err != nil {
		t.Fatal(err)
	}
	owned := library{
		albums: map[string]bool{score.AlbumKey("Seed A", "Owned One"): true},
		tracks: map[string]bool{score.TrackKey("Seed A", "Hit"): true},
	}
	return discoverFixture{lfm: lfm, lb: lb, db: db, owned: owned, at: at}
}

func baseFake() *fakeDiscovery {
	return &fakeDiscovery{
		similar: map[string][]string{
			"Seed A": {"Similar X", "Similar Y", "Burial", "Burial & Four Tet", "W", "V"},
			"Seed B": {"Similar Y", "Z"},
		},
		topAlbums: map[string][]string{
			"Seed A":    {"Owned One (Deluxe Edition)", "Hit", "New A"},
			"Similar X": {"Heard Album", "X Two"},
			"Similar Y": {"(null)", "Y One"},
			"Burial":    {"Untrue"},
			"W":         {"W One"},
			"V":         {"V One"},
			"Z":         {"Z One"},
			"Seed B":    {"B One"},
		},
	}
}

func runDiscoverTest(t *testing.T, fx discoverFixture, lbUser string) []Suggestion {
	t.Helper()
	var uploaded []Suggestion
	upload := func(_ context.Context, picks []Suggestion, at time.Time) error {
		if !at.Equal(fx.at) {
			t.Errorf("uploaded for %v", at)
		}
		uploaded = picks
		return nil
	}
	err := buildDiscover(context.Background(), fx.lfm, fx.lb, fx.owned, fx.db, upload,
		discoverOptions{at: fx.at, lbUser: lbUser, out: io.Discard, log: io.Discard})
	if err != nil {
		t.Fatal(err)
	}
	return uploaded
}

func titles(picks []Suggestion) []string {
	out := make([]string, len(picks))
	for i, p := range picks {
		out[i] = p.Artist + " - " + p.Title
	}
	return out
}

func TestDiscoverLeavesOutOwnedAndHeardAlbums(t *testing.T) {
	picks := runDiscoverTest(t, newDiscoverFixture(t, baseFake()), "")
	got := strings.Join(titles(picks), "\n")
	for _, bad := range []string{"Owned One", "Seed A - Hit", "Heard Album", "(null)"} {
		if strings.Contains(got, bad) {
			t.Errorf("%q is in the list:\n%s", bad, got)
		}
	}
	for _, want := range []string{"Seed A - New A", "Similar X - X Two", "Similar Y - Y One", "Burial - Untrue", "Seed B - B One"} {
		if !strings.Contains(got, want) {
			t.Errorf("%q is missing:\n%s", want, got)
		}
	}
	for _, p := range picks {
		if p.Source != "lastfm" || p.ArtworkURL != "" || !strings.HasPrefix(p.InfoURL, "https://") {
			t.Errorf("pick %+v", p)
		}
		if p.Artist == "Burial" && p.Reason != "Similar to Seed A" {
			t.Errorf("Burial's reason = %q", p.Reason)
		}
		if p.Artist == "Seed A" && !strings.Contains(p.Reason, "played Seed A 10 times") {
			t.Errorf("Seed A's reason = %q", p.Reason)
		}
	}
}

func TestDiscoverTakesAFewPicksPerSeed(t *testing.T) {
	picks := runDiscoverTest(t, newDiscoverFixture(t, baseFake()), "")
	n := 0
	for _, p := range picks {
		if strings.HasPrefix(p.Reason, "Similar to Seed A") {
			n++
		}
	}
	if n > 3 {
		t.Errorf("%d picks owe most to Seed A:\n%s", n, strings.Join(titles(picks), "\n"))
	}
}

func TestDiscoverMixesInListenBrainz(t *testing.T) {
	f := baseFake()
	f.lb = true
	picks := runDiscoverTest(t, newDiscoverFixture(t, f), "alice")
	if len(picks) == 0 || picks[0].Artist != "Tycho" || picks[0].Title != "Awake" {
		t.Fatalf("picks = %v", titles(picks))
	}
	tycho := picks[0]
	if tycho.Source != "listenbrainz" || tycho.Year != 2014 ||
		tycho.ArtworkURL != "https://coverartarchive.org/release/c1/front-250" ||
		tycho.InfoURL != "https://musicbrainz.org/release-group/rg1" ||
		tycho.Reason != "ListenBrainz listeners with your taste play “Awake” and 1 more from it" {
		t.Errorf("Tycho = %+v", tycho)
	}
	// The owned release ListenBrainz recommended is left out.
	for _, p := range picks {
		if p.Title == "Owned One" {
			t.Errorf("owned album suggested: %+v", p)
		}
	}
}

func TestDiscoverKeepsLastWeeksListWhenNothingIsNew(t *testing.T) {
	fx := newDiscoverFixture(t, &fakeDiscovery{})
	err := buildDiscover(context.Background(), fx.lfm, fx.lb, fx.owned, fx.db,
		func(context.Context, []Suggestion, time.Time) error { t.Error("uploaded an empty list"); return nil },
		discoverOptions{at: fx.at, out: io.Discard, log: io.Discard})
	if err == nil {
		t.Error("no error for an empty list")
	}
}

func TestMergeSuggestionsSharesThePlaces(t *testing.T) {
	mk := func(src string, n int) []Suggestion {
		var out []Suggestion
		for i := 0; i < n; i++ {
			out = append(out, Suggestion{Artist: src + string(rune('a'+i)), Title: "t", Source: src})
		}
		return out
	}
	count := func(picks []Suggestion, src string) int {
		n := 0
		for _, p := range picks {
			if p.Source == src {
				n++
			}
		}
		return n
	}
	picks := mergeSuggestions(mk("lb", 20), mk("lfm", 20), 15)
	if len(picks) != 15 || count(picks, "lb") != 6 || picks[0].Source != "lb" || picks[1].Source != "lfm" {
		t.Errorf("both full: %v", titles(picks))
	}
	// When Last.fm runs short, ListenBrainz fills the rest.
	picks = mergeSuggestions(mk("lb", 20), mk("lfm", 3), 15)
	if len(picks) != 15 || count(picks, "lfm") != 3 {
		t.Errorf("Last.fm short: %v", titles(picks))
	}
	// One album per artist.
	dup := []Suggestion{{Artist: "Geese", Title: "a"}, {Artist: "Geese", Title: "b"}}
	if picks = mergeSuggestions(nil, dup, 15); len(picks) != 1 {
		t.Errorf("same artist twice: %v", titles(picks))
	}
}

func TestMergeSuggestionsOrdersByScoreAndBoostsOverlap(t *testing.T) {
	lb := []Suggestion{
		{Artist: "Alpha", Title: "Shared", Source: "listenbrainz", Score: 0.70},
		{Artist: "Beta", Title: "Low LB", Source: "listenbrainz", Score: 0.30},
	}
	lfm := []Suggestion{
		{Artist: "Gamma", Title: "High LFM", Source: "lastfm", Score: 0.85, Seeds: []string{"Seed 1"}},
		{Artist: "Alpha", Title: "Shared", Source: "lastfm", Score: 0.75, Seeds: []string{"Seed 2"}},
	}
	picks := mergeSuggestions(lb, lfm, 10)
	if len(picks) != 3 {
		t.Fatalf("got %d picks: %v", len(picks), titles(picks))
	}
	// Shared album recommended by both sources gets boosted (0.75 + 0.25*0.70 = 0.925 > 0.85) and carries Seeds.
	if picks[0].Title != "Shared" || len(picks[0].Seeds) != 1 || picks[0].Seeds[0] != "Seed 2" {
		t.Errorf("first pick = %+v, want boosted Shared with Seeds", picks[0])
	}
	if picks[1].Title != "High LFM" || picks[2].Title != "Low LB" {
		t.Errorf("order = %v", titles(picks))
	}
}

func TestUploadSuggestionsSendsTheKey(t *testing.T) {
	var got struct {
		GeneratedAt time.Time    `json:"generatedAt"`
		Albums      []Suggestion `json:"albums"`
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut || r.URL.Path != "/api/suggestions/upload" || r.Header.Get("Authorization") != "Bearer k" {
			http.Error(w, "Unauthorized", http.StatusUnauthorized)
			return
		}
		json.NewDecoder(r.Body).Decode(&got)
		w.WriteHeader(http.StatusNoContent)
	}))
	defer srv.Close()
	at := time.Date(2026, 11, 30, 8, 0, 0, 0, time.UTC)
	picks := []Suggestion{{Title: "Untrue", Artist: "Burial", Source: "lastfm"}}
	if err := uploadSuggestions(srv.Client(), srv.URL, "k")(context.Background(), picks, at); err != nil {
		t.Fatal(err)
	}
	if !got.GeneratedAt.Equal(at) || len(got.Albums) != 1 || got.Albums[0].Title != "Untrue" {
		t.Errorf("uploaded %+v", got)
	}
	if err := uploadSuggestions(srv.Client(), srv.URL, "wrong")(context.Background(), picks, at); err == nil ||
		!strings.Contains(err.Error(), "401") {
		t.Errorf("wrong key: err = %v", err)
	}
}

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/NamalD/navidrome/contrib/nowplaylist/lastfm"
	"github.com/NamalD/navidrome/contrib/nowplaylist/listenbrainz"
	"github.com/NamalD/navidrome/contrib/nowplaylist/score"
	"github.com/NamalD/navidrome/contrib/nowplaylist/store"
)

const (
	// Upload a deeper ranked candidate pool so Navidrome can hide newly added albums and backfill cleanly.
	discoverSize       = 40
	discoverSeedWindow = 90 * 24 * time.Hour
	discoverHalfLife   = 30 * 24 * time.Hour
	discoverSeeds      = 15
	// Artists whose top albums are looked at, best first. Most turn out to be heard or owned.
	discoverArtists = 100
	topAlbumsLimit  = 10
	topAlbumsMaxAge = 30 * 24 * time.Hour
	// Plays from an album that make it heard rather than new.
	heardAlbumPlays = 3
	// Weight of a seed artist's own albums against those of artists similar to it.
	ownArtistWeight = 0.6
	// At most this many Last.fm picks owe most to one seed artist, so one favourite doesn't fill the list.
	perSeed = 3
	// At most this share of the list comes from ListenBrainz, so one source doesn't crowd out the other.
	listenBrainzShare = 0.4
	lbRecommendations = 200
)

// Suggestion is one album for the weekly list, in the JSON the Download page reads.
type Suggestion struct {
	Title      string   `json:"title"`
	Artist     string   `json:"artist"`
	Year       int      `json:"year,omitempty"`
	ArtworkURL string   `json:"artworkUrl,omitempty"`
	InfoURL    string   `json:"infoUrl,omitempty"`
	Reason     string   `json:"reason,omitempty"`
	Source     string   `json:"source"`
	Score      float64  `json:"score,omitempty"`
	Seeds      []string `json:"seeds,omitempty"`
}

type discoverOptions struct {
	at     time.Time
	dryRun bool
	lbUser string // "" leaves ListenBrainz out
	out    io.Writer
	log    io.Writer
}

// library is what Navidrome has: albums by score.AlbumKey and songs by score.TrackKey.
type library struct {
	albums map[string]bool
	tracks map[string]bool
}

// buildDiscover makes the weekly list of albums that aren't in the library and that the history has barely
// touched: the most played albums of artists Last.fm finds similar to the last three months' favourites (and of
// those favourites themselves), and the releases of the recordings ListenBrainz recommends. Unless it is a dry
// run, it uploads the list to Navidrome for the Download page.
func buildDiscover(ctx context.Context, lfm *lastfm.Client, lb *listenbrainz.Client, owned library,
	db *store.Store, upload func(context.Context, []Suggestion, time.Time) error, opts discoverOptions) error {
	scrobbles, err := db.Plays(ctx)
	if err != nil {
		return err
	}
	if len(scrobbles) == 0 {
		return fmt.Errorf("no listening history yet: run `nowplaylist sync` first")
	}
	albumPlays, trackPlays := map[string]int{}, map[string]int{}
	for _, s := range scrobbles {
		if s.Album != "" {
			albumPlays[score.AlbumKey(s.Artist, s.Album)]++
		}
		trackPlays[score.TrackKey(s.Artist, s.Track)]++
	}
	// An album is new when it isn't in the library and the history has barely touched it. An "album" named after
	// a song that is in the library or has been played is taken for that song's single, so it isn't new either.
	isNew := func(artist, album string) bool {
		k, t := score.AlbumKey(artist, album), score.TrackKey(artist, album)
		return !owned.albums[k] && albumPlays[k] < heardAlbumPlays && !owned.tracks[t] && trackPlays[t] < heardAlbumPlays
	}

	fromLastfm := lastfmSuggestions(ctx, lfm, db, scrobbles, isNew, opts)
	var fromLB []Suggestion
	if opts.lbUser != "" {
		fromLB, err = listenBrainzSuggestions(ctx, lb, opts.lbUser, isNew)
		if err != nil {
			fmt.Fprintf(opts.log, "listenbrainz: %v\n", err)
		}
		if len(fromLB) == 0 {
			fmt.Fprintf(opts.log, "ListenBrainz has no new albums for %s this week\n", opts.lbUser)
		}
	}
	picks := mergeSuggestions(fromLB, fromLastfm, discoverSize)

	fmt.Fprintf(opts.out, "Discovery for the week of %s: %d albums (candidates: %d from Last.fm, %d from ListenBrainz)\n",
		opts.at.Format("Mon 2 Jan"), len(picks), len(fromLastfm), len(fromLB))
	for i, p := range picks {
		fmt.Fprintf(opts.out, "%2d. %s - %s  [%s: %s]\n", i+1, p.Artist, p.Title, p.Source, p.Reason)
	}
	if opts.dryRun {
		return nil
	}
	if len(picks) == 0 {
		return fmt.Errorf("found no new albums; keeping last week's list")
	}
	if err := upload(ctx, picks, opts.at); err != nil {
		return fmt.Errorf("uploading the list: %w", err)
	}
	fmt.Fprintf(opts.out, "uploaded %d albums to Download\n", len(picks))
	return nil
}

// lastfmSuggestions ranks artists by how similar Last.fm finds them to the artists played most in the last three
// months (weighted by recency), counting the favourites themselves at ownArtistWeight, and takes the most played
// album of each that is new. Lookups that fail are logged and skipped.
func lastfmSuggestions(ctx context.Context, lfm *lastfm.Client, db *store.Store, scrobbles []lastfm.Scrobble,
	isNew func(artist, album string) bool, opts discoverOptions) []Suggestion {
	type seed struct {
		name   string
		weight float64
		plays  int
	}
	byArtist := map[string]*seed{}
	for _, s := range scrobbles {
		age := opts.at.Sub(s.PlayedAt)
		if age < 0 || age > discoverSeedWindow {
			continue
		}
		k := score.ArtistKey(s.Artist)
		if byArtist[k] == nil {
			byArtist[k] = &seed{name: s.Artist}
		}
		byArtist[k].weight += math.Exp2(-float64(age) / float64(discoverHalfLife))
		byArtist[k].plays++
	}
	seeds := make([]*seed, 0, len(byArtist))
	for _, s := range byArtist {
		// The square root keeps the most played artist from drowning out the rest.
		s.weight = math.Sqrt(s.weight)
		seeds = append(seeds, s)
	}
	sort.Slice(seeds, func(i, j int) bool { return seeds[i].weight > seeds[j].weight })
	if len(seeds) > discoverSeeds {
		seeds = seeds[:discoverSeeds]
	}
	if len(seeds) == 0 {
		return nil
	}
	top := seeds[0].weight

	type candidate struct {
		name  string
		score float64
		// what made it a candidate, strongest first after sorting
		because []struct {
			seed string
			w    float64
		}
		ownPlays int // for a seed artist, its plays in the window
	}
	cands := map[string]*candidate{}
	add := func(name, because string, w float64, ownPlays int) {
		k := score.ArtistKey(name)
		c := cands[k]
		if c == nil {
			c = &candidate{name: name}
			cands[k] = c
		}
		c.ownPlays = max(c.ownPlays, ownPlays)
		if because == "" {
			c.score += w
			return
		}
		// Last.fm can list one artist under two credits ("Burial", "Burial & Four Tet"); count a seed once.
		for i := range c.because {
			if c.because[i].seed == because {
				if w > c.because[i].w {
					c.score += w - c.because[i].w
					c.because[i].w = w
				}
				return
			}
		}
		c.score += w
		c.because = append(c.because, struct {
			seed string
			w    float64
		}{because, w})
	}
	for _, s := range seeds {
		w := s.weight / top
		add(s.name, "", w*ownArtistWeight, s.plays)
		sims, ok, err := db.CachedSimilar(ctx, "artist", s.name, similarMaxAge, opts.at)
		if err != nil || !ok {
			if sims, err = lfm.SimilarArtists(ctx, s.name, similarPerSeed); err != nil {
				fmt.Fprintf(opts.log, "similar artist %q: %v\n", s.name, err)
				continue
			}
			if err := db.PutSimilar(ctx, "artist", s.name, sims, opts.at); err != nil {
				fmt.Fprintf(opts.log, "caching similar artist %q: %v\n", s.name, err)
			}
		}
		for _, m := range sims {
			add(m.Artist, s.name, w*m.Match, 0)
		}
	}
	ranked := make([]*candidate, 0, len(cands))
	for _, c := range cands {
		ranked = append(ranked, c)
	}
	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].score != ranked[j].score {
			return ranked[i].score > ranked[j].score
		}
		return ranked[i].name < ranked[j].name
	})

	if len(ranked) > discoverArtists {
		ranked = ranked[:discoverArtists]
	}
	var out []Suggestion
	bySeed := map[string]int{}
	for _, c := range ranked {
		// Twice the list, so merging and the one-per-artist rule still leave enough.
		if len(out) >= discoverSize*2 {
			break
		}
		sort.Slice(c.because, func(i, j int) bool { return c.because[i].w > c.because[j].w })
		primary := c.name
		if c.ownPlays == 0 && len(c.because) > 0 {
			primary = c.because[0].seed
		}
		if bySeed[primary] >= perSeed {
			continue
		}
		albums, err := topAlbums(ctx, lfm, db, c.name, opts.at)
		if err != nil {
			fmt.Fprintf(opts.log, "top albums of %q: %v\n", c.name, err)
			continue
		}
		for _, a := range albums {
			if !usableAlbumName(a.Name) || !isNew(a.Artist, a.Name) {
				continue
			}
			var reason string
			var seedNames []string
			if c.ownPlays > 0 {
				reason = fmt.Sprintf("You've played %s %d times lately and haven't heard this one", c.name, c.ownPlays)
				seedNames = []string{c.name}
			} else {
				names := make([]string, 0, 2)
				for _, b := range c.because {
					if len(names) < 2 {
						names = append(names, b.seed)
					}
					if len(seedNames) < 3 {
						seedNames = append(seedNames, b.seed)
					}
				}
				reason = "Similar to " + strings.Join(names, " and ")
			}
			out = append(out, Suggestion{Title: a.Name, Artist: a.Artist, ArtworkURL: httpsOnly(a.ImageURL),
				InfoURL: httpsOnly(a.URL), Reason: reason, Source: "lastfm", Score: c.score, Seeds: seedNames})
			bySeed[primary]++
			break
		}
	}
	normalizeSuggestionScores(out)
	return out
}

func topAlbums(ctx context.Context, lfm *lastfm.Client, db *store.Store, artist string, at time.Time) ([]lastfm.Album, error) {
	var albums []lastfm.Album
	if ok, err := db.CachedJSON(ctx, "topalbums", artist, topAlbumsMaxAge, at, &albums); err == nil && ok {
		return albums, nil
	}
	albums, err := lfm.TopAlbums(ctx, artist, topAlbumsLimit)
	if err != nil {
		return nil, err
	}
	if err := db.PutJSON(ctx, "topalbums", artist, albums, at); err != nil {
		return nil, err
	}
	return albums, nil
}

// usableAlbumName leaves out the placeholders Last.fm lists among an artist's albums.
func usableAlbumName(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	return n != "" && n != "(null)" && n != "null" && n != "[unknown]"
}

// listenBrainzSuggestions groups the recordings ListenBrainz recommends by release group and suggests each new
// release, the one with the most recommended recordings first.
func listenBrainzSuggestions(ctx context.Context, lb *listenbrainz.Client, user string,
	isNew func(artist, album string) bool) ([]Suggestion, error) {
	recs, err := lb.Recommendations(ctx, user, lbRecommendations)
	if err != nil || len(recs) == 0 {
		return nil, err
	}
	ids := make([]string, len(recs))
	for i, r := range recs {
		ids[i] = r.RecordingMBID
	}
	meta, err := lb.Recordings(ctx, ids)
	if err != nil {
		return nil, err
	}
	type group struct {
		s      Suggestion
		tracks []string
	}
	groups := map[string]*group{}
	var order []string
	for _, r := range recs {
		m, ok := meta[r.RecordingMBID]
		if !ok || m.Release == "" {
			continue
		}
		artist := m.ReleaseArtist
		if artist == "" {
			artist = m.Artist
		}
		if !isNew(artist, m.Release) {
			continue
		}
		key := m.ReleaseGroupMBID
		if key == "" {
			key = score.AlbumKey(artist, m.Release)
		}
		g := groups[key]
		if g == nil {
			g = &group{s: Suggestion{Title: m.Release, Artist: artist, Year: m.Year, Source: "listenbrainz"}}
			if m.CoverReleaseMBID != "" {
				g.s.ArtworkURL = "https://coverartarchive.org/release/" + m.CoverReleaseMBID + "/front-250"
			}
			if m.ReleaseGroupMBID != "" {
				g.s.InfoURL = "https://musicbrainz.org/release-group/" + m.ReleaseGroupMBID
			}
			groups[key] = g
			order = append(order, key)
		}
		g.s.Score += r.Score
		g.tracks = append(g.tracks, m.Title)
	}
	out := make([]Suggestion, 0, len(order))
	for _, k := range order {
		g := groups[k]
		g.s.Reason = "ListenBrainz listeners with your taste play “" + g.tracks[0] + "”"
		if len(g.tracks) > 1 {
			g.s.Reason += fmt.Sprintf(" and %d more from it", len(g.tracks)-1)
		}
		out = append(out, g.s)
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Score > out[j].Score })
	normalizeSuggestionScores(out)
	return out, nil
}

// normalizeSuggestionScores scales raw source scores onto 0..1 on a log curve so Last.fm and ListenBrainz
// share a comparable likeliness scale.
func normalizeSuggestionScores(list []Suggestion) {
	maxScore := 0.0
	for _, s := range list {
		if s.Score > maxScore {
			maxScore = s.Score
		}
	}
	if maxScore <= 0 {
		return
	}
	denom := math.Log1p(maxScore)
	for i := range list {
		if list[i].Score > 0 {
			scaled := math.Log1p(list[i].Score) / denom
			list[i].Score = math.Round(scaled*10000) / 10000
		}
	}
}

// mergeSuggestions ranks candidates from both sources by likeliness (Score descending), boosting albums that
// both sources independently recommend. ListenBrainz takes at most listenBrainzShare of the places while
// Last.fm has eligible candidates. One album per artist, none twice.
func mergeSuggestions(lb, lfm []Suggestion, n int) []Suggestion {
	lbCopy := append([]Suggestion(nil), lb...)
	lfmCopy := append([]Suggestion(nil), lfm...)

	// Boost albums recommended by both sources and keep the richer metadata.
	lfmByAlbum := make(map[string]int, len(lfmCopy))
	for i, s := range lfmCopy {
		lfmByAlbum[score.AlbumKey(s.Artist, s.Title)] = i
	}
	for i := range lbCopy {
		k := score.AlbumKey(lbCopy[i].Artist, lbCopy[i].Title)
		if j, ok := lfmByAlbum[k]; ok {
			other := lfmCopy[j]
			hi := max(lbCopy[i].Score, other.Score)
			lo := min(lbCopy[i].Score, other.Score)
			combined := min(1.0, hi+0.25*lo)
			lbCopy[i].Score = math.Round(combined*10000) / 10000
			if lbCopy[i].ArtworkURL == "" {
				lbCopy[i].ArtworkURL = other.ArtworkURL
			}
			if lbCopy[i].InfoURL == "" {
				lbCopy[i].InfoURL = other.InfoURL
			}
			if len(lbCopy[i].Seeds) == 0 {
				lbCopy[i].Seeds = other.Seeds
			}
		}
	}
	sort.SliceStable(lbCopy, func(i, j int) bool { return lbCopy[i].Score > lbCopy[j].Score })
	sort.SliceStable(lfmCopy, func(i, j int) bool { return lfmCopy[i].Score > lfmCopy[j].Score })

	maxLB := int(math.Ceil(float64(n) * listenBrainzShare))
	seenArtist, seenAlbum := map[string]bool{}, map[string]bool{}
	var out []Suggestion

	peek := func(list *[]Suggestion) (Suggestion, bool) {
		for len(*list) > 0 {
			s := (*list)[0]
			a, k := score.ArtistKey(s.Artist), score.AlbumKey(s.Artist, s.Title)
			if seenArtist[a] || seenAlbum[k] {
				*list = (*list)[1:]
				continue
			}
			return s, true
		}
		return Suggestion{}, false
	}
	take := func(list *[]Suggestion) {
		s := (*list)[0]
		*list = (*list)[1:]
		seenArtist[score.ArtistKey(s.Artist)] = true
		seenAlbum[score.AlbumKey(s.Artist, s.Title)] = true
		out = append(out, s)
	}

	fromLB := 0
	for len(out) < n {
		lbNext, hasLB := peek(&lbCopy)
		lfmNext, hasLFM := peek(&lfmCopy)
		if !hasLB && !hasLFM {
			break
		}
		canLB := hasLB && (fromLB < maxLB || !hasLFM)
		chooseLB := false
		switch {
		case canLB && !hasLFM:
			chooseLB = true
		case canLB && hasLFM:
			if lbNext.Score != lfmNext.Score {
				chooseLB = lbNext.Score > lfmNext.Score
			} else {
				// Ties alternate, starting with ListenBrainz.
				chooseLB = len(out)%2 == 0
			}
		}
		if chooseLB {
			take(&lbCopy)
			fromLB++
		} else {
			take(&lfmCopy)
		}
	}
	return out
}

func httpsOnly(u string) string {
	if strings.HasPrefix(u, "https://") {
		return u
	}
	return ""
}

// uploadSuggestions sends the list to Navidrome's Download page with the desktop tools' upload key.
func uploadSuggestions(client *http.Client, baseURL, key string) func(context.Context, []Suggestion, time.Time) error {
	return func(ctx context.Context, picks []Suggestion, at time.Time) error {
		body, err := json.Marshal(struct {
			GeneratedAt time.Time    `json:"generatedAt"`
			Albums      []Suggestion `json:"albums"`
		}{at.UTC(), picks})
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, http.MethodPut,
			strings.TrimRight(baseURL, "/")+"/api/suggestions/upload", bytes.NewReader(body))
		if err != nil {
			return err
		}
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+key)
		resp, err := client.Do(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusNoContent {
			msg, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return fmt.Errorf("HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(msg)))
		}
		return nil
	}
}

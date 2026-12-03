package downloader

import (
	"cmp"
	"errors"
	"fmt"
	"math"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/navidrome/navidrome/model"
	"golang.org/x/text/unicode/norm"
)

const (
	// MaxSuggestions bounds an uploaded list; contrib/nowplaylist uploads a ranked candidate pool so
	// Navidrome can filter out owned albums and backfill as new albums are added.
	MaxSuggestions = 100
	// DefaultDisplaySuggestions is how many unowned picks GET /api/downloader/suggestions returns.
	DefaultDisplaySuggestions = 15

	suggestionAddedHalfLife  = 14 * 24 * time.Hour
	suggestionPlayedHalfLife = 30 * 24 * time.Hour
)

// Suggestions is the list of albums contrib/nowplaylist recommends from the listening history. The Download
// page shows it above the downloads, filtered against the current library and re-ordered by live likeliness.
type Suggestions struct {
	GeneratedAt time.Time        `json:"generatedAt"`
	Albums      []SuggestedAlbum `json:"albums"`
}

// SuggestedAlbum is one recommended album, not in the library when the list was made.
type SuggestedAlbum struct {
	Title      string `json:"title"`
	Artist     string `json:"artist"`
	Year       int    `json:"year,omitempty"`
	ArtworkURL string `json:"artworkUrl,omitempty"`
	// InfoURL is the album's page elsewhere (Last.fm or MusicBrainz), to read about it before adding it
	InfoURL string `json:"infoUrl,omitempty"`
	// Reason says why it was picked, e.g. "Similar to Geese and Fontaines D.C."
	Reason string `json:"reason,omitempty"`
	// Source is where the recommendation came from: "lastfm" or "listenbrainz"
	Source string `json:"source,omitempty"`
	// Score is the base likeliness score (0..1) assigned when the list was generated.
	Score float64 `json:"score,omitempty"`
	// Seeds are the library/listening artists that led to this pick, used to re-rank as the library changes.
	Seeds []string `json:"seeds,omitempty"`
}

var ErrInvalidSuggestions = errors.New("invalid suggestions")

// Validate checks an uploaded list: every album has a title and an artist, links are https, scores are valid,
// and the list isn't too long.
func (s Suggestions) Validate() error {
	if len(s.Albums) > MaxSuggestions {
		return fmt.Errorf("%w: more than %d albums", ErrInvalidSuggestions, MaxSuggestions)
	}
	for i, a := range s.Albums {
		if strings.TrimSpace(a.Title) == "" || strings.TrimSpace(a.Artist) == "" {
			return fmt.Errorf("%w: album %d has no title or artist", ErrInvalidSuggestions, i)
		}
		for _, u := range []string{a.ArtworkURL, a.InfoURL} {
			if u != "" && !strings.HasPrefix(u, "https://") {
				return fmt.Errorf("%w: album %d has a link that isn't https", ErrInvalidSuggestions, i)
			}
		}
		if math.IsNaN(a.Score) || math.IsInf(a.Score, 0) || a.Score < 0 {
			return fmt.Errorf("%w: album %d has an invalid score", ErrInvalidSuggestions, i)
		}
	}
	return nil
}

// FilterAndRankSuggestions removes albums that are already present in the library and re-orders the remaining
// picks by live likeliness: combining each pick's base discovery score with recent library additions, plays,
// favourites, and similar artists. If maxDisplay > 0, at most that many top picks are returned.
func FilterAndRankSuggestions(s Suggestions, albums model.Albums, artists model.Artists, now time.Time, maxDisplay int) Suggestions {
	out := Suggestions{
		GeneratedAt: s.GeneratedAt,
		Albums:      []SuggestedAlbum{},
	}
	if len(s.Albums) == 0 {
		return out
	}

	ownedKeys := make(map[string]bool, len(albums))
	ownedReleaseGroups := make(map[string]bool)
	artistActivity := make(map[string]float64)

	for _, al := range albums {
		if al.Missing {
			continue
		}
		allArtists := collectAlbumArtistNames(al, true)
		for _, ar := range allArtists {
			ownedKeys[AlbumKey(ar, al.Name)] = true
			if full := al.FullName(); full != "" && full != al.Name {
				ownedKeys[AlbumKey(ar, full)] = true
			}
		}
		if rg := strings.ToLower(strings.TrimSpace(al.MbzReleaseGroupID)); rg != "" {
			ownedReleaseGroups[rg] = true
		}

		// Compute activity contribution for the album's primary artist(s).
		addedAt := al.CreatedAt
		if addedAt.IsZero() {
			addedAt = al.ImportedAt
		}
		addedRecency := 0.0
		if !addedAt.IsZero() {
			age := max(time.Duration(0), now.Sub(addedAt))
			addedRecency = math.Exp2(-float64(age) / float64(suggestionAddedHalfLife))
		}
		playRecency := 0.0
		if al.PlayCount > 0 {
			w := math.Log1p(float64(al.PlayCount))
			if al.PlayDate != nil && !al.PlayDate.IsZero() {
				age := max(time.Duration(0), now.Sub(*al.PlayDate))
				w *= math.Exp2(-float64(age) / float64(suggestionPlayedHalfLife))
			} else {
				w *= 0.25
			}
			playRecency = w
		}
		starBonus := 0.0
		if al.Starred || al.Rating >= 4 {
			starBonus = 0.5
		}
		contrib := 0.15 + 1.2*addedRecency + 0.5*playRecency + starBonus

		primaryArtists := collectAlbumArtistNames(al, false)
		seenKeys := make(map[string]bool, len(primaryArtists))
		for _, ar := range primaryArtists {
			ak := ArtistKey(ar)
			if ak == "" || seenKeys[ak] {
				continue
			}
			seenKeys[ak] = true
			artistActivity[ak] += contrib
		}
	}

	for _, ar := range artists {
		if ar.Missing {
			continue
		}
		ak := ArtistKey(ar.Name)
		if ak == "" {
			continue
		}
		if ar.Starred || ar.Rating >= 4 {
			artistActivity[ak] += 0.5
		}
		if ar.PlayCount > 0 && ar.PlayDate != nil && !ar.PlayDate.IsZero() {
			age := max(time.Duration(0), now.Sub(*ar.PlayDate))
			artistActivity[ak] += 0.3 * math.Log1p(float64(ar.PlayCount)) * math.Exp2(-float64(age)/float64(suggestionPlayedHalfLife))
		}
	}

	maxActivity := 0.0
	for _, v := range artistActivity {
		if v > maxActivity {
			maxActivity = v
		}
	}
	normActivity := make(map[string]float64, len(artistActivity))
	if maxActivity > 0 {
		denom := math.Log1p(maxActivity)
		for k, v := range artistActivity {
			normActivity[k] = math.Log1p(v) / denom
		}
	}

	similarBoost := make(map[string]float64)
	for _, ar := range artists {
		if ar.Missing || len(ar.SimilarArtists) == 0 {
			continue
		}
		ak := ArtistKey(ar.Name)
		act := normActivity[ak]
		if act <= 0 {
			continue
		}
		for idx, sim := range ar.SimilarArtists {
			sk := ArtistKey(sim.Name)
			if sk == "" || sk == ak {
				continue
			}
			posWeight := 1.0 / (1.0 + 0.15*float64(idx))
			similarBoost[sk] += act * posWeight
		}
	}

	type scoredPick struct {
		album SuggestedAlbum
		score float64
	}
	ranked := make([]scoredPick, 0, len(s.Albums))
	n := len(s.Albums)
	for i, cand := range s.Albums {
		if ownedKeys[AlbumKey(cand.Artist, cand.Title)] {
			continue
		}
		if rg := extractReleaseGroupMBID(cand.InfoURL); rg != "" && ownedReleaseGroups[rg] {
			continue
		}

		base := cand.Score
		if base > 0 {
			if base > 1 {
				base = 1
			}
		} else {
			if n <= 1 {
				base = 1.0
			} else {
				base = 1.0 - 0.35*(float64(i)/float64(n-1))
			}
		}

		candArtistKey := ArtistKey(cand.Artist)
		direct := normActivity[candArtistKey]

		seeds := cand.Seeds
		if len(seeds) == 0 {
			seeds = seedsFromReason(cand.Reason)
		}
		seedRaw := 0.0
		seenSeed := make(map[string]bool, len(seeds))
		for _, seed := range seeds {
			sk := ArtistKey(seed)
			if sk == "" || sk == candArtistKey || seenSeed[sk] {
				continue
			}
			seenSeed[sk] = true
			seedRaw += normActivity[sk]
		}
		seedMatch := 1.0 - math.Exp(-1.8*seedRaw)
		simMatch := 1.0 - math.Exp(-1.5*similarBoost[candArtistKey])
		related := min(1.0, max(seedMatch, simMatch)+0.25*min(seedMatch, simMatch))

		liveAffinity := min(1.0, max(direct, 0.85*related)+0.15*min(direct, related))
		finalScore := 0.55*base + 0.45*liveAffinity

		ranked = append(ranked, scoredPick{album: cand, score: finalScore})
	}

	slices.SortStableFunc(ranked, func(a, b scoredPick) int {
		return cmp.Compare(b.score, a.score)
	})
	if maxDisplay > 0 && len(ranked) > maxDisplay {
		ranked = ranked[:maxDisplay]
	}

	out.Albums = make([]SuggestedAlbum, len(ranked))
	for i, r := range ranked {
		out.Albums[i] = r.album
	}
	return out
}

func collectAlbumArtistNames(al model.Album, includeTrackArtists bool) []string {
	var names []string
	if strings.TrimSpace(al.AlbumArtist) != "" {
		names = append(names, al.AlbumArtist)
	}
	for _, p := range al.Participants[model.RoleAlbumArtist] {
		if strings.TrimSpace(p.Name) != "" {
			names = append(names, p.Name)
		}
	}
	if includeTrackArtists || len(names) == 0 {
		for _, p := range al.Participants[model.RoleArtist] {
			if strings.TrimSpace(p.Name) != "" {
				names = append(names, p.Name)
			}
		}
	}
	return names
}

const mbReleaseGroupPrefix = "https://musicbrainz.org/release-group/"

func extractReleaseGroupMBID(infoURL string) string {
	if !strings.HasPrefix(infoURL, mbReleaseGroupPrefix) {
		return ""
	}
	rest := strings.TrimPrefix(infoURL, mbReleaseGroupPrefix)
	if i := strings.IndexAny(rest, "/?#"); i >= 0 {
		rest = rest[:i]
	}
	return strings.ToLower(strings.TrimSpace(rest))
}

// seedsFromReason extracts seed artist names from legacy suggestion reasons that predate explicit Seeds.
func seedsFromReason(reason string) []string {
	reason = strings.TrimSpace(reason)
	if strings.HasPrefix(reason, "Similar to ") {
		rest := strings.TrimPrefix(reason, "Similar to ")
		parts := strings.Split(rest, " and ")
		var out []string
		for _, p := range parts {
			if p = strings.TrimSpace(p); p != "" {
				out = append(out, p)
			}
		}
		return out
	}
	const playedPrefix = "You've played "
	if strings.HasPrefix(reason, playedPrefix) {
		rest := strings.TrimPrefix(reason, playedPrefix)
		if idx := strings.Index(rest, " times"); idx > 0 {
			before := strings.TrimSpace(rest[:idx])
			if sp := strings.LastIndexByte(before, ' '); sp > 0 {
				num := before[sp+1:]
				if isAllDigits(num) {
					if artist := strings.TrimSpace(before[:sp]); artist != "" {
						return []string{artist}
					}
				}
			}
		}
	}
	return nil
}

func isAllDigits(s string) bool {
	if s == "" {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// ArtistKey reduces an artist name for matching across Last.fm, ListenBrainz and the library: main artist
// only, lower case, no accents or punctuation, leading "the" dropped.
func ArtistKey(artist string) string {
	return strings.TrimPrefix(normalizeKey(mainArtist(artist)), "the ")
}

// AlbumKey matches an album across Last.fm, ListenBrainz and the library by artist and title, dropping
// edition decorations such as "(Deluxe Edition)", "[2011 Remaster]", ": Special Edition", or " EP".
func AlbumKey(artist, album string) string {
	return ArtistKey(artist) + "\x00" + normalizeKey(cleanAlbum(album))
}

var albumNoise = []string{
	"deluxe", "edition", "expanded", "anniversary", "remaster", "bonus",
	"version", "special", "explicit", "reissue", "complete", "standard",
	"international", "collector", "disc ", "cd ",
}

var albumNoiseExact = map[string]bool{
	"ep": true, "single": true, "explicit": true, "clean": true,
	"deluxe": true, "standard": true, "reissue": true, "remaster": true, "remastered": true,
}

func noisyAlbum(s string) bool {
	l := strings.TrimSpace(strings.ToLower(s))
	if albumNoiseExact[l] {
		return true
	}
	for _, n := range albumNoise {
		if strings.Contains(l, n) {
			return true
		}
	}
	return false
}

func cleanAlbum(t string) string {
	for _, pair := range [][2]string{{"(", ")"}, {"[", "]"}} {
		pos := 0
		for pos < len(t) {
			relI := strings.Index(t[pos:], pair[0])
			if relI < 0 {
				break
			}
			i := pos + relI
			relJ := strings.Index(t[i+1:], pair[1])
			if relJ < 0 {
				break
			}
			j := i + 1 + relJ
			if noisyAlbum(t[i+1 : j]) {
				t = strings.TrimSpace(t[:i] + " " + t[j+1:])
				pos = max(0, i)
			} else {
				pos = j + 1
			}
		}
	}
	for {
		trimmed := false
		for _, sep := range []string{" - ", ": "} {
			if i := strings.LastIndex(t, sep); i > 0 && noisyAlbum(t[i+len(sep):]) {
				t = strings.TrimSpace(t[:i])
				trimmed = true
			}
		}
		if !trimmed {
			break
		}
	}
	// "Bangarang EP" is the same release as "Bangarang"
	if l := strings.ToLower(t); strings.HasSuffix(l, " ep") && len(t) > 3 {
		t = strings.TrimSpace(t[:len(t)-3])
	}
	return t
}

func mainArtist(a string) string {
	l := strings.ToLower(a)
	for _, sep := range []string{" feat. ", " feat ", " ft. ", " featuring ", " & ", " x ", ", ", "; ", " / "} {
		if i := strings.Index(l, sep); i > 0 {
			return a[:i]
		}
	}
	return a
}

func normalizeKey(s string) string {
	var b strings.Builder
	space := false
	for _, r := range norm.NFKD.String(strings.ToLower(s)) {
		switch {
		case unicode.Is(unicode.Mn, r): // accents left over from NFKD
		case unicode.IsLetter(r) || unicode.IsDigit(r):
			if space && b.Len() > 0 {
				b.WriteByte(' ')
			}
			space = false
			b.WriteRune(r)
		case r == '&':
			if b.Len() > 0 {
				b.WriteString(" and")
			}
			space = true
		default:
			space = true
		}
	}
	return b.String()
}

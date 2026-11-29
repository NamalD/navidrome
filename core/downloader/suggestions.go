package downloader

import (
	"errors"
	"fmt"
	"strings"
	"time"
)

// MaxSuggestions bounds an uploaded list; contrib/nowplaylist sends about 15 albums a week.
const MaxSuggestions = 100

// Suggestions is the weekly list of albums contrib/nowplaylist recommends from the listening history. The Add
// Music page shows it above the search, so an album worth adding is a click away. Navidrome only stores the
// latest list.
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
}

var ErrInvalidSuggestions = errors.New("invalid suggestions")

// Validate checks an uploaded list: every album has a title and an artist, links are https, and the list isn't
// too long.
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
	}
	return nil
}

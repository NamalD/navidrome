// Package listenbrainz reads a user's collaborative-filtering recommendations from the ListenBrainz API
// (https://listenbrainz.readthedocs.io), with the recordings' artist and release from its metadata lookup. Both
// calls are public: no token is needed.
package listenbrainz

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const DefaultBaseURL = "https://api.listenbrainz.org"

// metadataBatch is how many recordings one metadata request asks about, to keep the URL short.
const metadataBatch = 25

type Client struct {
	BaseURL string
	HTTP    *http.Client
}

func NewClient() *Client {
	return &Client{BaseURL: DefaultBaseURL, HTTP: &http.Client{Timeout: 30 * time.Second}}
}

// Recommendation is a recording ListenBrainz expects the user to like, with its score (higher is better).
type Recommendation struct {
	RecordingMBID string  `json:"recording_mbid"`
	Score         float64 `json:"score"`
}

// Recommendations is /1/cf/recommendation/user/{user}/recording, best first. It is empty, not an error, while
// ListenBrainz has none for the user: it answers 204 until its model has run on their listens.
func (c *Client) Recommendations(ctx context.Context, user string, count int) ([]Recommendation, error) {
	var resp struct {
		Payload struct {
			MBIDs []Recommendation `json:"mbids"`
		} `json:"payload"`
	}
	path := "/1/cf/recommendation/user/" + url.PathEscape(user) + "/recording?count=" + strconv.Itoa(count)
	found, err := c.get(ctx, path, &resp)
	if err != nil || !found {
		return nil, err
	}
	return resp.Payload.MBIDs, nil
}

// Recording is what ListenBrainz knows about a recording: its artist credit, title, and the release it suggests
// for it.
type Recording struct {
	Artist           string
	Title            string
	Release          string
	ReleaseArtist    string // the release's album artist, which can differ from the recording's
	ReleaseMBID      string
	ReleaseGroupMBID string
	CoverReleaseMBID string // the release whose cover art the Cover Art Archive has, when there is one
	Year             int
}

// Recordings is /1/metadata/recording for these MBIDs. Recordings it doesn't know are left out of the map.
func (c *Client) Recordings(ctx context.Context, mbids []string) (map[string]Recording, error) {
	out := map[string]Recording{}
	for start := 0; start < len(mbids); start += metadataBatch {
		end := min(start+metadataBatch, len(mbids))
		var resp map[string]struct {
			Artist struct {
				Name string `json:"name"`
			} `json:"artist"`
			Recording struct {
				Name string `json:"name"`
			} `json:"recording"`
			Release struct {
				Name             string `json:"name"`
				AlbumArtistName  string `json:"album_artist_name"`
				MBID             string `json:"mbid"`
				ReleaseGroupMBID string `json:"release_group_mbid"`
				CAAReleaseMBID   string `json:"caa_release_mbid"`
				Year             int    `json:"year"`
			} `json:"release"`
		}
		q := url.Values{"recording_mbids": {strings.Join(mbids[start:end], ",")}, "inc": {"artist release"}}
		if _, err := c.get(ctx, "/1/metadata/recording/?"+q.Encode(), &resp); err != nil {
			return nil, err
		}
		for id, m := range resp {
			out[id] = Recording{
				Artist: m.Artist.Name, Title: m.Recording.Name,
				Release: m.Release.Name, ReleaseArtist: m.Release.AlbumArtistName,
				ReleaseMBID: m.Release.MBID, ReleaseGroupMBID: m.Release.ReleaseGroupMBID,
				CoverReleaseMBID: m.Release.CAAReleaseMBID, Year: m.Release.Year,
			}
		}
	}
	return out, nil
}

// get decodes a JSON answer into out. It reports false, with no error, for 204 No Content.
func (c *Client) get(ctx context.Context, path string, out any) (bool, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(c.BaseURL, "/")+path, nil)
	if err != nil {
		return false, err
	}
	req.Header.Set("User-Agent", "nowplaylist/0.1")
	resp, err := c.HTTP.Do(req)
	if err != nil {
		return false, err
	}
	defer resp.Body.Close()
	switch {
	case resp.StatusCode == http.StatusNoContent:
		return false, nil
	case resp.StatusCode != http.StatusOK:
		return false, fmt.Errorf("listenbrainz %s: HTTP %d", strings.SplitN(path, "?", 2)[0], resp.StatusCode)
	}
	if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
		return false, fmt.Errorf("reading listenbrainz response: %w", err)
	}
	return true, nil
}

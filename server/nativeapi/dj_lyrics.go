package nativeapi

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"

	"github.com/Masterminds/squirrel"
	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model"
)

// djLyrics is one song's lyrics as GET /dj/upload/lyrics serves them to contrib/djanalysis.
type djLyrics struct {
	SHA256 string `json:"sha256"` // of Text, so the desktop redoes a song's lyric mood only when its lyrics change
	Lang   string `json:"lang,omitempty"`
	Text   string `json:"text"`
}

// getDJLyrics lists the plain lyrics of every present song that has any: those in its tags, else those the
// background fetcher stored (media_file_fetched_lyrics). Only the first lyrics of a song are used (a song can
// carry a translation as a second one), one line per lyric line, without timestamps. Songs without lyrics are
// left out. It reads only the database, unlike getLyricsBySongId, which asks the lyrics plugins live.
func (api *Router) getDJLyrics(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	songs, err := api.ds.MediaFile(ctx).GetAll(model.QueryOptions{Filters: squirrel.Eq{"media_file.missing": false}})
	if err != nil {
		log.Error(ctx, "Error listing songs for DJ lyrics", err)
		http.Error(w, "Internal server error", http.StatusInternalServerError)
		return
	}
	res := make(map[string]djLyrics, len(songs))
	for _, mf := range songs {
		if mf.Missing {
			continue
		}
		if l, ok := songLyrics(mf); ok {
			res[mf.ID] = l
		}
	}
	writeJSON(w, r, res)
}

// songLyrics returns the song's lyrics from its tags, else from the fetched ones; ok is false when it has none.
func songLyrics(mf model.MediaFile) (djLyrics, bool) {
	for _, raw := range []string{mf.Lyrics, mf.FetchedLyrics} {
		if raw == "" || raw == "[]" {
			continue
		}
		var list model.LyricList
		if err := json.Unmarshal([]byte(raw), &list); err != nil || len(list) == 0 {
			continue
		}
		lines := make([]string, 0, len(list[0].Line))
		for _, ln := range list[0].Line {
			lines = append(lines, strings.TrimSpace(ln.Value))
		}
		text := strings.TrimSpace(strings.Join(lines, "\n"))
		if text == "" {
			continue
		}
		sum := sha256.Sum256([]byte(text))
		return djLyrics{SHA256: hex.EncodeToString(sum[:]), Lang: list[0].Lang, Text: text}, true
	}
	return djLyrics{}, false
}

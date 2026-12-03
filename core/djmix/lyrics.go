package djmix

import (
	"math"
	"sort"
)

// ModeLyrical is the planner mode that picks the next song by how close its lyrics' mood is to the songs just
// played, instead of by how close it sounds. Tempo and key still count a little, so the mixer can blend; the
// sound similarity, the audio mood penalties, the energy wave and mood walks are not used.
const ModeLyrical = "lyrical"

// minLyricalPool is the fewest songs with lyric mood a lyrical pick chooses among. With fewer left (or no lyric
// mood to start from) the planner uses the normal mode for that pick, and the plan says so in Mode.
const minLyricalPool = 20

// Lyrical mode weights: lyric mood dominates; tempo and key only keep the transitions mixable.
const (
	lyricWeight = 0.70
	lyricTempo  = 0.15
	lyricKey    = 0.15
	// lyricVocal scales the vocal clash left in the chosen transition (planTransition's penalty, up to 0.2).
	lyricVocal = 0.5
)

// LyricsMood is a song's lyric mood from contrib/djanalysis (`djanalysis lyrics`): an English description of the
// feeling of its lyrics, written by an LLM, embedded; and the LLM's valence and arousal. Songs without lyrics
// (instrumentals, or only an "Instrumental" placeholder) have none.
//
// Lyrical mode scores only the description embedding. In a blind comparison on the library (2026-12-03, Claude
// ranking which candidate's lyrics follow an anchor best; `djanalysis lyrics-eval`), the embedding's nearest song
// scored 0.66-0.73, the raw-lyrics embedding's 0.60, and mixing in valence/arousal closeness, even at 15%,
// 0.38-0.57. Valence and arousal are kept for the feedback features and for display.
type LyricsMood struct {
	SHA256      string    `json:"sha256"`             // of the lyrics text it was made from
	Valence     float64   `json:"valence"`            // -1 (despair) .. +1 (joy)
	Arousal     float64   `json:"arousal"`            // -1 (calm) .. +1 (intense)
	Language    string    `json:"language,omitempty"` // of the lyrics
	Themes      []string  `json:"themes,omitempty"`   // for display only
	Description string    `json:"description,omitempty"`
	Embedding   []float64 `json:"embedding"` // of Description (unit length after ParseAnalysis)
}

// hasLyricsMood reports whether a song can take part in a lyrical pick.
func (a *Analysis) hasLyricsMood() bool {
	return a.LyricsMood != nil && len(a.LyricsMood.Embedding) > 0
}

// sessionLyrics is the lyric mood to stay close to: the current song's description embedding, with the recent
// history pulling a little, as sessionSound does for the sound. When the current song has no lyrics, the latest
// songs with lyrics before it stand in. ok is false when none of them has any.
func sessionLyrics(lib map[string]*Analysis, a *Analysis, history []string) ([]float64, bool) {
	const recent = 3
	var centroid []float64
	var wsum float64
	add := func(m *LyricsMood, w float64) {
		if centroid == nil {
			centroid = make([]float64, len(m.Embedding))
		}
		if len(m.Embedding) != len(centroid) {
			return
		}
		for i, v := range m.Embedding {
			centroid[i] += w * v
		}
		wsum += w
	}
	if a.hasLyricsMood() {
		add(a.LyricsMood, 1)
	}
	taken := 0
	for i := len(history) - 1; i >= 0 && taken < recent; i-- {
		h := lib[history[i]]
		if h == nil || !h.hasLyricsMood() {
			continue
		}
		w := 0.3
		if wsum == 0 {
			w = 1 // the current song has no lyrics: the latest song with lyrics leads
		}
		add(h.LyricsMood, w)
		taken++
	}
	return centroid, wsum > 0
}

// rankOf returns sim's rank among sorted sims as 0..1 (ties share one), so a similarity is comparable with the
// other scores whatever the embedding's spread.
func rankOf(sorted []float64, sim float64) float64 {
	if len(sorted) <= 1 {
		return 0.5
	}
	below := sort.SearchFloat64s(sorted, sim)
	equal := sort.SearchFloat64s(sorted, math.Nextafter(sim, math.Inf(1))) - below
	return (float64(below) + float64(equal-1)/2) / float64(len(sorted)-1)
}

// lyricalTotal is a candidate's score in lyrical mode, before novelty and the spacing and short-track penalties.
func lyricalTotal(lyric, tempo, key, vocalPenalty float64) float64 {
	return math.Max(0, lyricWeight*lyric+lyricTempo*tempo+lyricKey*key-lyricVocal*vocalPenalty)
}

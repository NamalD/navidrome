package djmix

import (
	"math"
	"sort"
)

// lyricShare is the part of the similarity weight lyric mood takes when both the session and the candidate have
// one; the sound keeps the rest. A song without lyrics (or after a session without any) is compared on sound
// alone. Lyric mood rides along the sound instead of replacing it: a planner mode that picked by lyric mood alone
// (2026-12-03) put songs whose lyrics matched after songs that felt nothing alike (a furious hardcore song into a
// loose, hazy rock one).
const lyricShare = 1.0 / 3

// LyricsMood is a song's lyric mood from contrib/djanalysis (`djanalysis lyrics`): an English description of the
// feeling of its lyrics, written by an LLM, embedded; and the LLM's valence and arousal. Songs without lyrics
// (instrumentals, or only an "Instrumental" placeholder) have none.
//
// The planner compares songs by the description embedding. In a blind comparison on the library (2026-12-03,
// Claude ranking which candidate's lyrics follow an anchor best; `djanalysis lyrics-eval`), the embedding's nearest
// song scored 0.66-0.73, the raw-lyrics embedding's 0.60, and mixing valence/arousal closeness into the similarity,
// even at 15%, 0.38-0.57. So valence is not part of the similarity; it guards against big emotional jumps instead
// (valenceJumpPenalty). Arousal is kept for the feedback features and for display.
type LyricsMood struct {
	SHA256      string    `json:"sha256"`             // of the lyrics text it was made from
	Valence     float64   `json:"valence"`            // -1 (despair) .. +1 (joy)
	Arousal     float64   `json:"arousal"`            // -1 (calm) .. +1 (intense)
	Language    string    `json:"language,omitempty"` // of the lyrics
	Themes      []string  `json:"themes,omitempty"`   // for display only
	Description string    `json:"description,omitempty"`
	Embedding   []float64 `json:"embedding"` // of Description (unit length after ParseAnalysis)
}

// hasLyricsMood reports whether a song has a lyric mood to compare.
func (a *Analysis) hasLyricsMood() bool {
	return a.LyricsMood != nil && len(a.LyricsMood.Embedding) > 0
}

// The valence guard: a candidate whose lyric valence is far from the current song's loses score, so a boastful,
// on-top song is not followed by a menacing, despairing one just because both are "aggressive" (2026-12-03:
// HUMBLE. into Guillotine, picked by sound, valence +0.25 to -0.55; Disgruntled into Dark Distance, picked by
// lyric mood, +0.05 to -0.85). Judged blind by Claude on the lyrics where the guard changed the first pick: picking
// by sound, the guarded pick won 30 of 40; picking by lyric mood, 21 of 40 (no loss).
const (
	valenceJumpFree = 0.4  // a valence difference up to this costs nothing
	valenceJumpFull = 0.8  // from this difference on, the full penalty applies
	valenceJumpMax  = 0.25 // enough to drop a candidate well out of the top few

	// Upward lyric arousal guard: stepping down in intensity (cooling off) feels natural, while sudden
	// upward spikes (e.g. a subdued, haunting track jumping into a hyped banger) feel jarring.
	arousalJumpFree = 0.30
	arousalJumpFull = 0.70
	arousalJumpMax  = 0.18
)

// lyricRef is the song a candidate's lyrics are set against: the current song, or, when that has no lyric mood
// (an instrumental), the song before it. nil when neither has one.
func lyricRef(lib map[string]*Analysis, curID string, history []string) *Analysis {
	if ref := lib[curID]; ref != nil && ref.hasLyricsMood() {
		return ref
	}
	if n := len(history); n > 0 {
		if h := lib[history[n-1]]; h != nil && h.hasLyricsMood() {
			return h
		}
	}
	return nil
}

// valenceJumpPenalty is the valence guard's penalty for cand after lyricRef. 0 when either has no lyric mood.
func valenceJumpPenalty(lib map[string]*Analysis, curID string, history []string, cand *Analysis) float64 {
	ref := lyricRef(lib, curID, history)
	if ref == nil || !cand.hasLyricsMood() {
		return 0
	}
	d := math.Abs(cand.LyricsMood.Valence - ref.LyricsMood.Valence)
	return valenceJumpMax * clamp01((d-valenceJumpFree)/(valenceJumpFull-valenceJumpFree))
}

// arousalJumpPenalty penalises sharp upward jumps in lyric arousal (calm -> intense) from lyricRef into cand.
// Downward drops (cooling off) cost nothing; 0 when either song has no lyric mood.
func arousalJumpPenalty(lib map[string]*Analysis, curID string, history []string, cand *Analysis) float64 {
	ref := lyricRef(lib, curID, history)
	if ref == nil || !cand.hasLyricsMood() {
		return 0
	}
	jump := cand.LyricsMood.Arousal - ref.LyricsMood.Arousal
	if jump <= arousalJumpFree {
		return 0
	}
	return arousalJumpMax * clamp01((jump-arousalJumpFree)/(arousalJumpFull-arousalJumpFree))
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

// blendSimilarity is the similarity a candidate is scored on: its sound rank, with lyricShare of it taken by its
// lyric rank when it has one (hasLyric).
func blendSimilarity(soundRank, lyricRank float64, hasLyric bool) float64 {
	if !hasLyric {
		return soundRank
	}
	return (1-lyricShare)*soundRank + lyricShare*lyricRank
}

// lyricRanks ranks the candidates that have a lyric mood by its similarity to the session's (centroid), 0..1
// among themselves; ok[i] is false for a candidate without one, or for all when centroid is nil.
func lyricRanks(centroid []float64, cands []*Analysis) (ranks []float64, ok []bool) {
	ranks, ok = make([]float64, len(cands)), make([]bool, len(cands))
	if centroid == nil {
		return ranks, ok
	}
	var sims []float64
	for _, b := range cands {
		if b.hasLyricsMood() {
			sims = append(sims, cosine(centroid, b.LyricsMood.Embedding))
		}
	}
	sort.Float64s(sims)
	for i, b := range cands {
		if b.hasLyricsMood() {
			ranks[i], ok[i] = rankOf(sims, cosine(centroid, b.LyricsMood.Embedding)), true
		}
	}
	return ranks, ok
}

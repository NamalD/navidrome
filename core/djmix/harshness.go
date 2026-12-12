package djmix

import "math"

// The vocal harshness guard: a per-song 0..1 score from the Demucs vocal stem (0 = clean/rapped/laid-back,
// 1 = screamed). Penalises big steps in vocal delivery in either direction so a screamed hardcore track is not
// followed by a laid-back alt-rock song (e.g. Every Time I Die "Dark Distance" -> Smashing Pumpkins "Cherub Rock",
// where sound, audio mood, and text-only lyric mood all read alike) and vice versa.
const (
	harshnessJumpFree = 0.30 // differences up to this cost nothing (clean, rapped, mildly shouted stay free)
	harshnessJumpFull = 0.65 // from this difference on, the full penalty applies
	harshnessJumpMax  = 0.35 // strong enough to push a screamed <-> laid-back mismatch out of topChoices
)

// hasVocalHarshness reports whether a song has a measured vocal harshness score (nil for instrumentals or
// songs whose stems have not been scored yet).
func (a *Analysis) hasVocalHarshness() bool {
	return a != nil && a.VocalHarshness != nil
}

// harshnessRef is the song a candidate's vocal delivery is compared against: the current song, or, when that
// has no vocal harshness score (e.g. an instrumental bridge), the song before it. nil when neither has one.
func harshnessRef(lib map[string]*Analysis, curID string, history []string) *Analysis {
	if ref := lib[curID]; ref.hasVocalHarshness() {
		return ref
	}
	if n := len(history); n > 0 {
		if h := lib[history[n-1]]; h.hasVocalHarshness() {
			return h
		}
	}
	return nil
}

// vocalHarshnessJumpPenalty returns the penalty (0..harshnessJumpMax) for a large step in vocal harshness
// between harshnessRef and cand. 0 when either song has no vocal harshness score.
func vocalHarshnessJumpPenalty(lib map[string]*Analysis, curID string, history []string, cand *Analysis) float64 {
	ref := harshnessRef(lib, curID, history)
	if !ref.hasVocalHarshness() || !cand.hasVocalHarshness() {
		return 0
	}
	d := math.Abs(*cand.VocalHarshness - *ref.VocalHarshness)
	return harshnessJumpMax * clamp01((d-harshnessJumpFree)/(harshnessJumpFull-harshnessJumpFree))
}

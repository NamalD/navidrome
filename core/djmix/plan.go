package djmix

import (
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"sort"
	"strings"
	"time"
)

// TrackStats carries per-user listening history for one track, used to balance novelty (unheard songs)
// and familiarity while avoiding recently played tracks.
type TrackStats struct {
	PlayCount  int64
	LastPlayed time.Time
}

// Transition types (smooth & musical palette).
const (
	// Blend overlaps two songs for Bars bars, beatmatched, with a 3-band EQ blend (bass swap, gentle mid carve,
	// high-shelf handoff).
	Blend = "blend"
	// Filter overlaps two beatmatched songs while sweeping a resonant high-pass filter on A (and opening B cleanly).
	Filter = "filter"
	// Reverb washes A out into a high-passed stereo reverb tail while B enters on the next phrase downbeat.
	Reverb = "reverb"
	// Echo cuts A on a downbeat into a tempo-synced echo tail while B starts a bar later.
	Echo = "echo"
	// Cut switches cleanly on a phrase downbeat with a short de-click crossfade (e.g. out of a breakdown into a strong entry).
	Cut = "cut"
	// Fade crossfades smoothly (with a gentle outgoing LPF) for beatless or rubato tracks.
	Fade = "fade"
	// Duck rhythmically ducks/pumps A on every beat so B's groove punches cleanly through before handover.
	Duck = "duck"
	// StemBlend overlaps beatmatched songs using cached intro/outro vocal and instrumental stem clips (Phase 3).
	StemBlend = "stem_blend"
)

const (
	// MaxRateChange is how far the next song may be sped up or slowed down to match the current one's tempo.
	MaxRateChange = 0.08
	// MaxSemitones is how far the next song may be transposed to fit the current key.
	MaxSemitones = 1
	blendBars    = 16
	minBlendBars = 4
	// maxBlendSeconds is the longest a blend should last.
	maxBlendSeconds = 32.0
	fadeSeconds     = 12.0
	echoBars        = 2
	reverbBars      = 2
	defaultReturn   = 8
	topChoices      = 5
)

// LoopSpec asks the mixer to repeat a clean beat-aligned segment during a transition.
type LoopSpec struct {
	Start   float64 `json:"start"`
	End     float64 `json:"end"`
	Repeats int     `json:"repeats"`
}

// Transition says how the player moves from the current song (A) to the next (B). Times are seconds into
// each song as recorded (the player maps them through its own rate). Rate and Semitones apply to B from
// InStart on. Once the transition finishes the player returns B's rate to 1.0, easing it over ReturnBars bars
// (stepping straight there when the rate is within 0.5% of 1.0), so the rest of B plays untouched; the
// transposition stays.
type Transition struct {
	Type          string    `json:"type"`
	OutStart      float64   `json:"outStart"` // in A: where the transition begins (a downbeat, for beat-aligned mixes)
	OutEnd        float64   `json:"outEnd"`   // in A: where A is gone
	InStart       float64   `json:"inStart"`  // in B: where B starts (downbeat or skipped-intro phrase; 0 for fades)
	Bars          int       `json:"bars,omitempty"`
	BeatsPerBar   int       `json:"beatsPerBar,omitempty"`
	Rate          float64   `json:"rate"`
	Semitones     int       `json:"semitones"`
	BassSwapAt    float64   `json:"bassSwapAt,omitempty"`    // fraction of the transition
	SoftBassSwap  bool      `json:"softBassSwap,omitempty"`  // glide bass smoothly over 2 bars when B enters without drums
	EchoBeat      float64   `json:"echoBeat,omitempty"`      // seconds in A between echoes
	FilterDir     string    `json:"filterDir,omitempty"`     // "hpf_out" or "lpf_in"
	ReverbSeconds float64   `json:"reverbSeconds,omitempty"` // tail length for reverb wash
	LoopOut       *LoopSpec `json:"loopOut,omitempty"`       // optional instrumental outro loop on A
	LoopIn        *LoopSpec `json:"loopIn,omitempty"`        // optional instrumental intro loop on B
	ReturnBars    int       `json:"returnBars,omitempty"`    // bars after handover to ease B's rate back to 1.0
	StemMode      string    `json:"stemMode,omitempty"`      // "vocal_carry", "vocal_mute", or "vocal_tease" (Phase 3)
	DuckDepth     float64   `json:"duckDepth,omitempty"`     // 0..1 rhythmic beat-ducking depth for "duck" transitions
}

// Score explains a choice.
type Score struct {
	Total      float64 `json:"total"`
	Similarity float64 `json:"similarity"` // rank of B's sound among the candidates, 0..1
	Tempo      float64 `json:"tempo"`
	Key        float64 `json:"key"`
	Energy     float64 `json:"energy,omitempty"`
	Novelty    float64 `json:"novelty,omitempty"`
	VocalFlow  float64 `json:"vocalFlow,omitempty"` // 0..1 rhythmic vocal cadence alignment when both tracks carry vocals
	Lyric      float64 `json:"lyric,omitempty"`     // rank of B's lyric mood among the candidates with one, 0..1
	// ValenceJump is what the valence guard took off Total (0..0.25) for a big jump in lyric valence.
	ValenceJump float64 `json:"valenceJump,omitempty"`
	// ArousalJump is what the upward lyric arousal guard took off Total (0..0.18).
	ArousalJump float64 `json:"arousalJump,omitempty"`
	// VocalHarshnessJump is what the vocal-delivery guard took off Total (0..0.35) for a big step in harshness.
	VocalHarshnessJump float64 `json:"vocalHarshnessJump,omitempty"`
	vocalPenalty       float64
	flowAdj            float64
}

// Plan is the planner's answer: the next song and how to get there.
type Plan struct {
	SongID     string     `json:"songId"`
	Transition Transition `json:"transition"`
	Score      Score      `json:"score"`
	// Explain says why the song was picked; only when the request asked for it (Request.Explain).
	Explain *Explanation `json:"explain,omitempty"`
}

// Request describes the mix so far.
type Request struct {
	Current        string                // the song playing
	Rate           float64               // its playback rate (1 = as recorded)
	Semitones      int                   // its transposition
	Exclude        []string              // songs not to choose: everything already played or queued
	History        []string              // the songs played before Current, latest last, to keep the set's sound coherent
	LastTransition string                // previous transition type, used to encourage variety
	AllowedTypes   []string              // optional allowlist of transition types (empty = all allowed)
	Stats          map[string]TrackStats // optional per-user play counts & last-played times
	Now            time.Time             // reference clock for recent-play cooldown (defaults to time.Now())
	Explain        bool                  // fill Plan.Explain
}

var ErrNotAnalysed = errors.New("the current song has not been analysed")
var ErrNoCandidates = errors.New("no song left to mix into")
var ErrNextNotAnalysed = errors.New("the next song has not been analysed")

// Choose picks the next song from lib (song ID to analysis) among those allowed reports true for, and plans the
// transition: at random among the best few of Rank, weighted towards the best, so the same start gives
// different sets.
func Choose(lib map[string]*Analysis, req Request, rnd *rand.Rand, allowed func(id string) bool) (*Plan, error) {
	ranked, err := Rank(lib, req)
	if err != nil {
		return nil, err
	}
	var top []Plan
	if req.Explain {
		// Rank and list runners-up among the songs this user could get, not the whole analysed library.
		visible := ranked[:0:0]
		for _, p := range ranked {
			if allowed == nil || allowed(p.SongID) {
				visible = append(visible, p)
			}
		}
		for i := range visible {
			rankAgainst(lib, visible, i)
			visible[i].Explain.How = HowNext
			visible[i].Explain.PickedFrom = min(topChoices, len(visible))
		}
		top = visible[:min(topChoices, len(visible))]
	} else {
		for _, p := range ranked {
			if allowed == nil || allowed(p.SongID) {
				top = append(top, p)
				if len(top) == topChoices {
					break
				}
			}
		}
	}
	if len(top) == 0 {
		return nil, ErrNoCandidates
	}
	var sum float64
	for _, p := range top {
		sum += weight(p.Score.Total)
	}
	pick := rnd.Float64() * sum
	for _, p := range top {
		pick -= weight(p.Score.Total)
		if pick <= 0 {
			return &p, nil
		}
	}
	return &top[len(top)-1], nil
}

// Rank scores every song that may follow the current one, on sound and lyric mood similarity, tempo and key, best
// first.
func Rank(lib map[string]*Analysis, req Request) ([]Plan, error) {
	a := lib[req.Current]
	if a == nil {
		return nil, ErrNotAnalysed
	}
	if req.Rate <= 0 {
		req.Rate = 1
	}
	excluded := map[string]bool{req.Current: true}
	for _, id := range req.Exclude {
		excluded[id] = true
	}
	// Different versions of a song played (a live take after the studio one) count as repeats.
	playedNames := map[string]bool{songName(a): true}
	for _, id := range append(append([]string{}, req.Exclude...), req.History...) {
		if p := lib[id]; p != nil {
			playedNames[songName(p)] = true
		}
	}
	centroid := sessionSound(lib, a, req.History)

	var cands []rankCand
	for id, b := range lib {
		if excluded[id] || playedNames[songName(b)] || b.Duration < 30 {
			continue
		}
		cands = append(cands, rankCand{id: id, b: b, sim: cosine(centroid, b.Embedding)})
	}
	if len(cands) == 0 {
		return nil, ErrNoCandidates
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now()
	}
	lyricCentroid, _ := sessionLyrics(lib, a, req.History)
	ref := lyricRef(lib, req.Current, req.History)
	hRef := harshnessRef(lib, req.Current, req.History)
	candSongs := make([]*Analysis, len(cands))
	for i, c := range cands {
		candSongs[i] = c.b
	}
	lyricRank, hasLyric := lyricRanks(lyricCentroid, candSongs)
	sims := make([]float64, len(cands))
	for i, c := range cands {
		sims[i] = c.sim
	}
	sort.Float64s(sims)

	plans := make([]Plan, len(cands))
	for i, c := range cands {
		// Similarity as a rank (ties share one), so it is comparable with the other scores whatever the
		// embedding's spread.
		rank := rankOf(sims, c.sim)
		if len(c.b.Embedding) == 0 || len(centroid) == 0 {
			rank = 0
		}
		p := planFor(a, c.id, c.b, req, blendSimilarity(rank, lyricRank[i], hasLyric[i]), 0)
		p.Score.Similarity, p.Score.Lyric = rank, lyricRank[i]
		divPen := diversityPenalty(lib, req.Current, req.History, req.Exclude, c.b)
		whiplash, short := moodWhiplashPenalty(lib, req.Current, req.History, c.b), shortTrackPenalty(c.b)
		vPen := valenceJumpPenalty(lib, req.Current, req.History, c.b)
		aPen := arousalJumpPenalty(lib, req.Current, req.History, c.b)
		hPen := vocalHarshnessJumpPenalty(lib, req.Current, req.History, c.b)
		novAdj := noveltyAdjustment(req.Stats, now, req.Current, req.History, c.id)
		p.Score.Novelty, p.Score.ValenceJump, p.Score.ArousalJump, p.Score.VocalHarshnessJump = novAdj, vPen, aPen, hPen
		p.Score.Total = clamp01(p.Score.Total + novAdj - divPen - whiplash - short - vPen - aPen - hPen)
		p.Explain.splitSound(a, c.b, ref, rank, lyricRank[i], hasLyric[i])
		p.Explain.adjustments(novAdj, divPen, whiplash, short)
		p.Explain.valenceJump(vPen, ref, c.b)
		p.Explain.arousalJump(aPen, ref, c.b)
		p.Explain.vocalHarshnessJump(hPen, hRef, c.b)
		plans[i] = p
	}
	sortPlans(plans)
	return plans, nil
}

// rankCand is a song that may follow the current one, with its sound similarity to the session.
type rankCand struct {
	id  string
	b   *Analysis
	sim float64
}

// sortPlans orders plans best first, by song ID among equals so the order is stable.
func sortPlans(plans []Plan) {
	sort.Slice(plans, func(i, j int) bool {
		if plans[i].Score.Total != plans[j].Score.Total {
			return plans[i].Score.Total > plans[j].Score.Total
		}
		return plans[i].SongID < plans[j].SongID
	})
}

// PlanTo plans the transition from the current song into a given one (one the user queued), whatever its score.
func PlanTo(lib map[string]*Analysis, req Request, id string) (*Plan, error) {
	a := lib[req.Current]
	if a == nil {
		return nil, ErrNotAnalysed
	}
	b := lib[id]
	if b == nil {
		return nil, ErrNextNotAnalysed
	}
	if req.Rate <= 0 {
		req.Rate = 1
	}
	p := planFor(a, id, b, req, math.Max(0, cosine(a.Embedding, b.Embedding)), 0)
	if p.Explain != nil {
		for i, f := range p.Explain.Factors {
			if f.Name == "sound" {
				// PlanTo scores raw sound similarity to the song before, not a rank among candidates.
				p.Explain.Factors[i].Label = fmt.Sprintf("Sound (style and texture) next to the song before: similarity %.2f of 1", *f.Score)
				p.Explain.Factors[i].Details = soundDetails(a, b)[1:]
			}
		}
		p.Explain.How = HowQueued
		p.Explain.Total = round3(p.Score.Total)
	}
	return &p, nil
}

func planFor(a *Analysis, id string, b *Analysis, req Request, similarity float64, energyDelta float64) Plan {
	aKey := a.Key.Shifted(req.Semitones)
	semis, keyScore := bestShift(aKey, b.Key, energyDelta, req.Semitones)
	t, tempoScore, vocalPenalty := planTransition(a, b, req.Rate, keyScore, req.LastTransition, req.AllowedTypes)
	isBeatmatched := t.Type == Blend || t.Type == Filter || t.Type == Duck || t.Type == StemBlend
	if isBeatmatched {
		t.Semitones = semis
	} else {
		// Non-beatmatched transitions (echo, reverb, cut, fade) do not pitch-shift B,
		// so score key compatibility on B's unshifted key rather than an unapplied shift.
		semis = 0
		t.Semitones = 0
		keyScore = unshiftedKeyScore(aKey, b.Key, energyDelta)
	}
	flow, hasFlow := vocalFlowScore(a, b)
	flowAdj := 0.0
	if hasFlow && isBeatmatched {
		if flow >= 0.65 {
			flowAdj = 0.08 * clamp01((flow-0.65)/0.35)
		} else if flow < 0.45 && vocalPenalty > 0.04 {
			flowAdj = -0.05 * clamp01((0.45-flow)/0.45)
		}
	}
	total := 0.45*similarity + 0.30*tempoScore + 0.25*keyScore - vocalPenalty + flowAdj
	if total < 0 {
		total = 0
	}
	sc := Score{
		Similarity:   similarity,
		Tempo:        tempoScore,
		Key:          keyScore,
		Energy:       b.trackEnergy(),
		Total:        total,
		vocalPenalty: vocalPenalty,
		flowAdj:      flowAdj,
	}

	if hasFlow {
		sc.VocalFlow = math.Round(flow*1000) / 1000
	}
	var explain *Explanation
	if req.Explain {
		explain = &Explanation{}
		explain.baseFactors(a, b, req, similarity, tempoScore, keyScore, vocalPenalty, flowAdj, semis, isBeatmatched)
	}
	return Plan{
		SongID:     id,
		Transition: t,
		Score:      sc,
		Explain:    explain,
	}
}

func typeAllowed(allowed []string, trType string) bool {
	return len(allowed) == 0 || slices.Contains(allowed, trType)
}

// weight makes the best of the top few much likelier than the fifth.
func weight(score float64) float64 { return math.Pow(math.Max(score, 0.01), 4) }

// planTransition works out how to move from a (playing at rateA) into b, and scores tempo fit and vocal clash.
func planTransition(a, b *Analysis, rateA float64, keyScore float64, lastTransition string, allowedTypes []string) (Transition, float64, float64) {
	if !a.beatmatchable() || !b.beatmatchable() {
		score := 0.5
		switch {
		case !a.beatmatchable() && !b.beatmatchable():
			score = 0.8 // ambient into ambient
		case a.beatmatchable():
			score = 0.3 // leaving the beat behind
		}
		dur := adaptiveFadeSeconds(a)
		end := a.audibleEnd()
		start := math.Max(0, end-dur)
		return Transition{Type: Fade, OutStart: start, OutEnd: end, InStart: b.audibleStart(), Rate: 1}, score, 0
	}

	bpbA := a.beatsPerBar()
	bpbB := b.beatsPerBar()
	rate := matchRate(a.BPM*rateA, b.BPM)
	off := math.Abs(rate - 1)
	inBar := inPhrase(b)
	inStart := b.Downbeats[inBar]

	// Never beatmatch mismatched meters (e.g. 4/4 into 3/4) or large tempo jumps (> ±8%).
	if bpbA != bpbB || off > MaxRateChange {
		if inBar == 0 {
			pOut := nonBlendOutBar(a, echoBars)
			inBar = inPhraseFor(a, b, pOut, echoBars, false)
			inStart = b.Downbeats[inBar]
		}
		tr := planNonBlend(a, b, bpbA, inBar, inStart, lastTransition, allowedTypes)
		tempoScore := 0.1
		if bpbA != bpbB && off <= MaxRateChange {
			tempoScore = 0.15
		}
		return tr, tempoScore, 0
	}

	// 16 bars, halved while that would run past maxBlendSeconds (16 bars at 80 BPM is 48 s) or start before
	// the middle of a (short songs), down to minBlendBars; and never more bars than either song has left.
	bars := blendBars
	barSeconds := float64(bpbA) * 60 / (a.BPM * rateA)
	availB := len(b.Downbeats) - 1 - inBar
	for bars > minBlendBars && (float64(bars)*barSeconds > maxBlendSeconds ||
		a.Downbeats[outPhrase(a, bars)] < 0.5*a.Duration ||
		bars > availB) {
		bars /= 2
	}
	// Avoid abandoning a genuine late outro/breakdown (>= 78% of A) and jumping way back to an earlier drop/verse
	// (< 74%) merely because the outro has 8..15 bars instead of 16 (e.g. Kiss Kiss Bang Bang),
	// while never shortening onto a dead-silent tail (< -24 dB or > 13 dB below median).
	for bars > minBlendBars && a.Downbeats[outPhrase(a, bars)] < 0.74*a.Duration {
		half := bars / 2
		late := outPhrase(a, half)
		lateSec := a.sectionAt(late)
		lateAvg := meanBandRange(a, late, min(late+half, len(a.BarEnergy)), 3)
		lateAudible := len(a.BarEnergy) == 0 || lateAvg >= math.Max(a.medianFull()-13.0, -24.0)
		isLateOutro := lateAudible && (lateSec == "outro" || lateSec == "breakdown" ||
			(len(a.BarEnergy) > 0 && lateAvg < a.medianFull()-3.0))
		if isLateOutro && a.Downbeats[late] >= 0.78*a.Duration && late+half < len(a.Downbeats) {
			bars = half
		} else {
			break
		}
	}
	bars = min(bars, availB, len(a.Downbeats)-1)
	if bars < minBlendBars {
		dur := adaptiveFadeSeconds(a)
		end := a.audibleEnd()
		return Transition{Type: Fade, OutStart: math.Max(0, end-dur), OutEnd: end, InStart: b.audibleStart(), Rate: 1}, 0.3, 0
	}

	// Context-aware entry cue when A exits at high energy into a low-energy non-vocal intro on B.
	if inBar == 0 {
		prelimOut := outPhrase(a, bars)
		if cue := inPhraseFor(a, b, prelimOut, bars, true); cue > 0 && len(b.Downbeats)-1-cue >= minBlendBars {
			inBar = cue
			inStart = b.Downbeats[inBar]
			availB = len(b.Downbeats) - 1 - inBar
			for bars > minBlendBars && bars > availB {
				bars /= 2
			}
		}
	}

	outBar, clash, loopOut := chooseBlendWindow(a, b, bars, inBar, bpbA)
	// If vocal clash or marginal harmony + long overlap persists, try shortening to 8 or 4 bars.
	if (clash > 0.14 || (bars >= 16 && clash > 0.03) || (keyScore < 0.55 && bars >= 16)) && bars > minBlendBars {
		if shortBar, shortClash, shortLoop := chooseBlendWindow(a, b, bars/2, inBar, bpbA); shortClash+0.04 < clash ||
			(bars >= 16 && clash > 0.03 && shortClash <= clash+0.04) ||
			(keyScore < 0.55 && shortClash <= clash+0.05) {
			bars /= 2
			outBar, clash, loopOut = shortBar, shortClash, shortLoop
		}
	}

	outStart := a.Downbeats[outBar]
	outEnd := a.canonicalOutEnd(outBar, bars, bpbA)
	if loopOut != nil {
		// When looping a shorter instrumental bar span on A, OutEnd stays anchored at outStart + bars*barDuration
		// in context time (recorded seconds = outStart + (bars - loopOut.Repeats*loopBars)... handled via full span).
		loopSpan := loopOut.End - loopOut.Start
		outEnd = outStart + float64(bars)*barSeconds*rateA
		if loopSpan > 0 && outEnd > a.Duration+float64(loopOut.Repeats)*loopSpan {
			outEnd = a.Duration + float64(loopOut.Repeats)*loopSpan
		}
	}

	// Verify both A's exit window and B's entry window hold a lockable beat grid before committing to a
	// beatmatched blend (e.g. catches outro beat switches like Surround Sound / DNA. and sparse/jittery
	// intros/outros like Pt. 2 or Marina Herlop - ubuntu so we plan a clean phrase-end exit up front).
	beatA := 60.0 / a.BPM
	beatB := 60.0 / b.BPM
	aWindowStart := math.Max(0, outStart-16*beatA)
	bWindowEnd := math.Min(b.Duration, inStart+float64(bars)*barSeconds*rate+24*beatB)
	aLockable := a.localBeatSteady(aWindowStart, outEnd) && a.gridPhaseOff(outStart) <= 0.25
	bLockable := b.localBeatSteady(inStart, bWindowEnd) && b.gridPhaseOff(inStart) <= 0.25
	if !aLockable || !bLockable {
		tr := planNonBlend(a, b, bpbA, inBar, inStart, lastTransition, allowedTypes)
		return tr, 1 - off/MaxRateChange, 0
	}

	aOutFull := meanBandRange(a, outBar, min(outBar+bars, len(a.BarEnergy)), 3)
	bInFull := meanBandRange(b, inBar, min(inBar+bars, len(b.BarEnergy)), 3)
	aOutVoc := meanVocalRange(a, outBar, min(outBar+bars, len(a.BarVocalRatio)))
	bInVoc := meanVocalRange(b, inBar, min(inBar+bars, len(b.BarVocalRatio)))
	aJitter := 0.0
	if a.Grid != nil {
		aJitter = a.Grid.LocalJitter
	}
	bJitter := 0.0
	if b.Grid != nil {
		bJitter = b.Grid.LocalJitter
	}

	// Severe boundary texture/loudness/vocal collision (e.g. quiet vocal outro into brickwalled club intro,
	// aggressive/distorted outro into clean intro on weak keys, jittery vocal clash on weak keys, heavy vocal
	// overlap without stems, or a drumless acapella/vocal intro while A is still singing): dissolve A cleanly
	// with a reverb wash instead of a muddy overlap or abrupt hard cut.
	bInLow := meanBandRange(b, inBar, min(inBar+min(bars, 8), len(b.BarEnergy)), 0)
	bInHigh := meanBandRange(b, inBar, min(inBar+min(bars, 8), len(b.BarEnergy)), 2)
	bInHookFull := meanBandRange(b, inBar, min(inBar+min(bars, 8), len(b.BarEnergy)), 3)
	bInIntroVoc := meanVocalRange(b, inBar, min(inBar+min(bars, 8), len(b.BarVocalRatio)))
	hasStemsForBoth := a.hasOutroStems() && b.hasIntroStems() &&
		outStart >= a.Stems.OutroStart-1.0 && inStart < b.Stems.IntroEnd
	flowPre, hasFlowPre := vocalFlowScore(a, b)

	quietVocalIntoBanger := len(a.BarEnergy) > 0 && len(b.BarEnergy) > 0 &&
		aOutFull < -13.0 && aOutVoc > 0.55 && bInFull > aOutFull+8.0
	clashingAggressiveIntoClean := len(a.BarEnergy) > 0 && len(b.BarEnergy) > 0 &&
		keyScore < 0.50 && bInFull < aOutFull-4.0 &&
		a.effectiveMood() != nil && a.effectiveMood().Aggressive > 0.30 &&
		(b.effectiveMood() == nil || b.effectiveMood().Aggressive < 0.25)
	jitteryVocalKeyMess := keyScore < 0.50 && clash > 0.25 && (aJitter > 0.018 || bJitter > 0.018)
	drumlessVocalIntro := len(a.BarEnergy) > 0 && len(b.BarEnergy) > 0 &&
		inBar == 0 && !b.hasIntroStems() &&
		bInLow < b.medianLow()-9.0 && bInIntroVoc >= 0.35 && aOutVoc >= 0.20
	heavyVocalClash := !hasStemsForBoth && clash > 0.22 && !(hasFlowPre && flowPre >= 0.72)
	if (quietVocalIntoBanger || clashingAggressiveIntoClean || jitteryVocalKeyMess || drumlessVocalIntro || heavyVocalClash) && typeAllowed(allowedTypes, Reverb) {
		beat := 60 / a.BPM
		end := math.Min(outStart+float64(reverbBars*bpbA)*beat, a.Duration)
		return Transition{
			Type:          Reverb,
			OutStart:      outStart,
			OutEnd:        end,
			InStart:       nonBlendInStart(b, inBar, inStart),
			Bars:          reverbBars,
			BeatsPerBar:   bpbA,
			Rate:          1,
			ReverbSeconds: 3.5,
		}, 1 - off/MaxRateChange, clash * 0.15
	}

	// Key-clash pair without stem separation (vocals/harmony cannot be isolated):
	// prefer a clean phrase-end Cut or short Fade over an 8-16 bar harmonic overlap.
	if keyScore <= 0.25 && !hasStemsForBoth {
		p := nonBlendOutBar(a, 2)
		beat := 60 / a.BPM
		hasEnergy := len(a.BarEnergy) > 0 && len(b.BarEnergy) > 0
		aLowDip := hasEnergy && (a.sectionAt(p) == "breakdown" || a.barLow(p) < a.medianLow()-6.0)
		bStrongEntry := !hasEnergy || b.barFull(inBar) >= b.medianFull()-2.5
		aRelaxed := a.effectiveMood() != nil && a.effectiveMood().Relaxed > 0.65
		aVocAtCut := meanVocalRange(a, max(0, p-1), min(p+2, len(a.BarVocalRatio)))
		bVocAtEntry := meanVocalRange(b, inBar, min(inBar+2, len(b.BarVocalRatio)))
		loudnessJump := 0.0
		if hasEnergy {
			loudnessJump = math.Abs(b.barFull(inBar) - a.barFull(p))
		}
		if aLowDip && bStrongEntry && !aRelaxed && aVocAtCut < 0.20 && bVocAtEntry < 0.20 && loudnessJump <= 10.5 && typeAllowed(allowedTypes, Cut) {
			return Transition{
				Type:        Cut,
				OutStart:    a.Downbeats[p],
				OutEnd:      a.Downbeats[p],
				InStart:     inStart,
				Bars:        0,
				BeatsPerBar: bpbA,
				Rate:        1,
			}, 1 - off/MaxRateChange, 0
		}
		if typeAllowed(allowedTypes, Fade) {
			fadeDur := math.Min(6.0, float64(2*bpbA)*beat)
			outAt := a.Downbeats[p]
			end := math.Min(outAt+fadeDur, a.audibleEnd())
			if end <= outAt {
				end = math.Min(outAt+fadeDur, a.Duration)
			}
			return Transition{
				Type:        Fade,
				OutStart:    outAt,
				OutEnd:      end,
				InStart:     nonBlendInStart(b, inBar, inStart),
				Bars:        2,
				BeatsPerBar: bpbA,
				Rate:        1,
			}, 1 - off/MaxRateChange, clash * 0.15
		}
	}

	// Exposed drumless instrumental melodic/horn hook intro (e.g. Run Away With Me sax intro): B has no bass/drums
	// to beat-blend against (low >= 9 dB below median) and no vocals (bInIntroVoc < 0.20), carries a prominent bright
	// lead hook without a steep >10.5 dB loudness cliff, while A exits on a full groove. Never hard-cut into vocal
	// intros or quiet intros (both were rated "too abrupt").
	exposedHookIntro := len(a.BarEnergy) > 0 && len(b.BarEnergy) > 0 &&
		inBar == 0 &&
		bInIntroVoc < 0.20 &&
		aOutFull >= a.medianFull()-4.5 && aOutFull >= -13.0 &&
		bInLow < b.medianLow()-9.0 &&
		bInHookFull < b.medianFull()-7.0 && bInHookFull >= -19.0 &&
		bInHookFull >= aOutFull-10.5 &&
		bInHigh >= 10.0 &&
		!b.hasIntroStems()
	if exposedHookIntro && typeAllowed(allowedTypes, Cut) {
		return Transition{
			Type:        Cut,
			OutStart:    outStart,
			OutEnd:      outStart,
			InStart:     inStart,
			Bars:        0,
			BeatsPerBar: bpbA,
			Rate:        1,
		}, 1 - off/MaxRateChange, 0
	}

	swapAt, softSwap := chooseBassSwap(a, b, outBar, inBar, bars)
	retBars := 0
	if math.Abs(rate-1) > 0.005 {
		retBars = defaultReturn
	}

	trType := Blend
	filterDir := ""
	stemMode := ""
	duckDepth := 0.0

	hasBothStems := a.hasOutroStems() && b.hasIntroStems() &&
		outStart >= a.Stems.OutroStart-1.0 &&
		inStart+float64(bars)*barSeconds*rate <= a.Duration+b.Stems.IntroEnd &&
		inStart < b.Stems.IntroEnd
	canVocalTease := b.hasIntroStems() &&
		inStart < b.Stems.IntroEnd &&
		bInVoc >= 0.35 && aOutVoc < 0.35 &&
		inStart+float64(bars)*barSeconds*rate <= b.Stems.IntroEnd+1.0

	canDuck := len(a.BarEnergy) > 0 && len(b.BarEnergy) > 0 &&
		aJitter <= 0.014 && bJitter <= 0.014 &&
		keyScore >= 0.65 && clash < 0.25 &&
		aOutVoc < 0.22 && // never sidechain-duck an exposed solo vocal on A (causes stuttering vocals)
		a.trackEnergy() >= 0.62 && b.trackEnergy() >= 0.68 &&
		meanBandRange(b, inBar, min(inBar+min(bars, 8), len(b.BarEnergy)), 0) >= b.medianLow()-5.0 &&
		bInFull >= max(b.medianFull()-5.0, -11.0) &&
		(b.effectiveMood() == nil || b.effectiveMood().Danceable >= 0.75)

	preferDrumDuck := canDuck &&
		b.hasIntroDrums() &&
		inStart < b.Stems.IntroEnd &&
		lastTransition == StemBlend &&
		typeAllowed(allowedTypes, Duck)

	flow, hasFlow := vocalFlowScore(a, b)
	if hasBothStems && !preferDrumDuck && typeAllowed(allowedTypes, StemBlend) {
		trType = StemBlend
		switch {
		case clash > 0.25 || (hasFlow && flow < 0.45 && clash > 0.18):
			stemMode = "vocal_mute"
			clash *= 0.2 // stem muting resolves most vocal clashes cleanly
		case bInVoc >= 0.35 && aOutVoc < 0.35:
			stemMode = "vocal_tease"
		default:
			stemMode = "vocal_carry"
		}
	} else if canVocalTease && !preferDrumDuck && typeAllowed(allowedTypes, StemBlend) {
		trType = StemBlend
		stemMode = "vocal_tease"
		// B-only vocal_tease leaves A's main stereo strip un-muted, so cap long 16-bar overlaps to 8 bars
		// whenever A still carries audible vocals to avoid vocal mud.
		if bars > 8 && aOutVoc >= 0.15 {
			bars = 8
			outBar, clash, loopOut = chooseBlendWindow(a, b, bars, inBar, bpbA)
			outStart = a.Downbeats[outBar]
			outEnd = a.canonicalOutEnd(outBar, bars, bpbA)
			swapAt, softSwap = chooseBassSwap(a, b, outBar, inBar, bars)
		}
	} else if canDuck && (lastTransition == Blend || lastTransition == Filter || lastTransition == StemBlend || !typeAllowed(allowedTypes, Blend)) && typeAllowed(allowedTypes, Duck) {
		trType = Duck
		duckDepth = 0.72
		if bars > 8 {
			bars = 8
			outEnd = a.canonicalOutEnd(outBar, bars, bpbA)
			swapAt, softSwap = chooseBassSwap(a, b, outBar, inBar, bars)
		}
	} else if keyScore < 0.65 || a.Key.Confidence == "low" || b.Key.Confidence == "low" {
		// Only switch to filter sweep when bar energy exists or keys are marginal, keeping clean blends default.
		if (keyScore < 0.55 || (len(a.BarEnergy) > 0 && lastTransition == Blend && keyScore < 0.85)) && typeAllowed(allowedTypes, Filter) {
			trType = Filter
			filterDir = "hpf_out"
		}
	} else if len(a.BarEnergy) > 0 && lastTransition == Blend && b.trackEnergy() < a.trackEnergy()-0.15 && typeAllowed(allowedTypes, Filter) {
		// Dropping energy noticeably after a regular blend sounds smoother with an outgoing HPF sweep.
		trType = Filter
		filterDir = "hpf_out"
	}

	// Honour explicit AllowedTypes filter (e.g. advanced-transitions-only showcase).
	if !typeAllowed(allowedTypes, trType) {
		switch {
		case canDuck && typeAllowed(allowedTypes, Duck):
			trType = Duck
			duckDepth = 0.72
			if bars > 8 {
				bars = 8
				outEnd = a.canonicalOutEnd(outBar, bars, bpbA)
				swapAt, softSwap = chooseBassSwap(a, b, outBar, inBar, bars)
			}
		case typeAllowed(allowedTypes, Filter):
			trType = Filter
			filterDir = "hpf_out"
		case typeAllowed(allowedTypes, Reverb):
			beat := 60 / a.BPM
			return Transition{
				Type:          Reverb,
				OutStart:      outStart,
				OutEnd:        math.Min(outStart+float64(reverbBars*bpbA)*beat, a.Duration),
				InStart:       nonBlendInStart(b, inBar, inStart),
				Bars:          reverbBars,
				BeatsPerBar:   bpbA,
				Rate:          1,
				ReverbSeconds: 3.5,
			}, 1 - off/MaxRateChange, clash * 0.15
		case typeAllowed(allowedTypes, Echo):
			tr := planNonBlend(a, b, bpbA, inBar, inStart, lastTransition, allowedTypes)
			return tr, 1 - off/MaxRateChange, clash * 0.15
		}
	}

	clashWeight := 0.20
	if hasFlow && flow >= 0.72 {
		// Locked rap/vocal cadences (e.g. Aura Poppins -> Rhino Ket) ride cleanly together across a blend.
		clashWeight = 0.12
	}
	return Transition{
		Type:         trType,
		OutStart:     outStart,
		OutEnd:       outEnd,
		InStart:      inStart,
		Bars:         bars,
		BeatsPerBar:  bpbA,
		Rate:         rate,
		BassSwapAt:   swapAt,
		SoftBassSwap: softSwap,
		FilterDir:    filterDir,
		LoopOut:      loopOut,
		ReturnBars:   retBars,
		StemMode:     stemMode,
		DuckDepth:    duckDepth,
	}, 1 - off/MaxRateChange, clash * clashWeight
}

// nonBlendInStart preserves pre-downbeat intro pickups (e.g. vocals starting before Downbeats[0]) on
// non-beatmatched transitions (reverb, echo) where there is no beat-lock reason to clip the track's opening.
func nonBlendInStart(b *Analysis, inBar int, inStart float64) float64 {
	if inBar != 0 || inStart <= 0.25 {
		return inStart
	}
	if len(b.Beats) > 0 && b.Beats[0] < inStart-0.15 {
		return math.Max(0, b.Beats[0]-0.08)
	}
	return inStart
}

// planNonBlend selects among Cut, Reverb wash, and Echo-out when two steady-beat tracks are > ±8% apart in BPM
// or have mismatched meters.
func planNonBlend(a, b *Analysis, bpb, inBar int, inStart float64, lastTransition string, allowedTypes []string) Transition {
	beat := 60 / a.BPM
	hasEnergy := len(a.BarEnergy) > 0 && len(b.BarEnergy) > 0
	cueIn := nonBlendInStart(b, inBar, inStart)

	if hasEnergy {
		p := nonBlendOutBar(a, reverbBars)
		// Phrase-aligned Hard Cut: A is in a breakdown or low-bass dip, and B enters with strong energy.
		// Never hard-cut out of relaxed/ambient tracks, active vocals, or across a steep loudness cliff.
		aLowDip := a.sectionAt(p) == "breakdown" || a.barLow(p) < a.medianLow()-6.0
		bStrongEntry := b.barFull(inBar) >= b.medianFull()-2.5
		aRelaxed := a.effectiveMood() != nil && a.effectiveMood().Relaxed > 0.65
		aVocAtCut := meanVocalRange(a, max(0, p-1), min(p+2, len(a.BarVocalRatio)))
		bVocAtEntry := meanVocalRange(b, inBar, min(inBar+2, len(b.BarVocalRatio)))
		loudnessJump := math.Abs(b.barFull(inBar) - a.barFull(p))
		if aLowDip && bStrongEntry && !aRelaxed && aVocAtCut < 0.20 && bVocAtEntry < 0.20 && loudnessJump <= 10.5 && typeAllowed(allowedTypes, Cut) {
			return Transition{
				Type:        Cut,
				OutStart:    a.Downbeats[p],
				OutEnd:      a.Downbeats[p],
				InStart:     inStart,
				Bars:        0,
				BeatsPerBar: bpb,
				Rate:        1,
			}
		}

		// Reverb wash: smoother than rhythmic echo on lower-energy, relaxed/non-danceable ballads, vocal exits,
		// or alternating with echo.
		aRelaxedBallad := a.effectiveMood() != nil &&
			(a.effectiveMood().Relaxed > 0.72 || a.effectiveMood().Danceable < 0.35 ||
				(a.effectiveMood().Relaxed > 0.60 && meanVocalRange(a, p, min(p+2, len(a.BarVocalRatio))) > 0.25))
		aVocalExit := meanVocalRange(a, p, min(p+2, len(a.BarVocalRatio))) > 0.35
		if (a.trackEnergy() < 0.52 || aVocalExit || aRelaxedBallad || lastTransition == Echo || !typeAllowed(allowedTypes, Echo)) && typeAllowed(allowedTypes, Reverb) {
			end := math.Min(a.Downbeats[p]+float64(reverbBars*bpb)*beat, a.Duration)
			return Transition{
				Type:          Reverb,
				OutStart:      a.Downbeats[p],
				OutEnd:        end,
				InStart:       cueIn,
				Bars:          reverbBars,
				BeatsPerBar:   bpb,
				Rate:          1,
				ReverbSeconds: 3.5,
			}
		}
	}

	p := nonBlendOutBar(a, echoBars)
	end := math.Min(a.Downbeats[p]+float64(echoBars*bpb)*beat, a.Duration)
	echoBeat := beat
	if lastTransition == Echo {
		echoBeat = beat * 0.75 // dotted-eighth variation
	}
	return Transition{
		Type:        Echo,
		OutStart:    a.Downbeats[p],
		OutEnd:      end,
		InStart:     cueIn,
		Bars:        echoBars,
		BeatsPerBar: bpb,
		Rate:        1,
		EchoBeat:    echoBeat,
	}
}

func adaptiveFadeSeconds(a *Analysis) float64 {
	if a.Duration < 30 {
		return math.Min(fadeSeconds, a.Duration*0.3)
	}
	return fadeSeconds
}

// inPhrase chooses where to enter B. By default it starts on B's first downbeat (bar 0) so musical sparse
// intros (such as airy vocal or synth intros ~6 dB below the chorus) can layer cleanly over A's outro.
// Only genuinely dead/near-silent intros (>= 4 bars at least 12 dB below median, or under -30 dB) followed by
// a full-energy phrase inside the first 35% of B are skipped.
func inPhrase(b *Analysis) int {
	if len(b.BarEnergy) < 16 || len(b.Downbeats) < 16 {
		return 0
	}
	medFull := b.medianFull()
	maxBar := min(len(b.Downbeats)-8, int(0.35*float64(len(b.Downbeats))))
	for _, p := range b.Phrases {
		if p < 4 || p > maxBar {
			continue
		}
		introAvg := meanBandRange(b, 0, p, 3)
		entryAvg := meanBandRange(b, p, min(p+4, len(b.BarEnergy)), 3)
		isDeadIntro := introAvg < medFull-12.0 || introAvg < -30.0
		if isDeadIntro && entryAvg >= medFull-4.0 {
			return p
		}
	}
	// If Downbeats[0] is a spurious off-grid pickup or precedes a multi-bar beatless gap (e.g. KNEECAP - An Ra,
	// Fred again.. - OK OK, Olympus Aflame), advance within the intro (<= 8 downbeats / 15 s) to the first
	// downbeat aligned with the fitted grid.
	if b.Grid != nil && b.BPM > 0 && len(b.Downbeats) >= 8 {
		barSec := float64(b.beatsPerBar()) * 60.0 / b.BPM
		firstGap := b.Downbeats[1] - b.Downbeats[0]
		if b.gridPhaseOff(b.Downbeats[0]) > 0.25 || firstGap > 2.5*barSec {
			searchLimit := min(len(b.Downbeats)-8, 8)
			for i := 1; i <= searchLimit && b.Downbeats[i] <= 15.0; i++ {
				if b.gridPhaseOff(b.Downbeats[i]) <= 0.20 &&
					b.Downbeats[i+1]-b.Downbeats[i] <= 2.2*barSec &&
					b.localBeatSteady(b.Downbeats[i], math.Min(b.Duration, b.Downbeats[i]+8*barSec)) {
					return i
				}
			}
		}
	}
	return 0
}

// inPhraseFor refines B's entry cue when A exits at high energy into a low-energy non-vocal intro on B,
// keeping momentum alive instead of dropping energy to a quiet cold intro (e.g. Smoke & Retribution -> Feel The Love).
// Preserves musical sparse intros after chill/moderate tracks and vocal-led intros (e.g. Baiana -> XXX).
func inPhraseFor(a, b *Analysis, outBar, bars int, isBlend bool) int {
	if len(a.BarEnergy) == 0 || len(b.BarEnergy) < 16 || len(b.Downbeats) < 16 {
		return 0
	}
	if a.trackEnergy() < 0.74 {
		return 0
	}
	aOutFirst := meanBandRange(a, outBar, min(outBar+max(bars/2, 4), len(a.BarEnergy)), 3)
	if aOutFirst < -9.5 {
		return 0
	}
	medFullB := b.medianFull()
	maxBar := min(len(b.Downbeats)-8, int(0.35*float64(len(b.Downbeats))))
	for _, p := range b.Phrases {
		if p < 4 || p > maxBar {
			continue
		}
		introAvg := meanBandRange(b, 0, p, 3)
		introVoc := meanVocalRange(b, 0, min(p, len(b.BarVocalRatio)))
		entryAvg := meanBandRange(b, p, min(p+4, len(b.BarEnergy)), 3)
		// Keep vocal-led intros intact so early vocal teases / samples shine (e.g. Baiana -> XXX).
		if introVoc >= 0.22 {
			return 0
		}
		// Only skip genuinely quieter intros (full energy clearly below track median), preserving full-punch
		// drum/synth intros like Feisty. Also allow skipping a dark muffled intro (e.g. Spaced Out) into a phrase
		// that wakes up by >= +4 dB even if the verse sits slightly below the chorus median.
		if introAvg < medFullB-3.2 && (entryAvg >= medFullB-2.5 || (introAvg < medFullB-7.0 && entryAvg >= introAvg+3.0 && entryAvg >= medFullB-6.5)) {
			if isBlend {
				// Enter bars/2 before the drop/verse so B's build layers under A and hits on the bass swap.
				lead := min(bars/2, p)
				cue := max(0, p-lead)
				if cue >= 4 {
					return cue
				}
				return p
			}
			return p
		}
	}
	return 0
}

func meanVocalRange(a *Analysis, start, end int) float64 {
	if start >= end || start >= len(a.BarVocalRatio) {
		return 0
	}
	if end > len(a.BarVocalRatio) {
		end = len(a.BarVocalRatio)
	}
	sum := 0.0
	for i := start; i < end; i++ {
		sum += a.barVocal(i)
	}
	return sum / float64(end-start)
}

func meanBandRange(a *Analysis, start, end, band int) float64 {
	if start >= end || start >= len(a.BarEnergy) {
		return -120
	}
	if end > len(a.BarEnergy) {
		end = len(a.BarEnergy)
	}
	sum := 0.0
	for i := start; i < end; i++ {
		sum += a.BarEnergy[i][band]
	}
	return sum / float64(end-start)
}

// chooseBlendWindow picks the outgoing bar index in A for a `bars`-bar blend into B starting at `inBar`,
// balancing energy drop, beat steadiness, section suitability, vocal clash avoidance, and optional instrumental outro looping.
func chooseBlendWindow(a, b *Analysis, bars, inBar, bpb int) (int, float64, *LoopSpec) {
	defaultOut := outPhrase(a, bars)
	if len(a.BarEnergy) == 0 && len(a.BarVocalRatio) == 0 {
		return defaultOut, 0, nil
	}

	// Allow an outro phrase starting exactly `bars` bars from the end (the last bar runs from Downbeats[n-1] to Duration).
	last := len(a.Downbeats) - bars
	if last < 0 {
		return 0, 0, nil
	}
	if last >= len(a.Downbeats) {
		last = len(a.Downbeats) - 1
	}
	medFullA := a.medianFull()
	bestBar := defaultOut
	bestScore := math.Inf(-1)
	bestClash := windowVocalClash(a, b, defaultOut, inBar, bars)

	// Gather phrase candidates in the last 45% of A (plus defaultOut), allowing an exact-length outro at
	// len(Downbeats)-bars as long as at least 90% of the bar span fits before EOF.
	barSec := 0.0
	if a.BPM > 0 {
		barSec = float64(bpb) * 60.0 / a.BPM
	}
	cands := []int{defaultOut}
	latestPhrase := -1
	for _, p := range a.Phrases {
		if p <= last && p != defaultOut && a.Downbeats[p] >= 0.55*a.Duration {
			if barSec > 0 && a.Downbeats[p]+float64(bars)*barSec*0.90 > a.Duration {
				continue
			}
			cands = append(cands, p)
		}
		if p <= last && p > latestPhrase {
			latestPhrase = p
		}
	}
	// When a track has a long final section with no phrase boundary past 72% of its duration (e.g. a 24–44 bar
	// late verse or drop), offer 8-bar grid points past 75% anchored to that section start so the mix doesn't
	// cut out at ~60% of the song.
	if latestPhrase >= 0 && a.Downbeats[latestPhrase] < 0.72*a.Duration {
		for p := latestPhrase + 8; p <= last; p += 8 {
			if a.Downbeats[p] < 0.75*a.Duration {
				continue
			}
			if barSec > 0 && a.Downbeats[p]+float64(bars)*barSec*0.90 > a.Duration {
				continue
			}
			if !slices.Contains(cands, p) {
				cands = append(cands, p)
			}
		}
	}

	// When both tracks have stems covering the transition, ensure at least one stem-covered outro candidate
	// exists and discount vocal clash inside `OutroStart` so stem separation isn't bypassed for an earlier
	// non-stem exit that collapses into a reverb wash.
	bothHaveStems := a.hasOutroStems() && b.hasIntroStems() &&
		inBar < len(b.Downbeats) && b.Downbeats[inBar] < b.Stems.IntroEnd
	if bothHaveStems {
		hasStemCand := false
		for _, p := range cands {
			if a.Downbeats[p] >= a.Stems.OutroStart-1.0 {
				hasStemCand = true
				break
			}
		}
		if !hasStemCand {
			anchor := max(0, latestPhrase)
			for p := anchor; p <= last; p++ {
				if a.Downbeats[p] < a.Stems.OutroStart-1.0 {
					continue
				}
				if (p-anchor)%4 != 0 && p+4 <= last {
					continue
				}
				if barSec > 0 && a.Downbeats[p]+float64(bars)*barSec*0.90 > a.Duration {
					break
				}
				if !slices.Contains(cands, p) {
					cands = append(cands, p)
				}
				break
			}
		}
	}

	hasOutroOrBreakdown := false
	for _, p := range cands {
		if s := a.sectionAt(p); s == "outro" || s == "breakdown" {
			hasOutroOrBreakdown = true
			break
		}
	}

	silentFloorA := math.Max(medFullA-13.0, -24.0)
	hasLateAudible := false
	for _, p := range cands {
		outAvg := meanBandRange(a, p, min(p+bars, len(a.BarEnergy)), 3)
		firstHalfAvg := meanBandRange(a, p, min(p+max(bars/2, 2), len(a.BarEnergy)), 3)
		audible := len(a.BarEnergy) == 0 || (outAvg >= silentFloorA && firstHalfAvg >= silentFloorA)
		if audible && a.Downbeats[p] >= 0.72*a.Duration {
			hasLateAudible = true
			break
		}
	}

	for _, p := range cands {
		clash := windowVocalClash(a, b, p, inBar, bars)
		// Prefer exiting later in the song (don't chop off the last verse/chorus unnecessarily).
		posScore := a.Downbeats[p] / math.Max(a.Duration, 1)
		// Strongly discourage sacrificing the final third of an active song (< 72%) when audible late bars exist,
		// unless the earlier phrase is a genuine instrumental break (< 0.15 vocals) dodging heavy outro vocals.
		earlyPen := 0.0
		if hasLateAudible && posScore < 0.72 && meanVocalRange(a, p, min(p+bars, len(a.BarVocalRatio))) >= 0.15 {
			earlyPen = 0.50 + (0.72-posScore)*2.0
		}
		// Prefer exiting when A's energy naturally drops (audible outro / breakdown), NEVER in dead silence.
		outAvg := meanBandRange(a, p, min(p+bars, len(a.BarEnergy)), 3)
		firstHalfAvg := meanBandRange(a, p, min(p+max(bars/2, 2), len(a.BarEnergy)), 3)
		dropBonus := 0.0
		deadAirPen := 0.0
		if len(a.BarEnergy) > 0 && (outAvg < silentFloorA || firstHalfAvg < silentFloorA) {
			deadAirPen = 1.5
		} else if outAvg < medFullA-3.0 {
			dropBonus = 0.25
		}
		sec := a.sectionAt(p)
		switch sec {
		case "outro":
			if deadAirPen == 0 {
				dropBonus += 0.25
			}
		case "breakdown":
			if deadAirPen == 0 {
				dropBonus += 0.15
			}
		case "drop":
			if hasOutroOrBreakdown {
				dropBonus -= 0.35
			}
		case "chorus":
			if hasOutroOrBreakdown {
				dropBonus -= 0.12
			}
		}
		// Bonus when the bar(s) immediately following the exit window drop sharply (clean ending/scratch tail).
		if deadAirPen == 0 && p+bars < len(a.BarEnergy) && a.barFull(p+bars) < medFullA-6.0 {
			dropBonus += 0.18
		}
		// Strongly avoid phrases sitting in a 3:2/drifted beat-tracker stretch or off-grid phase (backlog #16).
		steadyPen := 0.0
		if !a.localBeatSteady(a.Downbeats[p], a.canonicalOutEnd(p, bars, bpb)) || a.gridPhaseOff(a.Downbeats[p]) > 0.25 {
			steadyPen = 0.85
		}
		effectiveClash := clash
		stemBonus := 0.0
		if bothHaveStems && a.Downbeats[p] >= a.Stems.OutroStart-1.0 {
			effectiveClash = clash * 0.2
			if clash > 0.20 {
				stemBonus = 0.12
			}
		}
		score := posScore + dropBonus + stemBonus - 1.4*effectiveClash - steadyPen - deadAirPen - earlyPen
		if score > bestScore {
			bestScore = score
			bestBar = p
			bestClash = clash
		}
	}

	// Optional loop-out: if A's remaining bars after the last outro phrase are fewer than `bars` (e.g. a clean 4-bar
	// instrumental tail right at the end when wanting an 8-bar blend), loop those 4 bars once to give B room.
	var loopOut *LoopSpec
	if bars >= 8 && len(a.Downbeats) >= 8 {
		tailStart := len(a.Downbeats) - 5
		if tailStart > bestBar && bestClash > 0.30 && tailStart+4 < len(a.Downbeats) &&
			a.localBeatSteady(a.Downbeats[tailStart], a.Downbeats[tailStart+4]) {
			tailVocal := 0.0
			for k := 0; k < 4; k++ {
				tailVocal += a.barVocal(tailStart + k)
			}
			tailVocal /= 4
			if tailVocal < 0.25 && meanBandRange(a, tailStart, tailStart+4, 0) > a.medianLow()-10 {
				bestBar = tailStart
				bestClash = tailVocal
				loopOut = &LoopSpec{
					Start:   a.Downbeats[tailStart],
					End:     a.Downbeats[tailStart+4],
					Repeats: max(1, bars/4-1),
				}
			}
		}
	}
	return bestBar, bestClash, loopOut
}

// windowVocalClash returns the fraction (0..1) of overlap bars where both A and B carry competing vocals.
// Bars where both tracks exceed 0.45 count at full weight; bars where both sit in the moderate 0.25..0.45 vocal
// range count at half weight so singing-over-singing blends aren't scored as zero clash.
func windowVocalClash(a, b *Analysis, outBar, inBar, bars int) float64 {
	if len(a.BarVocalRatio) == 0 || len(b.BarVocalRatio) == 0 || bars <= 0 {
		return 0
	}
	clashes := 0.0
	for k := 0; k < bars; k++ {
		va := a.barVocal(outBar + k)
		vb := b.barVocal(inBar + k)
		if va > 0.25 && vb > 0.25 {
			m := math.Min(va, vb)
			if m >= 0.45 {
				clashes += m
			} else {
				clashes += 0.5 * m
			}
		}
	}
	return clashes / float64(bars)
}

// chooseBassSwap picks the fraction (0.25..0.75) of the blend where low-end energy shifts most cleanly from A to B,
// and reports whether B's bass at that point is still sparse enough to warrant a smooth multi-bar bass glide
// instead of a 20 ms hard bass cut.
func chooseBassSwap(a, b *Analysis, outBar, inBar, bars int) (float64, bool) {
	if len(a.BarEnergy) == 0 || len(b.BarEnergy) == 0 || bars < 8 {
		return 0.5, false
	}
	step := 4
	if bars == 8 {
		step = 2
	}
	medLowB := b.medianLow()
	bestFrac := 0.5
	bestK := bars / 2
	bestDelta := math.Inf(-1)
	for k := bars / 4; k <= 3*bars/4; k += step {
		if k <= 0 || k >= bars {
			continue
		}
		bLow := b.barLow(inBar + k)
		// Prefer swapping where B's low band rises and/or A's low band drops.
		bRise := bLow - b.barLow(inBar+k-1)
		aDrop := a.barLow(outBar+k-1) - a.barLow(outBar+k)
		// Strongly discourage swapping onto a bar where B still has a bassless ambient intro.
		sparsePen := 0.0
		if bLow < medLowB-8.0 {
			sparsePen = -10.0
		}
		secBonus := 0.0
		if s := b.sectionAt(inBar + k); s == "drop" || s == "chorus" {
			secBonus = 3.0
		}
		// Gentle center bias so ties stay at 0.5.
		centerBias := -4.0 * math.Abs(float64(k)/float64(bars)-0.5)
		score := bRise + aDrop + sparsePen + secBonus + centerBias
		if score > bestDelta {
			bestDelta = score
			bestFrac = float64(k) / float64(bars)
			bestK = k
		}
	}
	softSwap := b.barLow(inBar+bestK) < medLowB-6.0
	return bestFrac, softSwap
}

// matchRate is the rate at which b's beats line up with a tempo of target BPM, folding b's tempo by an octave
// either way (the analysis can hear a song at half or double its felt tempo).
func matchRate(target, bpm float64) float64 {
	best := math.Inf(1)
	for _, f := range []float64{0.5, 1, 2} {
		r := target / (bpm * f)
		if math.Abs(r-1) < math.Abs(best-1) {
			best = r
		}
	}
	return best
}

// outPhrase is the downbeat index at which to start leaving a: the latest steady-beat phrase start that leaves
// `bars` bars before a's last downbeat, as long as it is in the last 40% of the song; falls back to an earlier
// steady phrase if the outro sits in a 3:2 beat-tracker stretch, or `bars` bars from the end.
func outPhrase(a *Analysis, bars int) int {
	last := len(a.Downbeats) - 1 - bars
	if last < 0 {
		return 0
	}
	bpb := a.beatsPerBar()
	silentFloor := math.Max(a.medianFull()-13.0, -25.0)
	isAudible := func(p int) bool {
		if len(a.BarEnergy) == 0 {
			return true
		}
		return meanBandRange(a, p, min(p+max(bars, 2), len(a.BarEnergy)), 3) >= silentFloor &&
			meanBandRange(a, p, min(p+max(bars/2, 2), len(a.BarEnergy)), 3) >= silentFloor
	}
	fallback := -1
	lateRejected := false
	for i := len(a.Phrases) - 1; i >= 0; i-- {
		p := a.Phrases[i]
		if p <= last && a.Downbeats[p] >= 0.6*a.Duration {
			if fallback < 0 && isAudible(p) {
				fallback = p
			}
			if isAudible(p) && a.localBeatSteady(a.Downbeats[p], a.canonicalOutEnd(p, bars, bpb)) {
				return p
			}
			lateRejected = true
		}
	}
	// Only search slightly earlier (58%..60%) when a late phrase existed but failed localBeatSteady or was dead air;
	// never chop off the entire second half of an active song (e.g. SAOKO exiting at 51%).
	if lateRejected {
		for i := len(a.Phrases) - 1; i >= 0; i-- {
			p := a.Phrases[i]
			if p <= last && a.Downbeats[p] >= 0.58*a.Duration && isAudible(p) && a.localBeatSteady(a.Downbeats[p], a.canonicalOutEnd(p, bars, bpb)) {
				return p
			}
		}
	}
	if fallback >= 0 {
		return fallback
	}
	// If the final `bars` bars are dead silence, step back to the last audible bar before `last`.
	if len(a.BarEnergy) > 0 {
		for p := last; p >= 0; p-- {
			if isAudible(p) {
				return p
			}
		}
	}
	return last
}

// nonBlendOutBar picks an exit downbeat near the song's natural end for short non-overlapping
// transitions (echo, reverb, cut, short fade) so tempo-incompatible or key-clashing pairs don't
// abruptly leave mid-song when the track has no late phrase marker.
func nonBlendOutBar(a *Analysis, bars int) int {
	last := len(a.Downbeats) - 1 - bars
	if last < 0 {
		return 0
	}
	silentFloor := math.Max(a.medianFull()-13.0, -25.0)
	isAudible := func(p int) bool {
		if len(a.BarEnergy) == 0 {
			return true
		}
		return meanBandRange(a, p, min(p+max(bars, 2), len(a.BarEnergy)), 3) >= silentFloor
	}
	endBar := last
	if len(a.BarEnergy) > 0 {
		for endBar > 0 && !isAudible(endBar) {
			endBar--
		}
	}

	// Prefer a genuine late phrase boundary in the last 15% of the track.
	anchor := -1
	for i := len(a.Phrases) - 1; i >= 0; i-- {
		p := a.Phrases[i]
		if p <= endBar {
			if anchor < 0 {
				anchor = p
			}
			if a.Downbeats[p] >= 0.85*a.Duration && isAudible(p) {
				return p
			}
		}
	}

	// No phrase marker near the end: advance from the latest phrase in musical 4-bar increments
	// toward the last audible bar so the track plays out near its natural end.
	if anchor < 0 {
		anchor = 0
	}
	best := anchor
	if !isAudible(best) {
		best = endBar
	}
	for p := anchor + 4; p <= endBar; p += 4 {
		if isAudible(p) {
			best = p
		}
	}
	// If 4-bar stepping still left the exit before 85% of the track, step by 2 bars toward endBar.
	if a.Downbeats[best] < 0.85*a.Duration {
		for p := best + 2; p <= endBar; p += 2 {
			if isAudible(p) {
				best = p
			}
		}
	}
	return best
}

// unshiftedKeyScore scores b after a without transposing b, damping toward neutral when either key is low confidence.
func unshiftedKeyScore(a, b Key, energyDelta float64) float64 {
	raw := math.Max(DirectionalKeyScore(a, b, energyDelta), 0)
	if a.Confidence == "low" || b.Confidence == "low" {
		return 0.5 + (raw-0.5)*0.5
	}
	return raw
}

// bestShift is the transposition of b (within MaxSemitones) that fits after a best, and its score.
// When either key estimate is low confidence it never transposes (returns 0) and dampens the score
// toward neutral. Every semitone costs a little, and continuing an already-shifted chain (curSemitones != 0)
// costs more so the mix prefers candidates that fit naturally at 0 semitones and drifts back to original pitch.
func bestShift(a, b Key, energyDelta float64, curSemitones int) (int, float64) {
	if a.Confidence == "low" || b.Confidence == "low" {
		return 0, unshiftedKeyScore(a, b, energyDelta)
	}
	shiftCost := 0.10
	if curSemitones != 0 {
		shiftCost = 0.40
	}
	best, bestScore := 0, DirectionalKeyScore(a, b, energyDelta)
	for s := -MaxSemitones; s <= MaxSemitones; s++ {
		if s == 0 {
			continue
		}
		raw := DirectionalKeyScore(a, b.Shifted(s), energyDelta)
		if raw <= 0 {
			continue
		}
		score := raw - shiftCost*math.Abs(float64(s))
		if score > bestScore {
			best, bestScore = s, score
		}
	}
	return best, math.Max(bestScore, 0)
}

// sessionSound is the sound to stay close to: the current song, with the recent history pulling a little.
func sessionSound(lib map[string]*Analysis, a *Analysis, history []string) []float64 {
	if len(a.Embedding) == 0 {
		return nil
	}
	out := make([]float64, len(a.Embedding))
	copy(out, a.Embedding)
	const recent = 3
	start := max(0, len(history)-recent)
	for _, id := range history[start:] {
		if h := lib[id]; h != nil && len(h.Embedding) == len(out) {
			for i, v := range h.Embedding {
				out[i] += 0.3 * v
			}
		}
	}
	return out
}

func cosine(a, b []float64) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var dot, na, nb float64
	for i := range a {
		dot += a[i] * b[i]
		na += a[i] * a[i]
		nb += b[i] * b[i]
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return dot / math.Sqrt(na*nb)
}

func pearson(a, b []float64) float64 {
	if len(a) == 0 || len(a) != len(b) {
		return 0
	}
	var ma, mb float64
	for i := range a {
		ma += a[i]
		mb += b[i]
	}
	n := float64(len(a))
	ma /= n
	mb /= n
	var dot, na, nb float64
	for i := range a {
		da := a[i] - ma
		db := b[i] - mb
		dot += da * db
		na += da * da
		nb += db * db
	}
	if na == 0 || nb == 0 {
		return 0
	}
	return dot / math.Sqrt(na*nb)
}

// vocalFlowScore measures rhythmic vocal cadence compatibility (0..1) between A's outgoing flow and B's
// incoming flow using mean-centered bar-accent correlation, exact/half/double-time syllable-rate fit,
// and straight-vs-triplet feel similarity. Returns (0, false) when either track lacks vocal cadence data.
func vocalFlowScore(a, b *Analysis) (float64, bool) {
	if a.VocalCadence == nil || b.VocalCadence == nil {
		return 0, false
	}
	aGrid := a.VocalCadence.OutroGrid
	if len(aGrid) == 0 {
		aGrid = a.VocalCadence.FullGrid
	}
	bGrid := b.VocalCadence.IntroGrid
	if len(bGrid) == 0 {
		bGrid = b.VocalCadence.FullGrid
	}
	if len(aGrid) == 0 || len(aGrid) != len(bGrid) {
		return 0, false
	}
	accentFit := clamp01(0.5 + 0.5*pearson(aGrid, bGrid))
	ra, rb := a.VocalCadence.SyllablesPerBeat, b.VocalCadence.SyllablesPerBeat
	rateFit := 0.7
	if ra > 0 && rb > 0 {
		r1 := math.Exp(-math.Abs(ra-rb) / 1.5)
		r2 := 0.85 * math.Exp(-math.Abs(ra-2*rb)/1.5)
		r3 := 0.85 * math.Exp(-math.Abs(2*ra-rb)/1.5)
		rateFit = math.Max(r1, math.Max(r2, r3))
	}
	feelFit := clamp01(1.0 - math.Abs(a.VocalCadence.TripletShare-b.VocalCadence.TripletShare))
	return clamp01(0.50*accentFit + 0.35*rateFit + 0.15*feelFit), true
}

func songName(a *Analysis) string {
	title := strings.ToLower(a.Source.Title)
	if i := strings.IndexAny(title, "(["); i > 0 {
		title = title[:i]
	}
	if i := strings.Index(title, " - "); i > 0 {
		title = title[:i]
	}
	return strings.ToLower(strings.TrimSpace(a.Source.Artist)) + "\x00" + strings.TrimSpace(title)
}

func normText(s string) string {
	return strings.ToLower(strings.TrimSpace(s))
}

// diversityPenalty strongly discourages clustering multiple tracks from the same artist or album within a set,
// both in the immediate recent window (last 6 tracks) and cumulatively across the whole session.
func diversityPenalty(lib map[string]*Analysis, curID string, history, exclude []string, cand *Analysis) float64 {
	artist := normText(cand.Source.Artist)
	album := normText(cand.Source.Album)
	if artist == "" && album == "" {
		return 0
	}

	// Recent sequence (ordered oldest -> newest, ending with curID).
	seq := make([]string, 0, len(history)+1)
	seq = append(seq, history...)
	if curID != "" {
		seq = append(seq, curID)
	}
	recentStart := max(0, len(seq)-6)
	recent := seq[recentStart:]

	pen := 0.0
	for i, id := range recent {
		p := lib[id]
		if p == nil {
			continue
		}
		// 1.0 for immediately previous track, tapering to ~0.55 six tracks back.
		w := 0.5 + 0.5*float64(i+1)/float64(len(recent))
		if album != "" && normText(p.Source.Album) == album {
			pen += 0.45 * w
		}
		if artist != "" && normText(p.Source.Artist) == artist {
			pen += 0.40 * w
		}
	}

	// Cumulative session counts across history, current, and excluded (already played or queued).
	seen := map[string]bool{}
	albumCount, artistCount := 0, 0
	for _, id := range append(seq, exclude...) {
		if seen[id] {
			continue
		}
		seen[id] = true
		p := lib[id]
		if p == nil {
			continue
		}
		if album != "" && normText(p.Source.Album) == album {
			albumCount++
		}
		if artist != "" && normText(p.Source.Artist) == artist {
			artistCount++
		}
	}
	if albumCount > 0 {
		pen += 0.25 * float64(albumCount)
	}
	if artistCount > 0 {
		pen += 0.18 * float64(artistCount)
	}
	return pen
}

// noveltyAdjustment balances unheard discoveries with familiar tracks and penalizes songs played very recently.
// Returns 0 when no per-user stats are provided.
func noveltyAdjustment(stats map[string]TrackStats, now time.Time, curID string, history []string, candID string) float64 {
	if len(stats) == 0 {
		return 0
	}
	st := stats[candID]
	unheard := st.PlayCount == 0
	lightlyPlayed := st.PlayCount > 0 && st.PlayCount <= 2

	// Inspect the recent 3 tracks (ending with curID) to see if the mix needs novelty or a familiar anchor.
	recent := make([]string, 0, 4)
	if len(history) > 2 {
		recent = append(recent, history[len(history)-2:]...)
	} else {
		recent = append(recent, history...)
	}
	if curID != "" {
		recent = append(recent, curID)
	}
	recentUnheard := 0
	recentFamiliar := 0
	for _, id := range recent {
		if stats[id].PlayCount == 0 {
			recentUnheard++
		} else {
			recentFamiliar++
		}
	}
	lastWasUnheard := curID != "" && stats[curID].PlayCount == 0

	adj := 0.0
	switch {
	case recentFamiliar >= 2 && recentUnheard == 0:
		// Several familiar tracks in a row: actively introduce an unheard discovery.
		if unheard {
			adj += 0.20
		} else if lightlyPlayed {
			adj += 0.08
		}
	case lastWasUnheard:
		// Just played a discovery: anchor with a familiar track (or keep light novelty).
		if !unheard {
			adj += 0.10
		} else {
			adj += 0.02
		}
	default:
		// Starting from a familiar seed or balanced set: gently favor unheard/lightly-played tracks.
		if unheard {
			adj += 0.12
		} else if lightlyPlayed {
			adj += 0.05
		}
	}

	// Recent-play cooldown: avoid spinning tracks the user already heard in the last few days.
	if !st.LastPlayed.IsZero() && !now.IsZero() {
		age := now.Sub(st.LastPlayed)
		switch {
		case age < 24*time.Hour:
			adj -= 0.22
		case age < 7*24*time.Hour:
			adj -= 0.12
		}
	}
	return adj
}

// moodWhiplashPenalty discourages abrupt single-step energy shocks (e.g. a quiet melancholic track jumping
// straight into a brickwalled club banger) and 3-track emotional yo-yos (down -> up -> down or up -> down -> up).
func moodWhiplashPenalty(lib map[string]*Analysis, curID string, history []string, cand *Analysis) float64 {
	cur := lib[curID]
	if cur == nil || cand == nil {
		return 0
	}
	eCur := cur.trackEnergy()
	eCand := cand.trackEnergy()
	step := eCand - eCur
	absStep := math.Abs(step)

	pen := 0.0
	// Allow smooth 0.20 energy steps; penalize sharper shocks steeply so sets build/ease rather than whiplash.
	if absStep > 0.20 {
		pen += (absStep - 0.20) * 0.90
	}

	// Penalize sharp 3-track direction reversals (e.g. melancholy -> upbeat -> melancholy).
	if len(history) > 0 {
		if prev := lib[history[len(history)-1]]; prev != nil {
			prevStep := eCur - prev.trackEnergy()
			if (prevStep > 0.14 && step < -0.14) || (prevStep < -0.14 && step > 0.14) {
				pen += 0.22
			}
		}
	}

	// Semantic mood continuity when Essentia mood tags or user overrides are available.
	// Thresholds calibrated against real Essentia Discogs-EffNet head spreads (where opposite-vibe pairs
	// typically sit around 0.28..0.40 Euclidean distance and 0.35..0.55 single-axis shifts).
	mCur, mCand := cur.effectiveMood(), cand.effectiveMood()
	if mCur != nil && mCand != nil {
		vCur, vCand := moodValence(mCur), moodValence(mCand)
		vStep := vCand - vCur
		if math.Abs(vStep) > 0.45 {
			pen += (math.Abs(vStep) - 0.45) * 0.45
		}
		aggDiff := math.Abs(mCand.Aggressive - mCur.Aggressive)
		if aggDiff > 0.42 {
			pen += 0.22
		} else if aggDiff > 0.30 && (mCur.Relaxed > 0.55 || mCand.Relaxed > 0.55) {
			// Chill/experimental track jumping into aggressive/noise production (e.g. miu -> Dumbest Girl Alive,
			// Trials of the Past -> Guillotine, Dance Now -> DNA.), without penalizing energetic rap -> slightly harder rap.
			pen += 0.22
		}
		// Upward half-time -> double-time (2x BPM) gear shift into a noticeably more aggressive, less relaxed track
		// (e.g. 70 -> 140 BPM into dubstep or grime) feels jarring even when octave-folded tempo matches cleanly.
		if cur.BPM > 0 && cand.BPM/cur.BPM >= 1.75 &&
			mCand.Aggressive-mCur.Aggressive > 0.15 && mCur.Relaxed-mCand.Relaxed > 0.18 {
			pen += 0.18
		}
		if math.Abs(mCand.Relaxed-mCur.Relaxed) > 0.40 && math.Abs(mCand.Party-mCur.Party) > 0.40 {
			// Intimate relaxed track slamming into a club party banger (e.g. Under -> B2b).
			pen += 0.22
		}
		if mCur.Sad >= 0.25 && mCur.Relaxed >= 0.55 && mCand.Party >= 0.75 && mCand.Aggressive-mCur.Aggressive >= 0.20 {
			// Fragile/melancholic track jumping into an aggressive high-party club beat (e.g. Loading -> Go Bang).
			pen += 0.18
		}
		if math.Abs(mCand.Danceable-mCur.Danceable) > 0.30 && math.Abs(mCand.Party-mCur.Party) > 0.25 {
			// Club/dancefloor groove abruptly dropping into a non-danceable track (or vice versa).
			pen += 0.22
		}
		if d := moodDistance(mCur, mCand); d > 0.19 {
			pen += (d - 0.19) * 1.25
		}
		if len(history) > 0 {
			if prev := lib[history[len(history)-1]]; prev != nil && prev.effectiveMood() != nil {
				prevVStep := vCur - moodValence(prev.effectiveMood())
				if (prevVStep > 0.35 && vStep < -0.35) || (prevVStep < -0.35 && vStep > 0.35) {
					pen += 0.20
				}
			}
		}
	}
	return pen
}

// shortTrackPenalty discourages auto-selecting brief album interludes/skits (< 95 s) in the middle of a set,
// while still allowing them if the user explicitly queues them via PlanTo.
func shortTrackPenalty(cand *Analysis) float64 {
	if cand == nil {
		return 0
	}
	switch {
	case cand.Duration < 75:
		return 0.28
	case cand.Duration < 95:
		return 0.12
	default:
		return 0
	}
}

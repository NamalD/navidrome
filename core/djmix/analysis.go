// Package djmix plans DJ mixes from the per-song analyses contrib/djanalysis uploads: single-step picks,
// multi-track beam-search sets along an energy wave, playlist/queue Smart DJ Order sequencing, and smooth
// musical transitions (3-band EQ blend, filter sweep, reverb wash, echo-out, phrase cut, adaptive fade, and
// intro/outro stem blends). The web player performs the live mixing.
package djmix

import (
	"encoding/json"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"sync/atomic"
)

// Section labels a phrase span of a song (populated by schema 2+ analyses).
type Section struct {
	StartBar int    `json:"start_bar"`
	EndBar   int    `json:"end_bar"`
	Label    string `json:"label"` // intro, verse, chorus, breakdown, drop, outro
}

// StemInfo describes optional intro/outro stem clips uploaded for a song (schema 3).
type StemInfo struct {
	IntroEnd   float64  `json:"intro_end"`
	OutroStart float64  `json:"outro_start"`
	Parts      []string `json:"parts"`
}

// Grid summarises the fitted beat grid quality from contrib/djanalysis.
type Grid struct {
	BPM               float64 `json:"bpm"`
	FirstBeat         float64 `json:"first_beat"`
	LocalJitter       float64 `json:"local_jitter"`
	Drift             float64 `json:"drift"`
	OnGrid            float64 `json:"on_grid"`
	OctaveSwitchShare float64 `json:"octave_switch_share"`
}

// Mood holds per-track classification probabilities (0..1) from Essentia Discogs-EffNet heads
// (or explicit user overrides saved via PUT /api/dj/analysis/{id}/mood).
type Mood struct {
	Sad        float64 `json:"sad"`
	Happy      float64 `json:"happy"`
	Relaxed    float64 `json:"relaxed"`
	Aggressive float64 `json:"aggressive"`
	Party      float64 `json:"party"`
	Danceable  float64 `json:"danceable"`
}

// Style is one of a song's likeliest Discogs styles from djanalysis (Essentia's genre_discogs400 head on the same
// sound embedding), stored as ["Genre---Style", probability]. Only Explanation uses it; the planner does not score it.
type Style struct {
	Name string  // "Electronic---IDM"
	P    float64 // mean probability over the song, 0..1
}

// UnmarshalJSON reads ["Genre---Style", probability]. Anything else leaves the style empty instead of failing,
// so a malformed style never costs a song its analysis.
func (s *Style) UnmarshalJSON(b []byte) error {
	var raw []json.RawMessage
	if json.Unmarshal(b, &raw) != nil || len(raw) != 2 ||
		json.Unmarshal(raw[0], &s.Name) != nil || json.Unmarshal(raw[1], &s.P) != nil {
		*s = Style{}
	}
	return nil
}

func (s Style) MarshalJSON() ([]byte, error) { return json.Marshal([]any{s.Name, s.P}) }

// short is the style without its genre ("IDM" for "Electronic---IDM").
func (s Style) short() string {
	if i := strings.LastIndex(s.Name, "---"); i >= 0 {
		return s.Name[i+3:]
	}
	return s.Name
}

// VocalCadence stores rhythmic vocal flow/cadence fingerprints folded onto the bar subdivision grid
// (16th-note histograms for intro/outro/full vocal bars, syllable onset rate per beat, and triplet feel).
type VocalCadence struct {
	IntroGrid        []float64 `json:"intro_grid,omitempty"`
	OutroGrid        []float64 `json:"outro_grid,omitempty"`
	FullGrid         []float64 `json:"full_grid,omitempty"`
	SyllablesPerBeat float64   `json:"syllables_per_beat,omitempty"`
	TripletShare     float64   `json:"triplet_share,omitempty"`
	VocalBars        int       `json:"vocal_bars,omitempty"`
	Source           string    `json:"source,omitempty"`
}

// Analysis is the part of a song's analysis document (contrib/djanalysis, schema 1-3) the planner reads.
// Times are seconds into the song as recorded, before any tempo change.
type Analysis struct {
	Schema        int           `json:"schema"`
	Duration      float64       `json:"duration"`
	BPM           float64       `json:"bpm"`
	Grid          *Grid         `json:"grid,omitempty"`
	Beatless      bool          `json:"beatless"`
	Beats         []float64     `json:"beats"`
	Downbeats     []float64     `json:"downbeats"`
	BeatsPerBar   int           `json:"beats_per_bar,omitempty"`
	Key           Key           `json:"key"`
	LoudnessLUFS  *float64      `json:"loudness_lufs,omitempty"`
	BarEnergy     [][4]float64  `json:"bar_energy_db,omitempty"`   // [low, mid, high, full] dB per bar
	BarVocalRatio  []float64     `json:"bar_vocal_ratio,omitempty"` // 0..1 vocal prominence per bar (schema 2+)
	VocalCadence   *VocalCadence `json:"vocal_cadence,omitempty"`   // rhythmic vocal flow vectors
	VocalHarshness *float64      `json:"vocal_harshness,omitempty"` // 0..1 screamed-vocal harshness from Demucs vocal stem (nil when instrumental/unanalysed)
	Phrases       []int         `json:"phrases"`                   // indices into Downbeats where a section starts
	Sections      []Section     `json:"sections,omitempty"`        // named sections (schema 2+)
	Mood          *Mood         `json:"mood,omitempty"`            // automatic Essentia mood probabilities
	MoodOverride  *Mood         `json:"mood_override,omitempty"`   // user-corrected mood tags (takes precedence)
	Stems         *StemInfo     `json:"stems,omitempty"`           // intro/outro stem clips (schema 3)
	LyricsMood    *LyricsMood   `json:"lyrics_mood,omitempty"`     // lyric mood (djanalysis lyrics), weighed with the sound
	Styles        []Style       `json:"styles,omitempty"`          // likeliest Discogs styles; only explains picks
	Embedding     []float64     `json:"embedding"`
	Source        struct {
		Artist string `json:"artist"`
		Title  string `json:"title"`
		Album  string `json:"album"`
	} `json:"source"`

	// derived caches values computed from the fields above (see stats). Set planning reads them thousands of
	// times per request; the Library shares one Analysis between requests, hence the atomic pointer. Callers that
	// change the fields above after planning must not reuse the Analysis.
	derived atomic.Pointer[derivedStats]
}

// derivedStats holds per-song values that depend only on the analysis document.
type derivedStats struct {
	medianBand  [4]float64
	beatsPerBar int
}

// stats returns the cached derived values, computing them on first use. Two goroutines racing here compute
// the same values, so either store wins.
func (a *Analysis) stats() *derivedStats {
	if d := a.derived.Load(); d != nil {
		return d
	}
	d := &derivedStats{beatsPerBar: a.computeBeatsPerBar()}
	for band := range d.medianBand {
		d.medianBand[band] = a.computeMedianBand(band)
	}
	a.derived.Store(d)
	return d
}

// Key is a musical key: a pitch class (0 = C) and mode.
type Key struct {
	PitchClass int    `json:"pitch_class"`
	Minor      bool   `json:"minor"`
	Confidence string `json:"confidence"` // high, medium or low
}

// Supported schema range this package reads.
const (
	SupportedSchema    = 1
	MinSupportedSchema = 1
	MaxSupportedSchema = 3
)

// ParseAnalysis reads an analysis document (schema 1, 2 or 3), normalising the embedding to unit length.
func ParseAnalysis(doc []byte) (*Analysis, error) {
	var a Analysis
	if err := json.Unmarshal(doc, &a); err != nil {
		return nil, err
	}
	if a.Schema < MinSupportedSchema || a.Schema > MaxSupportedSchema {
		return nil, fmt.Errorf("analysis schema %d, want %d..%d", a.Schema, MinSupportedSchema, MaxSupportedSchema)
	}
	normalize(a.Embedding)
	if a.LyricsMood != nil {
		normalize(a.LyricsMood.Embedding)
	}
	if a.VocalHarshness != nil {
		v := *a.VocalHarshness
		if math.IsNaN(v) || math.IsInf(v, 0) {
			a.VocalHarshness = nil
		} else {
			c := clamp01(v)
			a.VocalHarshness = &c
		}
	}
	return &a, nil
}

// normalize scales v to unit length in place (a zero vector stays as it is).
func normalize(v []float64) {
	var norm float64
	for _, x := range v {
		norm += x * x
	}
	if norm > 0 {
		norm = math.Sqrt(norm)
		for i := range v {
			v[i] /= norm
		}
	}
}

// beatmatchable reports whether a song has a beat grid steady enough to blend on.
func (a *Analysis) beatmatchable() bool {
	if a.Beatless || a.BPM <= 0 || len(a.Downbeats) < 8 {
		return false
	}
	if a.Grid != nil {
		// Reject hallucinated rapid-pulse grids on ambient/glitch tracks (e.g. >210 BPM with high octave hopping),
		// while preserving rock-solid double-time tracks (e.g. Kendrick Lamar - FEEL. at 220 BPM, on_grid >= 0.95).
		if a.Grid.BPM > 210 && a.Grid.OctaveSwitchShare > 0.28 && a.Grid.OnGrid < 0.95 {
			return false
		}
	}
	// Reject tracks where beat_this emitted mostly degenerate 1-beat "bars" (ambient/organ/drone hallucinations),
	// allowing slightly more extra downbeat markers on metronome-tight electronic grids (e.g. Overmono Remix).
	if len(a.Downbeats) >= 16 && len(a.Beats) >= 16 {
		singleBeatBars, totalBars := 0, 0
		bi := 0
		for i := 0; i < len(a.Downbeats)-1; i++ {
			d0, d1 := a.Downbeats[i], a.Downbeats[i+1]
			if d1 <= d0 {
				continue
			}
			for bi < len(a.Beats) && a.Beats[bi] < d0-0.05 {
				bi++
			}
			n := 0
			for j := bi; j < len(a.Beats) && a.Beats[j] < d1-0.05; j++ {
				n++
			}
			totalBars++
			if n <= 1 {
				singleBeatBars++
			}
		}
		sbLimit := 0.42
		if a.Grid != nil && a.Grid.LocalJitter <= 0.016 && a.Grid.OnGrid >= 0.75 {
			sbLimit = 0.48
		}
		if totalBars >= 12 && float64(singleBeatBars)/float64(totalBars) > sbLimit {
			return false
		}
	}
	return true
}

// beatsPerBar returns the track's meter (beats per bar): explicit BeatsPerBar if valid and consistent,
// otherwise inferred from non-splintered beat counts between consecutive downbeats (snapped to 3, 4 or 6; default 4).
func (a *Analysis) beatsPerBar() int { return a.stats().beatsPerBar }

func (a *Analysis) computeBeatsPerBar() int {
	if len(a.Downbeats) >= 16 && len(a.Beats) >= 32 && a.BPM > 0 {
		// Check whether an explicit BeatsPerBar==3 was actually caused by splintered downbeats on a 4/4 track:
		// count genuine bar intervals (ignoring 1-beat/2-beat splinters) and prefer 4 unless 3 clearly dominates.
		if a.BeatsPerBar == 3 {
			c3, c4 := a.barBeatCounts34()
			if c4 > 0 && float64(c4) >= 0.45*float64(c3+c4) {
				return 4
			}
		}
	}
	if a.BeatsPerBar >= 2 && a.BeatsPerBar <= 12 {
		return a.BeatsPerBar
	}
	if len(a.Downbeats) < 4 || len(a.Beats) < 8 {
		return 4
	}
	counts := make([]int, 0, len(a.Downbeats)-1)
	bi := 0
	for i := 0; i < len(a.Downbeats)-1; i++ {
		d0, d1 := a.Downbeats[i], a.Downbeats[i+1]
		if d1 <= d0 {
			continue
		}
		for bi < len(a.Beats) && a.Beats[bi] < d0-0.05 {
			bi++
		}
		n := 0
		for j := bi; j < len(a.Beats) && a.Beats[j] < d1-0.05; j++ {
			n++
		}
		if n >= 3 && n <= 12 {
			counts = append(counts, n)
		}
	}
	if len(counts) < 3 {
		return 4
	}
	sort.Ints(counts)
	med := counts[len(counts)/2]
	switch med {
	case 3, 4, 6:
		return med
	default:
		return 4
	}
}

func (a *Analysis) barBeatCounts34() (int, int) {
	c3, c4 := 0, 0
	bi := 0
	for i := 0; i < len(a.Downbeats)-1; i++ {
		d0, d1 := a.Downbeats[i], a.Downbeats[i+1]
		if d1 <= d0 {
			continue
		}
		for bi < len(a.Beats) && a.Beats[bi] < d0-0.05 {
			bi++
		}
		n := 0
		for j := bi; j < len(a.Beats) && a.Beats[j] < d1-0.05; j++ {
			n++
		}
		switch n {
		case 3:
			c3++
		case 4:
			c4++
		}
	}
	return c3, c4
}

// gridPhaseOff returns how far timestamp `t` sits from the track's canonical fitted grid (0..0.5 beats).
// Returns 0 when no grid metadata is present.
func (a *Analysis) gridPhaseOff(t float64) float64 {
	if a.Grid == nil || a.Grid.BPM <= 0 {
		return 0
	}
	period := 60.0 / a.Grid.BPM
	k := math.Round((t - a.Grid.FirstBeat) / period)
	return math.Abs(t-(a.Grid.FirstBeat+k*period)) / period
}

// localBeatSteady reports whether the detected beats around [fromSec, toSec] hold a steady straight grid
// matching the song's canonical tempo (allowing half/double time) with RMS scatter <= 40 ms and no mid-window
// beat switch — mirroring the browser mixer's beatWarp constraints so doomed blends plan clean non-blend exits.
func (a *Analysis) localBeatSteady(fromSec, toSec float64) bool {
	if a.BPM <= 0 || len(a.Beats) < 8 {
		return true
	}
	expected := 60.0 / a.BPM
	lo := fromSec - 4*expected
	hi := toSec + 2*expected
	var sel []float64
	var gaps []float64
	prev := -1.0
	for _, b := range a.Beats {
		if b < lo {
			continue
		}
		if b > hi {
			break
		}
		sel = append(sel, b)
		if prev >= 0 && b > prev {
			gaps = append(gaps, b-prev)
		}
		prev = b
	}
	if len(sel) < 8 {
		// Sparse/beatless intro or outro spanning >= 8 canonical beats with fewer than 8 beats cannot be locked.
		return toSec-fromSec < 8*expected
	}
	if len(gaps) < 6 {
		return true
	}
	periodMatches := func(p float64) (float64, bool) {
		bestOff := math.Inf(1)
		bestMult := 1.0
		for _, mult := range []float64{0.5, 1.0, 2.0} {
			off := math.Abs(p/(expected*mult) - 1.0)
			if off < bestOff {
				bestOff = off
				bestMult = mult
			}
		}
		return bestMult, bestOff <= 0.035
	}
	steadySlice := func(s []float64) (float64, bool) {
		cp := append([]float64(nil), s...)
		sort.Float64s(cp)
		med := cp[len(cp)/2]
		return periodMatches(med)
	}
	if _, ok := steadySlice(gaps); !ok {
		return false
	}
	// When the window spans enough beats, verify both halves hold the tempo so a mid-blend tempo switch
	// (like a sudden beat switch) is not hidden by the overall median.
	if len(gaps) >= 12 {
		mid := len(gaps) / 2
		m1, ok1 := steadySlice(gaps[:mid])
		m2, ok2 := steadySlice(gaps[mid:])
		if !ok1 || !ok2 || m1 != m2 {
			return false
		}
	}

	// Fit a straight grid through `sel` (same snap/inlier/RMS criteria as ui/src/audioplayer/dj/warp.js fitGrid).
	sortedGaps := append([]float64(nil), gaps...)
	sort.Float64s(sortedGaps)
	period0 := sortedGaps[len(sortedGaps)/2]
	if period0 <= 0.1 {
		return false
	}
	const snapFrac = 0.20
	const maxRMS = 0.040
	anchors := min(8, len(sel))
	bestN := 0
	bestT0, bestPeriod := 0.0, period0
	for ai := 0; ai < anchors; ai++ {
		idx := 0
		if anchors > 1 {
			idx = ai * (len(sel) - 1) / (anchors - 1)
		}
		t0, p := sel[idx], period0
		ok := true
		for _, maxK := range []int{4, 8, 16, 32, 64, 100000} {
			for iter := 0; iter < 2; iter++ {
				var n int
				var sk, sy, skk, sky float64
				for _, b := range sel {
					k := math.Round((b - t0) / p)
					if math.Abs(k) > float64(maxK) || math.Abs(b-(t0+k*p)) > snapFrac*p {
						continue
					}
					n++
					sk += k
					sy += b
					skk += k * k
					sky += k * b
				}
				denom := float64(n)*skk - sk*sk
				if n < 4 || math.Abs(denom) < 1e-9 {
					ok = false
					break
				}
				p = (float64(n)*sky - sk*sy) / denom
				t0 = (sy - p*sk) / float64(n)
				if p <= 0.1 {
					ok = false
					break
				}
			}
			if !ok {
				break
			}
		}
		if !ok {
			continue
		}
		n := 0
		for _, b := range sel {
			k := math.Round((b - t0) / p)
			if math.Abs(b-(t0+k*p)) <= snapFrac*p {
				n++
			}
		}
		if n > bestN {
			bestN = n
			bestT0, bestPeriod = t0, p
		}
	}
	minInliers := max(len(sel)/3, min(12, len(sel)/2))
	if len(sel) >= 12 {
		minInliers = max(12, len(sel)/3)
	}
	if bestN < minInliers {
		return false
	}
	if _, ok := periodMatches(bestPeriod); !ok {
		return false
	}
	sq := 0.0
	for _, b := range sel {
		k := math.Round((b - bestT0) / bestPeriod)
		d := math.Abs(b - (bestT0 + k*bestPeriod))
		if d <= snapFrac*bestPeriod {
			sq += d * d
		}
	}
	rms := math.Sqrt(sq / float64(bestN))
	return rms <= maxRMS
}

// canonicalOutEnd returns the recorded song time for the end of a `bars`-bar transition starting at `outBar`.
// Uses a.Downbeats[outBar+bars] when it matches the canonical bar duration (within 8%); otherwise snaps to the
// canonical bar span so splintered/duplicate downbeats never distort the mixer's bar length.
func (a *Analysis) canonicalOutEnd(outBar, bars, bpb int) float64 {
	outStart := a.Downbeats[outBar]
	if a.BPM <= 0 || bars <= 0 {
		endBar := min(outBar+bars, len(a.Downbeats)-1)
		return a.Downbeats[endBar]
	}
	barSec := float64(bpb) * 60.0 / a.BPM
	expectedSpan := float64(bars) * barSec
	if outBar+bars < len(a.Downbeats) {
		rawSpan := a.Downbeats[outBar+bars] - outStart
		// Accept direct downbeat index when it matches canonical duration (or exact half/double-time bars).
		for _, mult := range []float64{0.5, 1.0, 2.0} {
			if math.Abs(rawSpan/(expectedSpan*mult)-1.0) <= 0.08 {
				return a.Downbeats[outBar+bars]
			}
		}
	}
	target := math.Min(a.Duration, outStart+expectedSpan)
	// Snap to a nearby downbeat if one sits within 15% of a bar of target.
	best := target
	bestDist := 0.15 * barSec
	for _, d := range a.Downbeats {
		if dist := math.Abs(d - target); dist < bestDist {
			bestDist = dist
			best = d
		}
	}
	if best <= outStart {
		return math.Min(a.Duration, outStart+expectedSpan)
	}
	return best
}

// trackEnergy returns a 0..1 perceived energy estimate derived from bar_energy_db (low/full bands),
// integrated loudness, tempo, and (when available) Essentia audio mood intensity (aggressive/party/relaxed).
// Returns 0.5 when no per-bar energy data is available.
func (a *Analysis) trackEnergy() float64 {
	if a.Beatless {
		return 0.22
	}
	if len(a.BarEnergy) == 0 {
		if a.BPM <= 0 {
			return 0.5
		}
		return clamp01(0.35 + 0.35*tempoEnergy(a.BPM))
	}
	medFull := a.medianBand(3)
	medLow := a.medianBand(0)
	medHigh := a.medianBand(2)
	// Full-band RMS in dB typically spans ~-28 dB (quiet acoustic/ambient) to ~-6 dB (loud club master).
	fullNorm := clamp01((medFull + 26.0) / 20.0)
	// Low vs high FFT band ratio cancels FFT window length N and measures bass drive (~5 dB airy to +35 dB bass-heavy).
	lowNorm := clamp01((medLow - medHigh - 5.0) / 30.0)
	bpmNorm := tempoEnergy(a.BPM)
	var base float64
	if a.LoudnessLUFS != nil {
		// Mastered integrated loudness (-20 LUFS delicate ballad -> -6 LUFS aggressive club track) captures
		// production compression and intensity that survives trim leveling.
		lufsNorm := clamp01((*a.LoudnessLUFS + 20.0) / 14.0)
		base = clamp01(0.35*fullNorm + 0.25*lufsNorm + 0.25*lowNorm + 0.15*bpmNorm)
	} else {
		base = clamp01(0.50*fullNorm + 0.25*lowNorm + 0.25*bpmNorm)
	}
	if m := a.effectiveMood(); m != nil {
		// Audio mood intensity separates loud mellow tracks from aggressive/high-energy club tracks even when
		// mastered loudness and octave-folded BPM look close.
		moodIntensity := clamp01(0.40*m.Aggressive + 0.35*m.Party + 0.25*(1.0-m.Relaxed))
		return clamp01(0.75*base + 0.25*moodIntensity)
	}
	return base
}

func tempoEnergy(bpm float64) float64 {
	if bpm <= 0 {
		return 0.5
	}
	for bpm < 75 {
		bpm *= 2
	}
	for bpm > 155 {
		bpm /= 2
	}
	return clamp01((bpm - 75.0) / 75.0)
}

// medianBand returns the median dB of one bar_energy_db band (0 low, 1 mid, 2 high, 3 full), or -20 without data.
func (a *Analysis) medianBand(band int) float64 { return a.stats().medianBand[band] }

func (a *Analysis) computeMedianBand(band int) float64 {
	if len(a.BarEnergy) == 0 {
		return -20
	}
	vals := make([]float64, 0, len(a.BarEnergy))
	for _, row := range a.BarEnergy {
		if row[band] > -110 {
			vals = append(vals, row[band])
		}
	}
	if len(vals) == 0 {
		return -20
	}
	sort.Float64s(vals)
	return vals[len(vals)/2]
}

func (a *Analysis) barBand(bar, band int) float64 {
	if bar < 0 || bar >= len(a.BarEnergy) {
		return -120
	}
	return a.BarEnergy[bar][band]
}

func (a *Analysis) barFull(bar int) float64 { return a.barBand(bar, 3) }
func (a *Analysis) barLow(bar int) float64  { return a.barBand(bar, 0) }
func (a *Analysis) medianFull() float64     { return a.medianBand(3) }
func (a *Analysis) medianLow() float64      { return a.medianBand(0) }

// audibleEnd returns the end of the track's last musically audible bar so fades and exits never
// hang in trailing dead silence (e.g. a 15-second silent tail at the end of a file).
func (a *Analysis) audibleEnd() float64 {
	if len(a.BarEnergy) == 0 || len(a.Downbeats) == 0 {
		return a.Duration
	}
	medFull := a.medianFull()
	floor := math.Max(medFull-14.0, -28.0)
	barSec := 2.0
	if a.BPM > 0 {
		barSec = float64(a.beatsPerBar()) * 60.0 / a.BPM
	}
	n := min(len(a.BarEnergy), len(a.Downbeats))
	for i := n - 1; i >= 0; i-- {
		if a.barFull(i) >= floor {
			end := a.Downbeats[i] + barSec
			if i+1 < len(a.Downbeats) && a.Downbeats[i+1] > a.Downbeats[i] && a.Downbeats[i+1]-a.Downbeats[i] <= barSec*1.5 {
				end = a.Downbeats[i+1]
			}
			return math.Min(a.Duration, end)
		}
	}
	return a.Duration
}

// audibleStart skips leading dead-silent bars (e.g. -30 dB ambient pre-roll) on non-beatmatched fades
// so incoming tracks rise smoothly while the outgoing track is still audible.
func (a *Analysis) audibleStart() float64 {
	if len(a.BarEnergy) == 0 || len(a.Downbeats) == 0 {
		return 0
	}
	medFull := a.medianFull()
	floor := math.Min(-28.0, medFull-14.0)
	limit := min(len(a.BarEnergy), len(a.Downbeats), max(1, len(a.BarEnergy)/4))
	for i := 0; i < limit; i++ {
		if a.barFull(i) >= floor {
			return a.Downbeats[i]
		}
	}
	return 0
}

// barVocal returns the 0..1 vocal prominence for bar (0 when schema 1 has no vocal data).
func (a *Analysis) barVocal(bar int) float64 {
	if bar < 0 || bar >= len(a.BarVocalRatio) {
		return 0
	}
	return clamp01(a.BarVocalRatio[bar])
}

// sectionAt returns the semantic section label covering bar, or "" if sections are absent.
func (a *Analysis) sectionAt(bar int) string {
	for _, s := range a.Sections {
		if bar >= s.StartBar && bar < s.EndBar {
			return s.Label
		}
	}
	return ""
}

func (a *Analysis) hasIntroStems() bool {
	if a.Stems == nil {
		return false
	}
	return slices.Contains(a.Stems.Parts, "intro_vocals") && slices.Contains(a.Stems.Parts, "intro_inst")
}

func (a *Analysis) hasOutroStems() bool {
	if a.Stems == nil {
		return false
	}
	return slices.Contains(a.Stems.Parts, "outro_vocals") && slices.Contains(a.Stems.Parts, "outro_inst")
}

func (a *Analysis) hasIntroDrums() bool {
	if a.Stems == nil {
		return false
	}
	return slices.Contains(a.Stems.Parts, "intro_drums")
}

func (a *Analysis) hasOutroDrums() bool {
	if a.Stems == nil {
		return false
	}
	return slices.Contains(a.Stems.Parts, "outro_drums")
}

func (a *Analysis) effectiveMood() *Mood {
	if a.MoodOverride != nil {
		return a.MoodOverride
	}
	return a.Mood
}

// moodValence maps a Mood onto [-1, +1]: negative = melancholy/relaxed, positive = upbeat/party.
func moodValence(m *Mood) float64 {
	if m == nil {
		return 0
	}
	v := (m.Happy + 0.5*m.Party) - (m.Sad + 0.35*m.Relaxed)
	if v < -1 {
		return -1
	}
	if v > 1 {
		return 1
	}
	return v
}

// moodDistance returns the normalized Euclidean distance (0..1) across all 6 mood dimensions.
func moodDistance(a, b *Mood) float64 {
	if a == nil || b == nil {
		return 0
	}
	ds := a.Sad - b.Sad
	dh := a.Happy - b.Happy
	dr := a.Relaxed - b.Relaxed
	da := a.Aggressive - b.Aggressive
	dp := a.Party - b.Party
	dd := a.Danceable - b.Danceable
	return math.Sqrt((ds*ds + dh*dh + dr*dr + da*da + dp*dp + dd*dd) / 6.0)
}

func clamp01(x float64) float64 {
	if x < 0 {
		return 0
	}
	if x > 1 {
		return 1
	}
	return x
}

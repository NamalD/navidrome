package djmix

import (
	"math"
	"strconv"
)

// boundaryBars is how many bars at a song's end (or start) count as its outro (or intro) for SongFeatures.
const boundaryBars = 16

// SongFeatures are the numbers a listener's rating of a mix decision is stored with (see PairFeaturesFor),
// so ratings can later be analysed against them without the analyses they came from.
type SongFeatures struct {
	Label            string   `json:"label"`
	Duration         float64  `json:"duration"`
	BPM              float64  `json:"bpm"`
	Beatless         bool     `json:"beatless,omitempty"`
	Key              string   `json:"key"` // Camelot code, e.g. "8A"
	KeyConfidence    string   `json:"keyConfidence,omitempty"`
	Energy           float64  `json:"energy"` // 0..1, the planner's estimate
	LoudnessLUFS     *float64 `json:"loudnessLufs,omitempty"`
	Mood             *Mood    `json:"mood,omitempty"` // the user's correction when there is one, else the analysis
	MoodOverridden   bool     `json:"moodOverridden,omitempty"`
	VocalRatio       float64  `json:"vocalRatio"`      // mean 0..1 vocal prominence over the song
	IntroVocalRatio  float64  `json:"introVocalRatio"` // over its first 16 bars
	OutroVocalRatio  float64  `json:"outroVocalRatio"` // over its last 16 bars
	SyllablesPerBeat float64  `json:"syllablesPerBeat,omitempty"`
	TripletShare     float64  `json:"tripletShare,omitempty"`
	HasStems         bool     `json:"hasStems,omitempty"`
	LyricValence     *float64 `json:"lyricValence,omitempty"` // -1..1 from its lyric mood, when it has one
	LyricArousal     *float64 `json:"lyricArousal,omitempty"`
	VocalHarshness   *float64 `json:"vocalHarshness,omitempty"` // 0..1 screamed-vocal harshness, when scored
}

// PairFeatures describe the move from song From into song To.
type PairFeatures struct {
	From             *SongFeatures `json:"from,omitempty"`
	To               *SongFeatures `json:"to,omitempty"`
	KeyCompatibility *float64      `json:"keyCompatibility,omitempty"` // 0..1, the planner's harmonic score
	TempoRatio       *float64      `json:"tempoRatio,omitempty"`       // To's BPM over From's
	EnergyDelta      *float64      `json:"energyDelta,omitempty"`      // To's energy minus From's
	SoundSimilarity  *float64      `json:"soundSimilarity,omitempty"`  // cosine of the sound embeddings, -1..1
	VocalFlow        *float64      `json:"vocalFlow,omitempty"`        // 0..1 when both songs have vocal cadence
	MoodDistance     *float64      `json:"moodDistance,omitempty"`     // distance between the effective moods
	LyricSimilarity  *float64      `json:"lyricSimilarity,omitempty"`  // cosine of the lyric mood embeddings, -1..1
}

// FeaturesFor summarises one song's analysis; nil when a is nil.
func FeaturesFor(a *Analysis) *SongFeatures {
	if a == nil {
		return nil
	}
	c := a.Key.Camelot()
	ring := "B"
	if c.Minor {
		ring = "A"
	}
	f := &SongFeatures{
		Label:          songLabel(a),
		Duration:       round3(a.Duration),
		BPM:            round3(a.BPM),
		Beatless:       a.Beatless,
		Key:            strconv.Itoa(c.Number) + ring,
		KeyConfidence:  a.Key.Confidence,
		Energy:         round3(a.trackEnergy()),
		LoudnessLUFS:   a.LoudnessLUFS,
		Mood:           a.effectiveMood(),
		MoodOverridden: a.MoodOverride != nil,
		HasStems:       a.Stems != nil && len(a.Stems.Parts) > 0,
	}
	n := len(a.BarVocalRatio)
	if n > 0 {
		f.VocalRatio = round3(meanVocalRange(a, 0, n))
		f.IntroVocalRatio = round3(meanVocalRange(a, 0, min(boundaryBars, n)))
		f.OutroVocalRatio = round3(meanVocalRange(a, max(0, n-boundaryBars), n))
	}
	if vc := a.VocalCadence; vc != nil {
		f.SyllablesPerBeat = round3(vc.SyllablesPerBeat)
		f.TripletShare = round3(vc.TripletShare)
	}
	if a.hasLyricsMood() {
		v, ar := round3(a.LyricsMood.Valence), round3(a.LyricsMood.Arousal)
		f.LyricValence, f.LyricArousal = &v, &ar
	}
	if a.hasVocalHarshness() {
		vh := round3(*a.VocalHarshness)
		f.VocalHarshness = &vh
	}
	return f
}

// PairFeaturesFor describes the move from a into b. Either may be nil (a song not analysed); the pair values
// need both.
func PairFeaturesFor(a, b *Analysis) PairFeatures {
	p := PairFeatures{From: FeaturesFor(a), To: FeaturesFor(b)}
	if a == nil || b == nil {
		return p
	}
	ptr := func(v float64) *float64 { r := round3(v); return &r }
	p.KeyCompatibility = ptr(KeyCompatibility(a.Key, b.Key))
	if a.BPM > 0 && b.BPM > 0 {
		p.TempoRatio = ptr(b.BPM / a.BPM)
	}
	p.EnergyDelta = ptr(b.trackEnergy() - a.trackEnergy())
	if len(a.Embedding) > 0 && len(a.Embedding) == len(b.Embedding) {
		p.SoundSimilarity = ptr(cosine(a.Embedding, b.Embedding))
	}
	if v, ok := vocalFlowScore(a, b); ok {
		p.VocalFlow = ptr(v)
	}
	if ma, mb := a.effectiveMood(), b.effectiveMood(); ma != nil && mb != nil {
		p.MoodDistance = ptr(moodDistance(ma, mb))
	}
	if a.hasLyricsMood() && b.hasLyricsMood() {
		p.LyricSimilarity = ptr(cosine(a.LyricsMood.Embedding, b.LyricsMood.Embedding))
	}
	return p
}

func songLabel(a *Analysis) string {
	switch {
	case a.Source.Artist != "" && a.Source.Title != "":
		return a.Source.Artist + " - " + a.Source.Title
	default:
		return a.Source.Title
	}
}

func round3(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return 0
	}
	return math.Round(v*1000) / 1000
}

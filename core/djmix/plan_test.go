package djmix

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"time"

	"github.com/navidrome/navidrome/tests"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

// song makes an analysis of a steady track: bpm, bars of 4 beats, a key, and a sound (the embedding points
// along one axis, so songs with the same `sound` are similar).
func song(title string, bpm float64, bars int, key Key, sound int) *Analysis {
	beat := 60 / bpm
	a := &Analysis{Schema: 1, BPM: bpm, Key: key, Duration: float64(bars*4)*beat + 2}
	a.Source.Artist, a.Source.Title = "Artist "+title, title
	for i := 0; i < bars*4; i++ {
		a.Beats = append(a.Beats, 0.5+float64(i)*beat)
		if i%4 == 0 {
			a.Downbeats = append(a.Downbeats, 0.5+float64(i)*beat)
		}
	}
	for p := 0; p < bars; p += 16 {
		a.Phrases = append(a.Phrases, p)
	}
	a.Embedding = make([]float64, 8)
	a.Embedding[sound%8] = 1
	a.Embedding[(sound+1)%8] = 0.2
	return a
}

var (
	cMajor = Key{PitchClass: 0, Confidence: "high"}
	aMinor = Key{PitchClass: 9, Minor: true, Confidence: "high"}
	gMajor = Key{PitchClass: 7, Confidence: "high"}
	fSharp = Key{PitchClass: 6, Confidence: "high"}
)

// best is the top-ranked plan.
func best(lib map[string]*Analysis, req Request) *Plan {
	ranked, err := Rank(lib, req)
	ExpectWithOffset(1, err).ToNot(HaveOccurred())
	return &ranked[0]
}

var _ = Describe("Camelot keys", func() {
	It("places keys on the wheel", func() {
		Expect(cMajor.Camelot()).To(Equal(Camelot{Number: 8}))
		Expect(aMinor.Camelot()).To(Equal(Camelot{Number: 8, Minor: true}))
		Expect(gMajor.Camelot()).To(Equal(Camelot{Number: 9}))
		Expect(Key{PitchClass: 11}.Camelot()).To(Equal(Camelot{Number: 1}))
		Expect(Key{PitchClass: 8, Minor: true}.Camelot()).To(Equal(Camelot{Number: 1, Minor: true}))
	})

	It("scores harmonic moves", func() {
		Expect(KeyCompatibility(cMajor, cMajor)).To(Equal(1.0))
		Expect(KeyCompatibility(cMajor, aMinor)).To(Equal(0.9))
		Expect(KeyCompatibility(cMajor, gMajor)).To(Equal(0.85))
		Expect(KeyCompatibility(cMajor, Key{PitchClass: 2})).To(Equal(0.5)) // D: two steps
		Expect(KeyCompatibility(cMajor, fSharp)).To(Equal(0.0))             // tritone, opposite side
		Expect(KeyCompatibility(Key{PitchClass: 11}, cMajor)).To(Equal(0.0))
	})

	It("finds the semitone shift that fits", func() {
		// C# major, a semitone up from C: shifting it down a semitone makes it C.
		s, score := bestShift(cMajor, Key{PitchClass: 1, Confidence: "high"}, 0, 0)
		Expect(s).To(Equal(-1))
		Expect(score).To(BeNumerically("~", 0.9, 1e-9))
		s, _ = bestShift(cMajor, gMajor, 0, 0)
		Expect(s).To(Equal(0))
	})

	It("never transposes when either key has low confidence", func() {
		cLow := Key{PitchClass: 0, Confidence: "low"}
		csharpHigh := Key{PitchClass: 1, Confidence: "high"}
		csharpLow := Key{PitchClass: 1, Confidence: "low"}

		s, score := bestShift(cLow, csharpHigh, 0, 0)
		Expect(s).To(Equal(0))
		Expect(score).To(BeNumerically("~", 0.25, 1e-9))

		s, _ = bestShift(cMajor, csharpLow, 0, 0)
		Expect(s).To(Equal(0))

		s, _ = bestShift(cLow, csharpLow, 0, 0)
		Expect(s).To(Equal(0))
	})

	It("penalises continuing a shifted chain so natural 0-semitone fits win", func() {
		// Current track is already shifted -1 and sounding in C major.
		// G major fits naturally at 0 semitones (0.85), while C# major needs -1 to match C (1.0 - 0.40 = 0.60).
		sNat, scoreNat := bestShift(cMajor, gMajor, 0, -1)
		sStay, scoreStay := bestShift(cMajor, Key{PitchClass: 1, Confidence: "high"}, 0, -1)
		Expect(sNat).To(Equal(0))
		Expect(sStay).To(Equal(-1))
		Expect(scoreNat).To(BeNumerically(">", scoreStay))
	})
})

var _ = Describe("Choose", func() {
	It("blends into a similar song in a compatible key at a close tempo, on a phrase near the end", func() {
		lib := map[string]*Analysis{
			"a":    song("A", 124, 96, cMajor, 0),
			"good": song("Good", 126, 80, gMajor, 0),
			"far":  song("Far", 90, 80, gMajor, 0),
			// A major (11B): no shift of a semitone brings it near C (8B).
			"clash":   song("Clash", 124, 80, Key{PitchClass: 9, Confidence: "high"}, 0),
			"strange": song("Strange", 124, 80, cMajor, 4),
		}
		p := best(lib, Request{Current: "a", Rate: 1})
		Expect(p.SongID).To(Equal("good"))
		t := p.Transition
		Expect(t.Type).To(Equal(Blend))
		Expect(t.Rate).To(BeNumerically("~", 124.0/126, 1e-9))
		Expect(t.Bars).To(Equal(16))
		a := lib["a"]
		Expect(t.OutStart).To(Equal(a.Downbeats[64])) // the last phrase start with 16 bars after it
		Expect(t.OutEnd).To(Equal(a.Downbeats[80]))
		Expect(t.InStart).To(Equal(lib["good"].Downbeats[0]))
		Expect(t.Semitones).To(Equal(0))
	})

	It("shortens blends that would run long at slow tempos or start early in short songs", func() {
		lib := map[string]*Analysis{
			"slow": song("Slow", 80, 96, cMajor, 0), // 16 bars at 80 BPM would be 48 s
			"next": song("Next", 80, 96, cMajor, 0),
		}
		p := best(lib, Request{Current: "slow"})
		Expect(p.Transition.Bars).To(Equal(8))
		Expect(p.Transition.OutEnd - p.Transition.OutStart).To(BeNumerically("<=", maxBlendSeconds))

		lib = map[string]*Analysis{
			"short": song("Short", 124, 20, cMajor, 0), // 20 bars: a 16-bar blend would start at bar 3
			"next":  song("Next", 124, 64, cMajor, 0),
		}
		p = best(lib, Request{Current: "short"})
		Expect(p.Transition.Bars).To(Equal(8))
		Expect(p.Transition.OutStart).To(BeNumerically(">=", lib["short"].Duration/2))
	})

	It("matches tempo across an octave and follows the current rate", func() {
		lib := map[string]*Analysis{
			"a":    song("A", 140, 64, cMajor, 0),
			"half": song("Half", 71, 64, cMajor, 0),
		}
		p := best(lib, Request{Current: "a", Rate: 1.02})
		Expect(p.Transition.Type).To(Equal(Blend))
		Expect(p.Transition.Rate).To(BeNumerically("~", 140*1.02/142, 1e-9))
	})

	It("echoes out when the tempos are too far apart, and fades for beatless songs", func() {
		lib := map[string]*Analysis{
			"a":   song("A", 124, 64, cMajor, 0),
			"far": song("Far", 95, 64, cMajor, 0),
		}
		p := best(lib, Request{Current: "a", Rate: 1})
		Expect(p.Transition.Type).To(Equal(Echo))
		Expect(p.Transition.Rate).To(Equal(1.0))
		Expect(p.Transition.EchoBeat).To(BeNumerically("~", 60.0/124, 1e-9))
		Expect(p.Transition.OutEnd).To(BeNumerically(">", p.Transition.OutStart))

		amb := song("Ambient", 60, 40, cMajor, 0)
		amb.Beatless = true
		lib["amb"] = amb
		delete(lib, "far")
		p = best(lib, Request{Current: "a", Rate: 1})
		Expect(p.Transition.Type).To(Equal(Fade))
		Expect(p.Transition.OutEnd).To(Equal(lib["a"].Duration))
		Expect(p.Transition.OutEnd - p.Transition.OutStart).To(Equal(fadeSeconds))
	})

	It("never repeats a song or another version of it, and respects allowed", func() {
		live := song("Good (Live)", 124, 64, cMajor, 0)
		live.Source.Artist = "Artist Good"
		lib := map[string]*Analysis{
			"a":     song("A", 124, 64, cMajor, 0),
			"good":  song("Good", 124, 64, cMajor, 0),
			"live":  live,
			"other": song("Other", 124, 64, cMajor, 3),
		}
		for range 20 {
			p, err := Choose(lib, Request{Current: "a", Exclude: []string{"good"}}, rand.New(rand.NewPCG(rand.Uint64(), 0)), nil)
			Expect(err).ToNot(HaveOccurred())
			Expect(p.SongID).To(Equal("other"))
		}
		_, err := Choose(lib, Request{Current: "a", Exclude: []string{"good"}}, rand.New(rand.NewPCG(1, 1)),
			func(id string) bool { return id != "other" })
		Expect(err).To(MatchError(ErrNoCandidates))
	})

	It("transposes by a semitone when that makes the keys fit", func() {
		lib := map[string]*Analysis{
			"a":      song("A", 124, 64, cMajor, 0),
			"csharp": song("C sharp", 124, 64, Key{PitchClass: 1, Confidence: "high"}, 0),
		}
		p := best(lib, Request{Current: "a"})
		Expect(p.Transition.Semitones).To(Equal(-1))
		// The current song's own shift counts: C shifted up is C#, which fits C# as is.
		p = best(lib, Request{Current: "a", Semitones: 1})
		Expect(p.Transition.Semitones).To(Equal(0))
	})

	It("does not pitch-shift pairs when either key is low confidence", func() {
		lib := map[string]*Analysis{
			"a_low":      song("A Low", 124, 64, Key{PitchClass: 0, Confidence: "low"}, 0),
			"a_high":     song("A High", 124, 64, cMajor, 0),
			"csharp_low": song("C sharp Low", 124, 64, Key{PitchClass: 1, Confidence: "low"}, 0),
			"csharp_hi":  song("C sharp Hi", 124, 64, Key{PitchClass: 1, Confidence: "high"}, 0),
		}
		p, err := PlanTo(lib, Request{Current: "a_low"}, "csharp_hi")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Semitones).To(Equal(0))

		p, err = PlanTo(lib, Request{Current: "a_high"}, "csharp_low")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Semitones).To(Equal(0))

		p, err = PlanTo(lib, Request{Current: "a_low"}, "csharp_low")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Semitones).To(Equal(0))
	})

	It("drifts a shifted chain back to 0 semitones when the keys allow", func() {
		// Start on a C# major track currently playing shifted -1 (sounding in C major).
		// Candidate "return_zero" (G major) matches C major at 0 semitones (0.85), while "stay_shifted"
		// (C# major) would match C major only by staying at -1 semitone.
		lib := map[string]*Analysis{
			"cur":          song("Cur", 124, 64, Key{PitchClass: 1, Confidence: "high"}, 0),
			"return_zero":  song("Return Zero", 124, 64, gMajor, 0),
			"stay_shifted": song("Stay Shifted", 124, 64, Key{PitchClass: 1, Confidence: "high"}, 0),
			"next_zero":    song("Next Zero", 124, 64, Key{PitchClass: 2, Confidence: "high"}, 0),
		}
		p := best(lib, Request{Current: "cur", Semitones: -1})
		Expect(p.SongID).To(Equal("return_zero"))
		Expect(p.Transition.Semitones).To(Equal(0))

		set, err := PlanSet(lib, SetRequest{Current: "cur", Semitones: -1, Count: 2}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(2))
		Expect(set.Tracks[0].Transition.Semitones).To(Equal(0))
		Expect(set.Tracks[1].Transition.Semitones).To(Equal(0))
	})

	It("scores non-beatmatched transitions on the unshifted key instead of an unapplied shift", func() {
		// C major -> C# major would get 0.9 if shifted -1 st, but at 124 -> 95 BPM it plans Echo with Semitones=0.
		lib := map[string]*Analysis{
			"a":       song("A", 124, 64, cMajor, 0),
			"csharp":  song("C sharp Far", 95, 64, Key{PitchClass: 1, Confidence: "high"}, 0),
			"natural": song("Natural Far", 95, 64, cMajor, 0),
		}
		pClash, err := PlanTo(lib, Request{Current: "a", Explain: true}, "csharp")
		Expect(err).ToNot(HaveOccurred())
		Expect(pClash.Transition.Type).To(Equal(Echo))
		Expect(pClash.Transition.Semitones).To(Equal(0))
		Expect(pClash.Score.Key).To(Equal(0.0))
		Expect(pClash.Explain.label("key")).To(Equal("Key 8B → 3B"))

		// Fade (beatless) also uses unshifted key score.
		amb := song("Ambient C#", 60, 40, Key{PitchClass: 1, Confidence: "high"}, 0)
		amb.Beatless = true
		lib["amb"] = amb
		pFade, err := PlanTo(lib, Request{Current: "a"}, "amb")
		Expect(err).ToNot(HaveOccurred())
		Expect(pFade.Transition.Type).To(Equal(Fade))
		Expect(pFade.Transition.Semitones).To(Equal(0))
		Expect(pFade.Score.Key).To(Equal(0.0))

		// Among non-beatmatched candidates, an unshifted key match beats one that would have needed a shift.
		ranked, err := Rank(lib, Request{Current: "a", Exclude: []string{"amb"}})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(Equal("natural"))
	})

	It("prefers a short phrase-end fade or cut over an overlap for key-clash pairs without stems", func() {
		// Key-clash pair without stems (Am high -> Cm low, keyScore = 0.25, mirroring Being You -> Everything In Its Right Place).
		a := song("Being You", 128, 132, aMinor, 0)
		a.Phrases = []int{0, 16, 48, 80, 104, 116, 128}
		a.BarEnergy = make([][4]float64, 132)
		a.BarVocalRatio = make([]float64, 132)
		for i := range 132 {
			a.BarEnergy[i] = [4]float64{-12, -10, -14, -9}
			a.BarVocalRatio[i] = 0.55
		}
		b := song("Everything", 124, 120, Key{PitchClass: 0, Minor: true, Confidence: "low"}, 0)
		b.BarEnergy = make([][4]float64, 120)
		b.BarVocalRatio = make([]float64, 120)
		for i := range 120 {
			b.BarEnergy[i] = [4]float64{-12, -10, -14, -10}
			b.BarVocalRatio[i] = 0.10
		}
		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Fade))
		Expect(p.Transition.OutStart).To(Equal(a.Downbeats[128]))
		Expect(p.Transition.OutEnd - p.Transition.OutStart).To(BeNumerically("<=", 6.0))
		Expect(p.Transition.Semitones).To(Equal(0))

		// Clean non-vocal breakdown on A into strong non-vocal entry on B with clashing keys (C major -> F# minor, keyScore=0) uses Cut.
		aCut := song("ClashBreak", 124, 64, cMajor, 0)
		aCut.BarEnergy = make([][4]float64, 64)
		aCut.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			aCut.BarEnergy[i] = [4]float64{-10, -10, -12, -9}
		}
		aCut.Sections = []Section{{StartBar: 48, EndBar: 64, Label: "breakdown"}}
		bCut := song("ClashStrong", 124, 64, Key{PitchClass: 6, Minor: true, Confidence: "high"}, 0)
		bCut.BarEnergy = make([][4]float64, 64)
		bCut.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			bCut.BarEnergy[i] = [4]float64{-10, -10, -12, -9}
		}
		pCut, err := PlanTo(map[string]*Analysis{"a": aCut, "b": bCut}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(pCut.Transition.Type).To(Equal(Cut))
		Expect(pCut.Transition.OutEnd).To(Equal(pCut.Transition.OutStart))
		Expect(pCut.Transition.OutStart).To(BeNumerically(">=", 0.85*aCut.Duration))
	})

	It("places the exit near the song's natural end for tempo-incompatible pairs", func() {
		// 75 BPM -> 175 BPM (2.33x ratio, mirroring Dumbest Girl Alive -> Liquor & Cigarettes),
		// where the last phrase marker is at bar 32 (~70% of the song).
		a := song("Dumbest", 75, 46, Key{PitchClass: 9, Minor: true, Confidence: "low"}, 0)
		a.Phrases = []int{0, 32}
		a.BarEnergy = make([][4]float64, 46)
		for i := range 46 {
			a.BarEnergy[i] = [4]float64{-8, -7, -9, -6}
		}
		b := song("Liquor", 175, 142, Key{PitchClass: 4, Minor: true, Confidence: "high"}, 0)
		b.BarEnergy = make([][4]float64, 142)
		for i := range 142 {
			b.BarEnergy[i] = [4]float64{-8, -7, -9, -6}
		}
		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(BeElementOf(Echo, Reverb))
		Expect(p.Transition.OutStart).To(BeNumerically(">=", 0.85*a.Duration))
		Expect(p.Transition.OutStart).To(BeNumerically(">", a.Downbeats[32]))
		Expect(p.Transition.Semitones).To(Equal(0))
	})

	It("plans a clean late-phrase non-blend when A switches tempo in the outro or B has a jittery intro", func() {
		// Track A: 76 BPM canonical, switches to 100 BPM in the final third (like JID - Surround Sound).
		a := song("BeatSwitch", 76, 64, cMajor, 0)
		beat76 := 60.0 / 76.0
		beat100 := 60.0 / 100.0
		var beatsA []float64
		t := 0.0
		for t < 140.0 {
			beatsA = append(beatsA, t)
			t += beat76
		}
		for t < a.Duration {
			beatsA = append(beatsA, t)
			t += beat100
		}
		a.Beats = beatsA
		a.BarEnergy = make([][4]float64, len(a.Downbeats))
		for i := range a.BarEnergy {
			a.BarEnergy[i] = [4]float64{-8, -7, -9, -6}
		}

		b := song("Steady", 150, 80, cMajor, 0)
		b.BarEnergy = make([][4]float64, len(b.Downbeats))
		for i := range b.BarEnergy {
			b.BarEnergy[i] = [4]float64{-8, -7, -9, -6}
		}

		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(BeElementOf(Echo, Reverb))
		Expect(p.Transition.OutStart).To(BeNumerically(">=", 0.85*a.Duration))

		// Track A steady, Track B has a heavily scattered/jittery intro (like Marina Herlop - ubuntu).
		aSteady := song("SteadyA", 75, 64, cMajor, 0)
		aSteady.BarEnergy = make([][4]float64, len(aSteady.Downbeats))
		for i := range aSteady.BarEnergy {
			aSteady.BarEnergy[i] = [4]float64{-8, -7, -9, -6}
		}
		bLoose := song("LooseIntro", 150, 80, cMajor, 0)
		bLoose.Beats = make([]float64, 0, 320)
		bt := 0.1
		// First 60 beats (~25 s intro) heavily scattered; rest of track steady at 150 BPM so track stays beatmatchable.
		for i := range 60 {
			bLoose.Beats = append(bLoose.Beats, bt)
			if i%3 == 0 {
				bt += 0.56
			} else {
				bt += 0.31
			}
		}
		for bt < bLoose.Duration {
			bLoose.Beats = append(bLoose.Beats, bt)
			bt += 60.0 / 150.0
		}
		bLoose.BarEnergy = make([][4]float64, len(bLoose.Downbeats))
		for i := range bLoose.BarEnergy {
			bLoose.BarEnergy[i] = [4]float64{-8, -7, -9, -6}
		}
		p2, err := PlanTo(map[string]*Analysis{"a": aSteady, "b": bLoose}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p2.Transition.Type).To(BeElementOf(Echo, Reverb))
		Expect(p2.Transition.OutStart).To(BeNumerically(">=", 0.85*aSteady.Duration))
	})

	It("advances inPhrase past an off-grid bar-0 pickup onto the first aligned downbeat", func() {
		b := song("Pickup", 122, 64, cMajor, 0)
		barSec := 4 * 60.0 / 122.0
		beatSec := 60.0 / 122.0
		b.Grid = &Grid{BPM: 122, FirstBeat: 0.18, OnGrid: 0.98, LocalJitter: 0.007}
		b.Downbeats = make([]float64, 64)
		b.Downbeats[0] = 0.02 // ~0.33 beats off-grid pickup
		for i := 1; i < 64; i++ {
			b.Downbeats[i] = 0.18 + float64(i)*barSec
		}
		b.Beats = make([]float64, 0, 256)
		b.Beats = append(b.Beats, 0.02)
		for i := 0; i < 256; i++ {
			b.Beats = append(b.Beats, 0.18+float64(i)*beatSec)
		}
		b.BarEnergy = make([][4]float64, 64)
		for i := range b.BarEnergy {
			b.BarEnergy[i] = [4]float64{-8, -7, -9, -6}
		}
		Expect(inPhrase(b)).To(Equal(1))
	})

	It("does not abandon the final third of an active song to chase a lower-vocal mid-song bar", func() {
		a := song("ActiveSong", 75, 64, cMajor, 0)
		a.Phrases = []int{0, 8, 32, 40} // bar 40 sits at ~62% of the song
		a.BarEnergy = make([][4]float64, 64)
		a.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			a.BarEnergy[i] = [4]float64{-8, -7, -9, -7}
			a.BarVocalRatio[i] = 0.55
		}
		for i := 40; i < 48; i++ {
			a.BarVocalRatio[i] = 0.25 // slightly quieter vocal window at 62%
		}
		b := song("VocalIntro", 75, 64, cMajor, 0)
		b.BarEnergy = make([][4]float64, 64)
		b.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			b.BarEnergy[i] = [4]float64{-8, -7, -9, -7}
			b.BarVocalRatio[i] = 0.70
		}
		outBar, _, _ := chooseBlendWindow(a, b, 8, 0, 4)
		Expect(a.Downbeats[outBar]).To(BeNumerically(">=", 0.72*a.Duration))
	})

	It("penalises jumping from a melancholic relaxed ballad into an aggressive high-party club track", func() {
		ballad := song("Loading", 132, 64, cMajor, 0)
		ballad.Mood = &Mood{Sad: 0.34, Relaxed: 0.65, Aggressive: 0.11, Party: 0.50, Danceable: 0.82}
		club := song("GoBang", 134, 64, cMajor, 0)
		club.Mood = &Mood{Sad: 0.08, Relaxed: 0.59, Aggressive: 0.37, Party: 0.85, Danceable: 0.97}
		fragile := song("Plastic", 132, 64, cMajor, 0)
		fragile.Mood = &Mood{Sad: 0.55, Relaxed: 0.92, Aggressive: 0.04, Party: 0.15, Danceable: 0.67}

		lib := map[string]*Analysis{"a": ballad, "club": club, "fragile": fragile}
		Expect(moodWhiplashPenalty(lib, "a", nil, club)).To(BeNumerically(">", moodWhiplashPenalty(lib, "a", nil, fragile)+0.15))
	})

	It("plans into a song the user queued, even a poor fit", func() {
		lib := map[string]*Analysis{
			"a":   song("A", 124, 64, cMajor, 0),
			"far": song("Far", 95, 64, fSharp, 5),
		}
		p, err := PlanTo(lib, Request{Current: "a"}, "far")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.SongID).To(Equal("far"))
		Expect(p.Transition.Type).To(Equal(Echo))
		_, err = PlanTo(lib, Request{Current: "a"}, "nope")
		Expect(err).To(MatchError(ErrNextNotAnalysed))
	})

	It("needs the current song to be analysed", func() {
		_, err := Choose(map[string]*Analysis{}, Request{Current: "x"}, rand.New(rand.NewPCG(1, 1)), nil)
		Expect(err).To(MatchError(ErrNotAnalysed))
	})

	It("varies the choice among the best few", func() {
		lib := map[string]*Analysis{"a": song("A", 124, 64, cMajor, 0)}
		for i := range 6 {
			lib[fmt.Sprint(i)] = song(fmt.Sprint("S", i), 124+float64(i)*0.2, 64, cMajor, 0)
		}
		seen := map[string]bool{}
		for i := range 50 {
			p, err := Choose(lib, Request{Current: "a"}, rand.New(rand.NewPCG(uint64(i), 9)), nil)
			Expect(err).ToNot(HaveOccurred())
			seen[p.SongID] = true
		}
		Expect(len(seen)).To(BeNumerically(">=", 3))
	})
})

var _ = Describe("Library", func() {
	It("parses stored analyses, skips bad ones and reloads after the TTL", func() {
		ds := &tests.MockDataStore{}
		repo := ds.DJAnalysis(context.Background())
		doc, _ := json.Marshal(song("A", 120, 32, cMajor, 0))
		Expect(repo.Put("a", doc)).To(Succeed())
		Expect(repo.Put("bad", []byte(`{"schema":99}`))).To(Succeed())

		now := time.Unix(1_800_000_000, 0)
		lib := NewLibrary(ds)
		lib.now = func() time.Time { return now }
		songs, err := lib.Songs(context.Background())
		Expect(err).ToNot(HaveOccurred())
		Expect(songs).To(HaveKey("a"))
		Expect(songs).ToNot(HaveKey("bad"))
		Expect(math.Abs(cosine(songs["a"].Embedding, songs["a"].Embedding) - 1)).To(BeNumerically("<", 1e-9))

		Expect(repo.Put("b", doc)).To(Succeed())
		songs, _ = lib.Songs(context.Background())
		Expect(songs).ToNot(HaveKey("b"))
		now = now.Add(libraryTTL + time.Second)
		songs, _ = lib.Songs(context.Background())
		Expect(songs).To(HaveKey("b"))
	})
})

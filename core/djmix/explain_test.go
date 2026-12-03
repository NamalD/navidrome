package djmix

import (
	"math"
	"math/rand/v2"
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

// factorSum is what an explanation's factors add up to, before the planner clamps the total to 0..1.
func factorSum(e *Explanation) float64 {
	var sum float64
	for _, f := range e.Factors {
		sum += f.Points
	}
	return sum
}

var _ = Describe("Explanations", func() {
	lib := func() map[string]*Analysis {
		l := map[string]*Analysis{
			"t0": songWithEnergy("T0", 122, 64, cMajor, 0, -22, -18),
			"t1": songWithEnergy("T1", 124, 64, gMajor, 0, -18, -14),
			"t2": songWithEnergy("T2", 126, 64, Key{PitchClass: 2, Confidence: "high"}, 1, -14, -10),
			"t3": songWithEnergy("T3", 125, 64, gMajor, 2, -16, -12),
			"t4": songWithEnergy("T4", 123, 64, cMajor, 0, -20, -16),
			"t5": songWithEnergy("T5", 121, 64, aMinor, 3, -24, -20),
		}
		l["t4"].Source.Artist = l["t0"].Source.Artist // same artist as the playing song: a spacing penalty
		return l
	}
	stats := map[string]TrackStats{"t1": {PlayCount: 0}, "t3": {PlayCount: 40, LastPlayed: time.Date(2026, 12, 3, 9, 0, 0, 0, time.UTC)}}
	now := time.Date(2026, 12, 3, 10, 0, 0, 0, time.UTC)

	It("leaves plans without one unless asked", func() {
		p, err := Choose(lib(), Request{Current: "t0"}, rand.New(rand.NewPCG(1, 2)), nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Explain).To(BeNil())
		set, err := PlanSet(lib(), SetRequest{Current: "t0", Count: 2}, rand.New(rand.NewPCG(1, 2)), nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks[0].Explain).To(BeNil())
	})

	It("explains a single pick with factors that add up to its score, its rank and the songs it beat", func() {
		allowed := func(id string) bool { return id != "t2" }
		p, err := Choose(lib(), Request{Current: "t0", Explain: true, Stats: stats, Now: now}, rand.New(rand.NewPCG(1, 2)), allowed)
		Expect(err).ToNot(HaveOccurred())
		e := p.Explain
		Expect(e.How).To(Equal(HowNext))
		Expect(e.Candidates).To(Equal(4)) // t1, t3, t4, t5: t2 isn't visible to this user
		Expect(e.Rank).To(BeNumerically(">=", 1))
		Expect(e.PickedFrom).To(Equal(4))
		Expect(e.RunnersUp).To(HaveLen(3))
		for _, r := range e.RunnersUp {
			Expect(r.SongID).ToNot(Or(Equal(p.SongID), Equal("t2")))
		}
		Expect(e.Total).To(BeNumerically("~", p.Score.Total, 0.001))
		Expect(factorSum(e)).To(BeNumerically("~", p.Score.Total, 0.005))
		Expect(e.Factors).To(ContainElement(HaveField("Name", "sound")))
		Expect(e.Factors).To(ContainElement(HaveField("Label", "Tempo 122 → "+map[string]string{"t1": "124", "t3": "125", "t4": "123", "t5": "121"}[p.SongID]+" BPM")))
	})

	It("explains every song of a planned set: step, rank at that step, and the run it belongs to", func() {
		set, err := PlanSet(lib(), SetRequest{Current: "t0", Count: 3, Explain: true, Stats: stats, Now: now}, rand.New(rand.NewPCG(3, 4)), nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(3))
		for i, p := range set.Tracks {
			e := p.Explain
			Expect(e).ToNot(BeNil())
			Expect(e.How).To(Equal(HowSet))
			Expect(e.Step).To(Equal(i + 1))
			Expect(e.Rank).To(BeNumerically(">=", 1))
			Expect(e.Candidates).To(Equal(5 - i))
			Expect(e.SetRank).To(BeNumerically(">=", 1))
			Expect(e.PickedFrom).To(BeNumerically(">=", e.SetRank))
			Expect(e.TargetEnergy).ToNot(BeNil())
			Expect(e.Factors).To(ContainElement(HaveField("Name", "energy")))
			Expect(e.Factors).ToNot(ContainElement(HaveField("Name", "vocalClash")))
			if p.Score.Total > 0 && p.Score.Total < 1 {
				Expect(factorSum(e)).To(BeNumerically("~", p.Score.Total, 0.005))
			}
		}
	})

	It("names the spacing penalty when the pick shares the playing song's artist", func() {
		ranked, err := Rank(lib(), Request{Current: "t0", Explain: true})
		Expect(err).ToNot(HaveOccurred())
		var found bool
		for _, p := range ranked {
			for _, f := range p.Explain.Factors {
				if f.Name == "spacing" {
					found = true
					Expect(f.Points).To(BeNumerically("<", 0))
				}
			}
		}
		Expect(found).To(BeTrue())
	})

	It("says a queued song was the listener's choice", func() {
		p, err := PlanTo(lib(), Request{Current: "t0", Explain: true}, "t1")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Explain.How).To(Equal(HowQueued))
		Expect(p.Explain.Factors[0].Label).To(HavePrefix("Sound (style and texture) next to the song before: similarity"))
		Expect(math.Abs(factorSum(p.Explain) - p.Score.Total)).To(BeNumerically("<", 0.005))
	})

	It("labels tempo and key with the half/double time match and the transposition the score assumed", func() {
		a, b := &Analysis{BPM: 70, Key: aMinor}, &Analysis{BPM: 140, Key: Key{PitchClass: 4, Minor: true}}
		Expect(tempoLabel(a, b)).To(Equal("Tempo 70 → 140 BPM (double time: matched at half speed)"))
		Expect(tempoLabel(b, a)).To(Equal("Tempo 140 → 70 BPM (half time: matched at double speed)"))
		Expect(keyLabel(a, b, 0, 0, true)).To(Equal("Key 8A → 9A"))
		Expect(keyLabel(a, b, 0, -2, true)).To(Equal("Key 8A → 9A, pitched -2 st to 7A in the mix"))
		Expect(keyLabel(a, b, 0, -2, false)).To(HaveSuffix("but this kind of mix doesn't change pitch)"))
	})
})

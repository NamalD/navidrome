package djmix

import (
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("PairFeaturesFor", func() {
	It("summarises both songs and how they relate", func() {
		lufs := -8.0
		a := &Analysis{BPM: 120, Key: Key{PitchClass: 9, Minor: true, Confidence: "high"}, Duration: 180,
			BarVocalRatio: []float64{0, 0, 1, 1}, LoudnessLUFS: &lufs, Embedding: []float64{1, 0},
			Mood: &Mood{Happy: 0.2}, MoodOverride: &Mood{Happy: 0.9}}
		a.Source.Artist, a.Source.Title = "Artist", "Song A"
		b := &Analysis{BPM: 126, Key: Key{PitchClass: 4, Minor: true}, Embedding: []float64{0, 1}}
		b.Source.Title = "Song B"

		p := PairFeaturesFor(a, b)
		Expect(p.From.Label).To(Equal("Artist - Song A"))
		Expect(p.From.Key).To(Equal("8A"))
		Expect(p.To.Key).To(Equal("9A"))
		Expect(p.To.Label).To(Equal("Song B"))
		Expect(p.From.VocalRatio).To(Equal(0.5))
		Expect(p.From.Mood.Happy).To(Equal(0.9))
		Expect(p.From.MoodOverridden).To(BeTrue())
		Expect(*p.TempoRatio).To(Equal(1.05))
		Expect(*p.SoundSimilarity).To(Equal(0.0))
		Expect(*p.KeyCompatibility).To(BeNumerically(">", 0.5))
		Expect(p.MoodDistance).To(BeNil())
		Expect(p.VocalFlow).To(BeNil())
	})

	It("keeps the analysed side when the other song has no analysis", func() {
		a := &Analysis{BPM: 100}
		p := PairFeaturesFor(a, nil)
		Expect(p.From).ToNot(BeNil())
		Expect(p.To).To(BeNil())
		Expect(p.KeyCompatibility).To(BeNil())
	})
})

package djmix

import (
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

func withHarshness(a *Analysis, h float64) *Analysis {
	a.VocalHarshness = &h
	return a
}

var _ = Describe("Vocal harshness guard", func() {
	It("parses vocal_harshness, clamps out-of-range values, and treats null/absent as nil", func() {
		a, err := ParseAnalysis([]byte(`{"schema":3,"bpm":175,"vocal_harshness":0.978}`))
		Expect(err).ToNot(HaveOccurred())
		Expect(a.hasVocalHarshness()).To(BeTrue())
		Expect(*a.VocalHarshness).To(BeNumerically("~", 0.978, 1e-9))

		clamped, err := ParseAnalysis([]byte(`{"schema":3,"bpm":120,"vocal_harshness":1.4}`))
		Expect(err).ToNot(HaveOccurred())
		Expect(*clamped.VocalHarshness).To(Equal(1.0))

		nullDoc, err := ParseAnalysis([]byte(`{"schema":3,"bpm":120,"vocal_harshness":null}`))
		Expect(err).ToNot(HaveOccurred())
		Expect(nullDoc.hasVocalHarshness()).To(BeFalse())

		omitted, err := ParseAnalysis([]byte(`{"schema":2,"bpm":120}`))
		Expect(err).ToNot(HaveOccurred())
		Expect(omitted.hasVocalHarshness()).To(BeFalse())
	})

	It("penalises large steps in vocal harshness symmetrically and falls back across instrumentals", func() {
		screamed := withHarshness(song("Dark Distance", 175, 64, cMajor, 0), 0.98)
		laidBack := withHarshness(song("Cherub Rock", 86, 64, cMajor, 0), 0.002)
		alsoScreamed := withHarshness(song("Suffocate", 170, 64, cMajor, 0), 0.90)
		mid := withHarshness(song("Mid", 120, 64, cMajor, 0), 0.505) // 0.475 apart from 0.98 -> half ramp
		instrumental := song("Ambient", 120, 64, cMajor, 0)

		lib := map[string]*Analysis{
			"screamed":     screamed,
			"laidBack":     laidBack,
			"alsoScreamed": alsoScreamed,
			"mid":          mid,
			"instrumental": instrumental,
		}

		// Close harshness (0.08 apart) costs nothing.
		Expect(vocalHarshnessJumpPenalty(lib, "screamed", nil, alsoScreamed)).To(BeZero())
		// Mid step ramps linearly between harshnessJumpFree (0.30) and harshnessJumpFull (0.65).
		Expect(vocalHarshnessJumpPenalty(lib, "screamed", nil, mid)).To(BeNumerically("~", harshnessJumpMax*0.5, 1e-6))
		// Big jump pays the full penalty in both directions (screamed -> laid-back and laid-back -> screamed).
		Expect(vocalHarshnessJumpPenalty(lib, "screamed", nil, laidBack)).To(Equal(harshnessJumpMax))
		Expect(vocalHarshnessJumpPenalty(lib, "laidBack", nil, screamed)).To(Equal(harshnessJumpMax))
		// Instrumentals (nil VocalHarshness) pay nothing directly, and fall back to the immediately preceding song.
		Expect(vocalHarshnessJumpPenalty(lib, "screamed", nil, instrumental)).To(BeZero())
		Expect(vocalHarshnessJumpPenalty(lib, "instrumental", nil, laidBack)).To(BeZero())
		Expect(vocalHarshnessJumpPenalty(lib, "instrumental", []string{"screamed"}, laidBack)).To(Equal(harshnessJumpMax))
	})

	It("keeps a laid-back twin below a screamed match in Rank and PlanSet and explains why", func() {
		// Dark Distance (screamed) vs Cherub Rock (same sound & lyrics, laid-back) vs Suffocate (screamed, slightly less close).
		darkDistance := withHarshness(withLyrics(song("Dark Distance", 175, 64, cMajor, 0), 0, -0.85, 0.9), 0.98)
		cherubRock := withHarshness(withLyrics(song("Cherub Rock", 175, 64, cMajor, 0), 0, -0.50, 0.7), 0.002)
		suffocate := withHarshness(withLyrics(song("Suffocate", 170, 64, cMajor, 0), 0, -0.85, 0.95), 0.94)
		lib := map[string]*Analysis{
			"dark":    darkDistance,
			"cherub":  cherubRock,
			"suff":    suffocate,
			"filler1": withHarshness(withLyrics(song("Filler 1", 120, 64, cMajor, 3), 3, 0.2, 0.2), 0.01),
			"filler2": withHarshness(withLyrics(song("Filler 2", 120, 64, cMajor, 4), 4, 0.2, 0.2), 0.02),
			"filler3": withHarshness(withLyrics(song("Filler 3", 120, 64, cMajor, 5), 5, 0.2, 0.2), 0.01),
		}

		ranked, err := Rank(lib, Request{Current: "dark", Explain: true})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(Equal("suff"))

		var cherubPlan Plan
		for _, p := range ranked {
			if p.SongID == "cherub" {
				cherubPlan = p
				break
			}
		}
		Expect(cherubPlan.Score.VocalHarshnessJump).To(Equal(harshnessJumpMax))
		Expect(cherubPlan.Explain).ToNot(BeNil())
		var found *Factor
		for i := range cherubPlan.Explain.Factors {
			if cherubPlan.Explain.Factors[i].Name == "vocalHarshnessJump" {
				found = &cherubPlan.Explain.Factors[i]
				break
			}
		}
		Expect(found).ToNot(BeNil())
		Expect(found.Points).To(Equal(-harshnessJumpMax))
		Expect(found.Label).To(Equal("Vocal delivery jumps sharply: harshness 0.98 (Dark Distance) → 0.00 (Cherub Rock)"))

		set, err := PlanSet(lib, SetRequest{Current: "dark", Count: 1, Explain: true}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(1))
		Expect(set.Tracks[0].SongID).To(Equal("suff"))
	})

	It("records vocalHarshness in SongFeatures when present", func() {
		a := withHarshness(song("Dark Distance", 175, 64, cMajor, 0), 0.978)
		b := song("Ambient", 120, 64, cMajor, 0)
		p := PairFeaturesFor(a, b)
		Expect(p.From.VocalHarshness).ToNot(BeNil())
		Expect(*p.From.VocalHarshness).To(Equal(0.978))
		Expect(p.To.VocalHarshness).To(BeNil())
	})
})

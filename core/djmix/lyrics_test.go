package djmix

import (
	"fmt"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

// withLyrics gives a song a lyric mood: its description embedding points along `axis` (songs on the same axis
// have close lyric moods), with the given valence and arousal.
func withLyrics(a *Analysis, axis int, valence, arousal float64) *Analysis {
	emb := make([]float64, 8)
	emb[axis%8] = 1
	emb[(axis+1)%8] = 0.1
	normalize(emb)
	a.LyricsMood = &LyricsMood{Valence: valence, Arousal: arousal, Embedding: emb}
	return a
}

var _ = Describe("Lyric mood in the planner", func() {
	// lyricLib: the current song is melancholy (lyric axis 0, valence -0.7) and sounds like sound 0.
	// "lyricTwin" has the same lyric mood but another sound; "soundTwin" sounds the same but its lyrics are joyful;
	// "instrumental" sounds the same and has no lyrics. fillers are songs with lyrics far from both.
	lyricLib := func(fillers int) map[string]*Analysis {
		lib := map[string]*Analysis{
			"cur":          withLyrics(song("Current", 120, 64, cMajor, 0), 0, -0.7, -0.3),
			"lyricTwin":    withLyrics(song("Lyric twin", 120, 64, cMajor, 4), 0, -0.6, -0.2),
			"soundTwin":    withLyrics(song("Sound twin", 120, 64, cMajor, 0), 3, 0.8, 0.6),
			"instrumental": song("Instrumental", 120, 64, cMajor, 0),
		}
		for i := range fillers {
			id := fmt.Sprintf("filler-%02d", i)
			lib[id] = withLyrics(song(id, 120, 64, cMajor, 2+i%5), 5+i%3, 0.3, 0.2)
		}
		return lib
	}
	score := func(ranked []Plan, id string) Score {
		for _, p := range ranked {
			if p.SongID == id {
				return p.Score
			}
		}
		Fail("no plan for " + id)
		return Score{}
	}

	It("prefers, of two songs that sound alike, the one whose lyric mood is closer", func() {
		lib := lyricLib(10)
		lib["sameMood"] = withLyrics(song("Same mood", 120, 64, cMajor, 0), 0, -0.6, -0.3)
		lib["otherMood"] = withLyrics(song("Other mood", 120, 64, cMajor, 0), 6, -0.6, -0.3) // same valence: no guard
		ranked, err := Rank(lib, Request{Current: "cur"})
		Expect(err).ToNot(HaveOccurred())
		same, other := score(ranked, "sameMood"), score(ranked, "otherMood")
		Expect(same.Similarity).To(Equal(other.Similarity))
		Expect(same.Lyric).To(BeNumerically(">", other.Lyric))
		Expect(same.Total).To(BeNumerically(">", other.Total))

		set, err := PlanSet(lib, SetRequest{Current: "cur", Count: 1}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks[0].SongID).ToNot(Equal("otherMood"))
	})

	It("still weighs the sound above the lyric mood", func() {
		lib := lyricLib(10)
		lib["soundAlike"] = withLyrics(song("Sound alike", 120, 64, cMajor, 0), 6, -0.6, -0.3)
		ranked, err := Rank(lib, Request{Current: "cur"})
		Expect(err).ToNot(HaveOccurred())
		// lyricTwin matches the lyric mood but not the sound; soundAlike the sound but not the lyric mood.
		Expect(score(ranked, "soundAlike").Total).To(BeNumerically(">", score(ranked, "lyricTwin").Total))
	})

	It("compares a song without lyrics on sound alone", func() {
		lib := lyricLib(10)
		ranked, err := Rank(lib, Request{Current: "cur"})
		Expect(err).ToNot(HaveOccurred())
		inst := score(ranked, "instrumental")
		Expect(inst.Lyric).To(BeZero())
		Expect(inst.Similarity).To(BeNumerically(">", 0.9))
		Expect(ranked[0].SongID).To(Equal("instrumental")) // soundTwin sounds the same but loses to the valence guard
	})

	It("reads styles as [name, probability] and skips a malformed one without losing the song", func() {
		a, err := ParseAnalysis([]byte(`{"schema":2,"bpm":120,"styles":[["Rock---Grunge",0.22],["bad"],["Rock---Nu Metal",0.25]]}`))
		Expect(err).ToNot(HaveOccurred())
		Expect(a.Styles).To(HaveLen(3))
		Expect(a.Styles[0]).To(Equal(Style{"Rock---Grunge", 0.22}))
		Expect(a.Styles[1].Name).To(BeEmpty())
		Expect(styleList(a.Styles)).To(Equal("Grunge 22%, Nu Metal 25%"))
	})

	It("explains the sound and the lyrics as separate parts of the score, and the valence guard", func() {
		lib := lyricLib(10)
		lib["cur"].Styles = []Style{{"Electronic---IDM", 0.4}, {"Electronic---Glitch", 0.2}}
		lib["cur"].Mood = &Mood{Danceable: 0.6}
		lib["cur"].LyricsMood.Description = "Numb dread."
		lib["soundTwin"].Styles = []Style{{"Electronic---Techno", 0.3}, {"Electronic---IDM", 0.2}}
		lib["soundTwin"].Mood = &Mood{Danceable: 0.9}
		lib["soundTwin"].LyricsMood.Description = "Giddy joy."
		factors := func(e *Explanation) map[string]Factor {
			m := map[string]Factor{}
			for _, f := range e.Factors {
				m[f.Name] = f
			}
			return m
		}
		ranked, err := Rank(lib, Request{Current: "cur", Explain: true})
		Expect(err).ToNot(HaveOccurred())
		for _, p := range ranked {
			f := factors(p.Explain)
			switch p.SongID {
			case "instrumental":
				Expect(f["sound"].Weight).To(Equal(0.45))
				Expect(f["lyrics"].Label).To(Equal("Lyrics not compared: Instrumental has no lyric mood (no lyrics in Navidrome, marked instrumental, or not described yet)"))
				Expect(f["lyrics"].Points).To(BeZero())
				Expect(f["sound"].Details).To(ContainElement("Styles: not analysed yet for one or both songs"))
			case "soundTwin":
				Expect(f["sound"].Weight + f["lyrics"].Weight).To(BeNumerically("~", 0.45, 1e-9))
				Expect(f["sound"].Details).To(ContainElements(
					"Styles of Current: IDM 40%, Glitch 20%",
					"Styles of Sound twin: Techno 30%, IDM 20%",
					"Styles in both: IDM",
					HavePrefix("Audio mood, Current → Sound twin: danceable 0.60 → 0.90,"),
				))
				Expect(f["lyrics"].Details).To(Equal([]string{
					"Current (valence -0.70, sad −1 to happy +1): Numb dread.",
					"Sound twin (valence +0.80, sad −1 to happy +1): Giddy joy.",
				}))
				Expect(f["valenceJump"].Points).To(Equal(-valenceJumpMax))
				Expect(f["valenceJump"].Label).To(Equal("Lyrics swing far between sad and happy: valence -0.70 (Current) → +0.80 (Sound twin)"))
			}
		}
		set, err := PlanSet(lib, SetRequest{Current: "cur", Count: 2, Explain: true}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		for _, p := range set.Tracks {
			f := factors(p.Explain)
			if lib[p.SongID].hasLyricsMood() {
				Expect(f["sound"].Weight + f["lyrics"].Weight).To(BeNumerically("~", 0.38, 1e-9))
			}
		}
	})

	It("uses the latest song with lyrics when the current one has none", func() {
		lib := lyricLib(10)
		lib["sameMood"] = withLyrics(song("Same mood", 120, 64, cMajor, 0), 0, -0.6, -0.3)
		lib["otherMood"] = withLyrics(song("Other mood", 120, 64, cMajor, 0), 6, -0.6, -0.3)
		ranked, err := Rank(lib, Request{Current: "instrumental", History: []string{"cur"}, Exclude: []string{"cur"}})
		Expect(err).ToNot(HaveOccurred())
		Expect(score(ranked, "sameMood").Lyric).To(BeNumerically(">", score(ranked, "otherMood").Lyric))
	})

	It("guards against big jumps in lyric valence, from the previous song when the current one has none", func() {
		lib := lyricLib(0)
		// lib["cur"] has valence -0.7.
		at := func(v float64) *Analysis { return withLyrics(song("x", 120, 64, cMajor, 1), 0, v, 0) }
		Expect(valenceJumpPenalty(lib, "cur", nil, at(-0.4))).To(BeZero())                        // 0.3 apart
		Expect(valenceJumpPenalty(lib, "cur", nil, at(-0.1))).To(BeNumerically("~", 0.125, 1e-9)) // 0.6
		Expect(valenceJumpPenalty(lib, "cur", nil, at(0.5))).To(Equal(valenceJumpMax))            // 1.2
		Expect(valenceJumpPenalty(lib, "cur", nil, lib["instrumental"])).To(BeZero())
		Expect(valenceJumpPenalty(lib, "instrumental", nil, at(0.5))).To(BeZero())
		Expect(valenceJumpPenalty(lib, "instrumental", []string{"cur"}, at(0.5))).To(Equal(valenceJumpMax))
	})

	It("records lyric mood in the features a rating is stored with", func() {
		lib := lyricLib(0)
		p := PairFeaturesFor(lib["cur"], lib["lyricTwin"])
		Expect(*p.LyricSimilarity).To(BeNumerically("~", 1, 1e-3))
		Expect(*p.From.LyricValence).To(Equal(-0.7))
		Expect(*p.To.LyricArousal).To(Equal(-0.2))
		p = PairFeaturesFor(lib["cur"], lib["instrumental"])
		Expect(p.LyricSimilarity).To(BeNil())
		Expect(p.To.LyricValence).To(BeNil())
	})

	It("reads the lyric mood from an analysis document, at unit length", func() {
		a, err := ParseAnalysis([]byte(`{"schema":3,"embedding":[3,4],"lyrics_mood":{"sha256":"x","valence":-0.5,"arousal":0.1,"embedding":[0,2]}}`))
		Expect(err).ToNot(HaveOccurred())
		Expect(a.hasLyricsMood()).To(BeTrue())
		Expect(a.LyricsMood.Embedding).To(Equal([]float64{0, 1}))
		Expect(a.LyricsMood.Valence).To(Equal(-0.5))
	})
})

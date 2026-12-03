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

var _ = Describe("Lyrical mode", func() {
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

	It("ranks by sound without the mode", func() {
		lib := lyricLib(minLyricalPool)
		ranked, err := Rank(lib, Request{Current: "cur"})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(BeElementOf("soundTwin", "instrumental"))
		Expect(ranked[0].Mode).To(BeEmpty())
	})

	It("ranks by lyric mood in lyrical mode, leaving out songs without lyrics", func() {
		lib := lyricLib(minLyricalPool)
		ranked, err := Rank(lib, Request{Current: "cur", Mode: ModeLyrical})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(Equal("lyricTwin"))
		Expect(ranked[0].Mode).To(Equal(ModeLyrical))
		Expect(ranked[0].Score.Lyric).To(BeNumerically(">", 0.9))
		Expect(ranked[0].Score.Similarity).To(BeZero())
		ids := make([]string, len(ranked))
		for i, p := range ranked {
			ids[i] = p.SongID
		}
		Expect(ids).ToNot(ContainElement("instrumental"))
		Expect(ids).To(ContainElement("soundTwin"))
		Expect(ids[len(ids)-1]).To(Equal("soundTwin")) // joyful lyrics after melancholy ones come last
	})

	It("starts from the latest song with lyrics when the current one has none", func() {
		lib := lyricLib(minLyricalPool)
		ranked, err := Rank(lib, Request{Current: "instrumental", History: []string{"cur"}, Exclude: []string{"cur"}, Mode: ModeLyrical})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(Equal("lyricTwin"))
		Expect(ranked[0].Mode).To(Equal(ModeLyrical))
	})

	It("falls back to sound when no song so far has lyrics", func() {
		lib := lyricLib(minLyricalPool)
		ranked, err := Rank(lib, Request{Current: "instrumental", Mode: ModeLyrical})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].Mode).To(BeEmpty())
	})

	It("falls back to sound when fewer than minLyricalPool candidates have lyrics", func() {
		lib := lyricLib(minLyricalPool - 3) // lyricTwin + soundTwin + fillers = minLyricalPool-1
		ranked, err := Rank(lib, Request{Current: "cur", Mode: ModeLyrical})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].Mode).To(BeEmpty())
		Expect(ranked[0].SongID).To(BeElementOf("soundTwin", "instrumental"))
	})

	It("plans a set by lyric mood with only songs that have lyrics, ignoring a walk", func() {
		lib := lyricLib(minLyricalPool + 4)
		traj, err := NewTrajectory(WalkUpbeat, lib["cur"], 0, 4)
		Expect(err).ToNot(HaveOccurred())
		set, err := PlanSet(lib, SetRequest{Current: "cur", Count: 4, Mode: ModeLyrical, Trajectory: traj}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Mode).To(Equal(ModeLyrical))
		Expect(set.Tracks).To(HaveLen(4))
		Expect(set.Tracks[0].SongID).To(Equal("lyricTwin"))
		for _, p := range set.Tracks {
			Expect(lib[p.SongID].hasLyricsMood()).To(BeTrue(), p.SongID)
			Expect(p.Mode).To(Equal(ModeLyrical))
		}
	})

	It("plans a set by sound when too few songs have lyrics", func() {
		lib := lyricLib(2)
		set, err := PlanSet(lib, SetRequest{Current: "cur", Count: 2, Mode: ModeLyrical}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Mode).To(BeEmpty())
	})

	It("reads the lyric mood from an analysis document, at unit length", func() {
		a, err := ParseAnalysis([]byte(`{"schema":3,"embedding":[3,4],"lyrics_mood":{"sha256":"x","valence":-0.5,"arousal":0.1,"embedding":[0,2]}}`))
		Expect(err).ToNot(HaveOccurred())
		Expect(a.hasLyricsMood()).To(BeTrue())
		Expect(a.LyricsMood.Embedding).To(Equal([]float64{0, 1}))
		Expect(a.LyricsMood.Valence).To(Equal(-0.5))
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
})

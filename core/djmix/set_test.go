package djmix

import (
	"encoding/json"
	"math/rand/v2"
	"time"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

func songWithEnergy(title string, bpm float64, bars int, key Key, sound int, lowDB, fullDB float64) *Analysis {
	a := song(title, bpm, bars, key, sound)
	a.BarEnergy = make([][4]float64, bars)
	for i := range bars {
		a.BarEnergy[i] = [4]float64{lowDB, fullDB - 2, fullDB - 4, fullDB}
	}
	return a
}

var _ = Describe("Complex transitions & analysis schema v1-v3", func() {
	It("parses schema 1, 2 and 3 documents with bar_energy_db, vocals, sections and stems", func() {
		doc := map[string]any{
			"schema":          3,
			"duration":        200.0,
			"bpm":             124.0,
			"beats_per_bar":   3,
			"beats":           []float64{0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0, 3.5},
			"downbeats":       []float64{0, 1.5, 3.0, 4.5, 6.0, 7.5, 9.0, 10.5},
			"key":             map[string]any{"pitch_class": 0, "minor": false, "confidence": "high"},
			"bar_energy_db":   [][]float64{{-18, -14, -16, -12}, {-16, -13, -15, -11}},
			"bar_vocal_ratio": []float64{0.1, 0.8},
			"sections":        []map[string]any{{"start_bar": 0, "end_bar": 1, "label": "intro"}},
			"stems":           map[string]any{"intro_end": 45.0, "outro_start": 155.0, "parts": []string{"intro_vocals", "intro_inst", "outro_vocals", "outro_inst"}},
			"embedding":       []float64{3, 4},
		}
		raw, err := json.Marshal(doc)
		Expect(err).ToNot(HaveOccurred())
		a, err := ParseAnalysis(raw)
		Expect(err).ToNot(HaveOccurred())
		Expect(a.beatsPerBar()).To(Equal(3))
		Expect(a.BarEnergy).To(HaveLen(2))
		Expect(a.barVocal(1)).To(BeNumerically("~", 0.8, 1e-6))
		Expect(a.sectionAt(0)).To(Equal("intro"))
		Expect(a.hasIntroStems()).To(BeTrue())
		Expect(a.hasOutroStems()).To(BeTrue())
		Expect(a.trackEnergy()).To(BeNumerically(">", 0.5))
	})

	It("skips a long quiet intro on B when bar_energy_db shows the groove starting later", func() {
		a := songWithEnergy("A", 124, 80, cMajor, 0, -16, -12)
		b := songWithEnergy("B", 124, 80, cMajor, 0, -16, -12)
		// First 16 bars of B are a near-silent ambient intro (-28 dB vs -12 dB median).
		for i := range 16 {
			b.BarEnergy[i] = [4]float64{-32, -28, -28, -28}
		}
		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Blend))
		Expect(p.Transition.InStart).To(Equal(b.Downbeats[16]))
	})

	It("preserves musical sparse intros (Night Sky -> lyssof benchmark: 120 BPM, 1B -> 8A shifted -1 st to 1A)", func() {
		nightSky := songWithEnergy("Night Sky", 119.99, 80, Key{PitchClass: 11, Minor: false, Confidence: "medium"}, 0, 28, -13)
		lyssof := songWithEnergy("lyssof", 119.993, 160, Key{PitchClass: 9, Minor: true, Confidence: "high"}, 0, 22, -14)
		lyssof.Phrases = []int{0, 28, 40, 48, 96, 112, 144, 156}
		// Sparse airy intro (~6 dB below median, NOT dead silence) should be kept at bar 0 to layer over A.
		for i := range 28 {
			lyssof.BarEnergy[i] = [4]float64{10, 5, 0, -20}
		}
		lyssof.Sections = []Section{{StartBar: 0, EndBar: 28, Label: "intro"}}

		p, err := PlanTo(map[string]*Analysis{"ns": nightSky, "ly": lyssof}, Request{Current: "ns", Rate: 1}, "ly")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Blend))
		Expect(p.Transition.Semitones).To(Equal(-1))
		Expect(p.Transition.InStart).To(Equal(lyssof.Downbeats[0]))
	})

	It("chooses filter sweep for marginal key compatibility, reverb wash for low-energy BPM jumps, and cut for breakdown->drop", func() {
		// Marginal key (C major -> D major: +2 steps, score 0.5) triggers filter sweep.
		a := songWithEnergy("A", 124, 64, cMajor, 0, -16, -12)
		bFilter := songWithEnergy("BFilter", 124, 64, Key{PitchClass: 2, Confidence: "high"}, 0, -16, -12)
		p, err := PlanTo(map[string]*Analysis{"a": a, "b": bFilter}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Filter))
		Expect(p.Transition.FilterDir).To(Equal("hpf_out"))

		// Low-energy track with big BPM jump -> reverb wash, no pitch shift leaked.
		aChill := songWithEnergy("AChill", 90, 64, cMajor, 0, -30, -25)
		bFast := songWithEnergy("BFast", 128, 64, Key{PitchClass: 1, Confidence: "high"}, 0, -14, -10)
		p, err = PlanTo(map[string]*Analysis{"a": aChill, "b": bFast}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Reverb))
		Expect(p.Transition.Semitones).To(Equal(0))
		Expect(p.Transition.ReverbSeconds).To(BeNumerically(">", 0))

		// Breakdown on A into strong entry on B across large BPM jump -> phrase-aligned hard cut.
		aBreak := songWithEnergy("ABreak", 96, 64, cMajor, 0, -14, -11)
		aBreak.Sections = []Section{{StartBar: 48, EndBar: 64, Label: "breakdown"}}
		p, err = PlanTo(map[string]*Analysis{"a": aBreak, "b": bFast}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Cut))
		Expect(p.Transition.OutEnd).To(Equal(p.Transition.OutStart))
	})

	It("avoids overlapping vocals by picking an instrumental exit phrase or shortening the blend", func() {
		a := songWithEnergy("A", 124, 80, cMajor, 0, -16, -12)
		b := songWithEnergy("B", 124, 80, cMajor, 0, -16, -12)
		a.BarVocalRatio = make([]float64, 80)
		b.BarVocalRatio = make([]float64, 80)
		// A has heavy vocals on its last phrase (64..79), but is instrumental on phrase 48..63.
		for i := 64; i < 80; i++ {
			a.BarVocalRatio[i] = 0.85
		}
		// B has vocals from bar 0..15.
		for i := 0; i < 16; i++ {
			b.BarVocalRatio[i] = 0.85
		}
		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.OutStart).To(Equal(a.Downbeats[48]))
	})

	It("plans stem_blend with vocal_mute when both tracks have intro/outro stems and vocals clash", func() {
		a := songWithEnergy("A", 124, 80, cMajor, 0, -16, -12)
		b := songWithEnergy("B", 124, 80, cMajor, 0, -16, -12)
		a.BarVocalRatio = make([]float64, 80)
		b.BarVocalRatio = make([]float64, 80)
		for i := range 80 {
			a.BarVocalRatio[i] = 0.8
			b.BarVocalRatio[i] = 0.8
		}
		a.Stems = &StemInfo{IntroEnd: 45, OutroStart: a.Duration - 60, Parts: []string{"outro_vocals", "outro_inst"}}
		b.Stems = &StemInfo{IntroEnd: 45, OutroStart: b.Duration - 60, Parts: []string{"intro_vocals", "intro_inst"}}

		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(StemBlend))
		Expect(p.Transition.StemMode).To(Equal("vocal_mute"))
	})

	It("sets ReturnBars on stretched blends and rewards +2 Camelot lift on upward energy", func() {
		a := songWithEnergy("A", 120, 64, cMajor, 0, -18, -14)
		b := songWithEnergy("B", 125, 64, cMajor, 0, -18, -14)
		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.ReturnBars).To(Equal(defaultReturn))

		// +2 Camelot move (C major 8B -> D major 10B) scores higher when energyDelta > +0.06.
		flat := DirectionalKeyScore(cMajor, Key{PitchClass: 2}, 0)
		lift := DirectionalKeyScore(cMajor, Key{PitchClass: 2}, 0.15)
		Expect(lift).To(BeNumerically(">", flat))
	})
})

var _ = Describe("Multi-track set composition (PlanSet & Sequence)", func() {
	It("plans a multi-track rolling set without repeating tracks or stalling", func() {
		lib := map[string]*Analysis{
			"t0": songWithEnergy("T0", 122, 64, cMajor, 0, -22, -18),
			"t1": songWithEnergy("T1", 124, 64, gMajor, 0, -18, -14),
			"t2": songWithEnergy("T2", 126, 64, Key{PitchClass: 2, Confidence: "high"}, 0, -14, -10),
			"t3": songWithEnergy("T3", 125, 64, gMajor, 0, -16, -12),
			"t4": songWithEnergy("T4", 123, 64, cMajor, 0, -20, -16),
			"t5": songWithEnergy("T5", 121, 64, aMinor, 0, -24, -20),
		}
		set, err := PlanSet(lib, SetRequest{Current: "t0", Count: 4}, rand.New(rand.NewPCG(42, 7)), nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(4))
		seen := map[string]bool{"t0": true}
		for _, p := range set.Tracks {
			Expect(seen).ToNot(HaveKey(p.SongID))
			seen[p.SongID] = true
		}
	})

	It("sequences a scrambled playlist into smooth tempo/key flow and preserves unanalysed tracks", func() {
		lib := map[string]*Analysis{
			"slow1": songWithEnergy("Slow1", 92, 64, cMajor, 0, -24, -20),
			"slow2": songWithEnergy("Slow2", 94, 64, gMajor, 0, -22, -18),
			"fast1": songWithEnergy("Fast1", 126, 64, aMinor, 2, -14, -10),
			"fast2": songWithEnergy("Fast2", 128, 64, aMinor, 2, -12, -9),
		}
		// Scrambled order forces 3 tempo jumps; Smart DJ Order should group slow with slow and fast with fast.
		res, err := Sequence(lib, SequenceRequest{
			TrackIDs:  []string{"slow1", "fast1", "slow2", "unanalysed", "fast2"},
			CurrentID: "slow1",
		})
		Expect(err).ToNot(HaveOccurred())
		Expect(res.TrackIDs).To(HaveLen(5))
		Expect(res.TrackIDs[0]).To(Equal("slow1"))
		Expect(res.TrackIDs[1]).To(Equal("slow2"))
		Expect(res.TrackIDs[4]).To(Equal("unanalysed"))
		Expect(res.Plans).To(HaveLen(3))
		Expect(res.Plans[0].Transition.Type).To(Equal(Blend))
		Expect(res.Plans[2].Transition.Type).To(Equal(Blend))
	})

	It("regression (Flume -> Trentemøller): never clusters 3 tracks from the same listened album and weaves unheard discoveries with familiar tracks", func() {
		now := time.Date(2026, 11, 30, 22, 0, 0, 0, time.UTC)
		makeTrack := func(id, artist, album, title string, bpm float64, emb []float64) *Analysis {
			a := songWithEnergy(title, bpm, 64, cMajor, 0, -16, -12)
			a.Source.Artist = artist
			a.Source.Album = album
			a.Source.Title = title
			a.Embedding = emb
			return a
		}

		// Seed song: Flume - Never Be Like You (familiar, 122 BPM).
		lib := map[string]*Analysis{
			"flume": makeTrack("flume", "Flume", "Skin", "Never Be Like You", 122, []float64{1.0, 0.0, 0.0, 0.0}),
			// 4 tracks from the exact same Trentemøller album with near-identical sound/tempo/key, already listened to recently.
			"trent1": makeTrack("trent1", "Trentemøller", "The Last Resort", "Chameleon", 122, []float64{0.99, 0.14, 0.0, 0.0}),
			"trent2": makeTrack("trent2", "Trentemøller", "The Last Resort", "Vamp", 122, []float64{0.99, 0.13, 0.0, 0.0}),
			"trent3": makeTrack("trent3", "Trentemøller", "The Last Resort", "Moan", 122, []float64{0.99, 0.12, 0.0, 0.0}),
			"trent4": makeTrack("trent4", "Trentemøller", "The Last Resort", "Miss You", 122, []float64{0.99, 0.11, 0.0, 0.0}),
			// Diverse artists/albums: mix of unheard discoveries (PlayCount = 0) and familiar tracks (not played recently).
			"unheard1":  makeTrack("unheard1", "Moderat", "II", "Bad Kingdom", 123, []float64{0.92, 0.38, 0.0, 0.0}),
			"unheard2":  makeTrack("unheard2", "Four Tet", "There Is Love In You", "Love Cry", 124, []float64{0.91, 0.40, 0.0, 0.0}),
			"unheard3":  makeTrack("unheard3", "Jon Hopkins", "Immunity", "Open Eye Signal", 123, []float64{0.90, 0.42, 0.0, 0.0}),
			"familiar1": makeTrack("familiar1", "Bonobo", "Black Sands", "Kiara", 122, []float64{0.93, 0.35, 0.0, 0.0}),
			"familiar2": makeTrack("familiar2", "Bicep", "Isles", "Apricots", 124, []float64{0.92, 0.37, 0.0, 0.0}),
		}

		yesterday := now.Add(-18 * time.Hour)
		monthAgo := now.Add(-30 * 24 * time.Hour)
		stats := map[string]TrackStats{
			"flume":     {PlayCount: 12, LastPlayed: monthAgo},
			"trent1":    {PlayCount: 5, LastPlayed: yesterday},
			"trent2":    {PlayCount: 4, LastPlayed: yesterday},
			"trent3":    {PlayCount: 6, LastPlayed: yesterday},
			"trent4":    {PlayCount: 3, LastPlayed: yesterday},
			"unheard1":  {PlayCount: 0},
			"unheard2":  {PlayCount: 0},
			"unheard3":  {PlayCount: 0},
			"familiar1": {PlayCount: 8, LastPlayed: monthAgo},
			"familiar2": {PlayCount: 5, LastPlayed: monthAgo},
		}

		// 1. Multi-track rolling set (PlanSet, 5 tracks ahead):
		set, err := PlanSet(lib, SetRequest{
			Current: "flume",
			Count:   5,
			Stats:   stats,
			Now:     now,
		}, rand.New(rand.NewPCG(7, 13)), nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(5))

		trentCount := 0
		unheardCount := 0
		familiarCount := 0
		for _, p := range set.Tracks {
			if lib[p.SongID].Source.Album == "The Last Resort" {
				trentCount++
			}
			if stats[p.SongID].PlayCount == 0 {
				unheardCount++
			} else {
				familiarCount++
			}
		}
		Expect(trentCount).To(BeNumerically("<=", 1), "must not cluster tracks from the same listened album")
		Expect(unheardCount).To(BeNumerically(">=", 1), "must weave in unheard discoveries")
		Expect(familiarCount).To(BeNumerically(">=", 1), "must keep familiar tracks alongside discoveries")

		// 2. Single-step Rank (/api/dj/next) after playing one Trentemøller track:
		//    the next top pick must NOT be another track from The Last Resort, and unheard tracks should rank near the top.
		ranked, err := Rank(lib, Request{
			Current: "trent1",
			History: []string{"flume"},
			Exclude: []string{"flume", "trent1"},
			Stats:   stats,
			Now:     now,
		})
		Expect(err).ToNot(HaveOccurred())
		Expect(lib[ranked[0].SongID].Source.Album).ToNot(Equal("The Last Resort"))
		Expect(stats[ranked[0].SongID].PlayCount).To(Equal(int64(0)))
	})

	It("regression (Put That Away -> MOTOMAMI -> So I): avoids emotional whiplash jumps and short high-intensity interludes", func() {
		lufs := func(v float64) *float64 { return &v }
		makeMoodTrack := func(artist, title string, bpm, dur, lufsVal, lowDB, highDB, fullDB float64, key Key, emb []float64) *Analysis {
			bars := max(24, int(dur/2.0))
			a := song(title, bpm, bars, key, 0)
			a.Duration = dur
			a.Source.Artist = artist
			a.Source.Album = title + " Album"
			a.LoudnessLUFS = lufs(lufsVal)
			a.BarEnergy = make([][4]float64, bars)
			for i := range bars {
				a.BarEnergy[i] = [4]float64{lowDB, fullDB, highDB, fullDB}
			}
			a.Embedding = emb
			return a
		}

		// Melancholy James Blake ballad (-14.9 LUFS, airy low-high tilt 16.7 dB, 237 s).
		putAway := makeMoodTrack("James Blake", "Put That Away and Talk to Me", 117, 237, -14.9, 17, 0, -14.9, Key{PitchClass: 1, Minor: true, Confidence: "high"}, []float64{1, 0, 0})
		// Aggressive 61 s ROSALÍA interlude (-7.7 LUFS, heavy bass tilt 36.4 dB, Dm -> -1 st matches C#m!).
		motomami := makeMoodTrack("ROSALÍA", "MOTOMAMI", 120, 61, -7.7, 36, 0, -6.1, Key{PitchClass: 2, Minor: true, Confidence: "high"}, []float64{0.96, 0.28, 0})
		// Mood-consistent atmospheric track (similarly restrained intensity, full length).
		moodMatch := makeMoodTrack("Sampha", "No One Knows Me", 118, 220, -14.2, 18, 1, -14.0, Key{PitchClass: 1, Minor: true, Confidence: "high"}, []float64{0.93, 0.36, 0})
		// Another melancholy track for yo-yo check.
		soI := makeMoodTrack("Charli xcx", "So I", 116, 211, -13.5, 19, 2, -13.2, Key{PitchClass: 2, Minor: false, Confidence: "low"}, []float64{0.92, 0.39, 0})
		// Higher-energy track that continues MOTOMAMI smoothly instead of snapping straight back to melancholy.
		upbeatFollow := makeMoodTrack("Arca", "Prada", 121, 195, -7.9, 34, 0, -7.0, Key{PitchClass: 2, Minor: true, Confidence: "high"}, []float64{0.90, 0.43, 0})

		lib := map[string]*Analysis{
			"putaway":  putAway,
			"motomami": motomami,
			"match":    moodMatch,
			"soi":      soI,
			"upbeat":   upbeatFollow,
		}

		// 1. Leaving Put That Away must pick mood-consistent tracks ahead of both aggressive tracks,
		//    even though MOTOMAMI has the highest raw embedding similarity.
		ranked, err := Rank(lib, Request{Current: "putaway", Rate: 1})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(Equal("match"))
		Expect(ranked[1].SongID).To(Equal("soi"))

		// 2. If a set did step up from melancholy -> upbeat, it penalizes immediately snapping back to melancholy.
		yoyoPen := moodWhiplashPenalty(lib, "motomami", []string{"putaway"}, soI)
		smoothPen := moodWhiplashPenalty(lib, "motomami", []string{"putaway"}, upbeatFollow)
		Expect(yoyoPen).To(BeNumerically(">", smoothPen+0.3))
	})

	It("uses Essentia mood scores and user mood_override to prevent valence clashes at identical loudness", func() {
		// Two tracks with IDENTICAL loudness, BPM, key, and energy — differing only in mood tags.
		a := songWithEnergy("Sad Ballad", 120, 64, cMajor, 0, -16, -12)
		a.Mood = &Mood{Sad: 0.85, Relaxed: 0.70, Happy: 0.10, Party: 0.05, Aggressive: 0.05, Danceable: 0.25}

		happyPop := songWithEnergy("Happy Anthem", 120, 64, cMajor, 0, -16, -12)
		happyPop.Mood = &Mood{Sad: 0.05, Relaxed: 0.10, Happy: 0.90, Party: 0.85, Aggressive: 0.20, Danceable: 0.90}

		sadFollow := songWithEnergy("Melancholy Follow", 120, 64, cMajor, 0, -16, -12)
		sadFollow.Mood = &Mood{Sad: 0.80, Relaxed: 0.65, Happy: 0.12, Party: 0.08, Aggressive: 0.05, Danceable: 0.30}

		lib := map[string]*Analysis{"a": a, "happy": happyPop, "sad": sadFollow}
		ranked, err := Rank(lib, Request{Current: "a", Rate: 1})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(Equal("sad"))

		// User override takes precedence over automatic mood tags.
		a.MoodOverride = &Mood{Sad: 0.0, Relaxed: 0.1, Happy: 0.9, Party: 0.9, Aggressive: 0.2, Danceable: 0.9}
		ranked, err = Rank(lib, Request{Current: "a", Rate: 1})
		Expect(err).ToNot(HaveOccurred())
		Expect(ranked[0].SongID).To(Equal("happy"))
	})
})

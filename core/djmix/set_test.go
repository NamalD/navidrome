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

	It("never beatmatches mismatched meters, rejects hallucinated rapid-pulse grids, and skips 3:2 outro stretches", func() {
		// 1. 4/4 into 3/4 must NOT beatmatch-blend.
		a4 := songWithEnergy("FourFour", 120, 64, cMajor, 0, -16, -12)
		b3 := songWithEnergy("Waltz", 120, 64, cMajor, 0, -16, -12)
		b3.BeatsPerBar = 3
		// Rebuild b3 downbeats every 3 beats so it is genuinely 3/4.
		b3.Downbeats = nil
		for i := 0; i < len(b3.Beats); i += 3 {
			b3.Downbeats = append(b3.Downbeats, b3.Beats[i])
		}
		p, err := PlanTo(map[string]*Analysis{"a": a4, "b": b3}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).ToNot(BeElementOf(Blend, Filter, Duck, StemBlend))

		// 2. Hallucinated >210 BPM rapid-pulse ambient track (Virginal I-like) -> Fade, not beatmatched.
		amb := songWithEnergy("AmbientGlitch", 238.9, 64, cMajor, 0, -24, -18)
		amb.Grid = &Grid{BPM: 238.9, LocalJitter: 0.011, OnGrid: 0.83, OctaveSwitchShare: 0.36}
		p, err = PlanTo(map[string]*Analysis{"a": a4, "b": amb}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Fade))

		// 3. Backlog #16: 3:2 beat-tracker stretch on the last phrase -> pick earlier steady phrase.
		w := songWithEnergy("Winny", 140, 80, cMajor, 0, -16, -12)
		beat140 := 60.0 / 140.0
		// Corrupt beats from bar 64 onward to 1.5x period (3:2 stretch).
		cutTime := w.Downbeats[64]
		var steadyBeats []float64
		for _, bt := range w.Beats {
			if bt < cutTime {
				steadyBeats = append(steadyBeats, bt)
			}
		}
		for t := cutTime; t < w.Duration; t += beat140 * 1.5 {
			steadyBeats = append(steadyBeats, t)
		}
		w.Beats = steadyBeats
		b140 := songWithEnergy("Follow140", 140, 80, cMajor, 0, -16, -12)
		p, err = PlanTo(map[string]*Analysis{"w": w, "b": b140}, Request{Current: "w", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Blend))
		Expect(p.Transition.OutStart).To(BeNumerically("<", cutTime))
	})

	It("preserves late outros instead of cutting back to an earlier drop and guards canonical outEnd against splintered downbeats", func() {
		// KKBB-like track: 220 bars, drop at bar 144 (65%), outro at bar 208 (12 bars left).
		// Must shrink blend to 8 bars and exit in the outro, not jump back to bar 144.
		kkbb := songWithEnergy("KKBB", 173, 220, cMajor, 0, -10, -6)
		kkbb.Phrases = []int{0, 32, 144, 208}
		kkbb.Sections = []Section{
			{StartBar: 0, EndBar: 32, Label: "intro"},
			{StartBar: 32, EndBar: 144, Label: "verse"},
			{StartBar: 144, EndBar: 208, Label: "drop"},
			{StartBar: 208, EndBar: 220, Label: "outro"},
		}
		for i := 208; i < 220; i++ {
			kkbb.BarEnergy[i] = [4]float64{-18, -16, -16, -14}
		}
		next := songWithEnergy("Baiana", 170, 120, cMajor, 0, -12, -7)
		p, err := PlanTo(map[string]*Analysis{"a": kkbb, "b": next}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.OutStart).To(BeNumerically(">=", kkbb.Downbeats[208]))
		Expect(p.Transition.Bars).To(Equal(8))

		// Splintered duplicate downbeat (0.08s bar) inside exit window must not collapse OutEnd - OutStart.
		splinter := songWithEnergy("Splinter", 120, 64, cMajor, 0, -14, -10)
		// Insert bogus tiny downbeats right after bar 48.
		dbs := append([]float64{}, splinter.Downbeats[:49]...)
		dbs = append(dbs, splinter.Downbeats[48]+0.08, splinter.Downbeats[48]+0.16)
		dbs = append(dbs, splinter.Downbeats[49:]...)
		splinter.Downbeats = dbs
		splinter.Phrases = []int{0, 16, 32, 48}
		p, err = PlanTo(map[string]*Analysis{"a": splinter, "b": songWithEnergy("Clean", 120, 64, cMajor, 0, -14, -10)}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		expectedSpan := float64(p.Transition.Bars) * 2.0
		Expect(p.Transition.OutEnd - p.Transition.OutStart).To(BeNumerically("~", expectedSpan, 0.3))
	})

	It("uses reverb wash for quiet vocal outro into brickwalled club intro, and supports duck and vocal_tease transitions", func() {
		// Under -> B2b boundary collision -> Reverb wash.
		under := songWithEnergy("Under", 115, 80, cMajor, 0, -16, -10)
		under.BarVocalRatio = make([]float64, 80)
		for i := 64; i < 80; i++ {
			under.BarEnergy[i] = [4]float64{-22, -18, -18, -16}
			under.BarVocalRatio[i] = 0.85
		}
		b2b := songWithEnergy("B2b", 116, 80, cMajor, 0, -4, -4)
		p, err := PlanTo(map[string]*Analysis{"a": under, "b": b2b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Reverb))

		// Rhythmic Duck transition when groove tracks follow a Blend (or AllowedTypes requests duck),
		// but NOT when B opens with a quiet drumless ambient intro or A has exposed vocals.
		d1 := songWithEnergy("Groove1", 124, 64, cMajor, 0, 52, -7)
		d2 := songWithEnergy("Groove2", 124, 64, cMajor, 0, 52, -7)
		d1.Grid = &Grid{BPM: 124, LocalJitter: 0.007, OnGrid: 0.99}
		d2.Grid = &Grid{BPM: 124, LocalJitter: 0.007, OnGrid: 0.99}
		d2.Mood = &Mood{Danceable: 0.95, Party: 0.85}
		p, err = PlanTo(map[string]*Analysis{"a": d1, "b": d2}, Request{Current: "a", Rate: 1, LastTransition: Blend}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Duck))
		Expect(p.Transition.DuckDepth).To(BeNumerically(">", 0.5))

		// When both groove tracks have lossless stems (including intro_drums) and follow a StemBlend,
		// alternate into a drum-stem Duck transition instead of repeating StemBlend indefinitely.
		d1Stems := songWithEnergy("Groove1", 124, 64, cMajor, 0, 52, -7)
		d2Stems := songWithEnergy("Groove2", 124, 64, cMajor, 0, 52, -7)
		d1Stems.Grid = &Grid{BPM: 124, LocalJitter: 0.007, OnGrid: 0.99}
		d2Stems.Grid = &Grid{BPM: 124, LocalJitter: 0.007, OnGrid: 0.99}
		d2Stems.Mood = &Mood{Danceable: 0.95, Party: 0.85}
		d1Stems.Stems = &StemInfo{IntroEnd: 45, OutroStart: d1Stems.Duration - 60, Parts: []string{"outro_vocals", "outro_inst", "outro_drums"}}
		d2Stems.Stems = &StemInfo{IntroEnd: 45, OutroStart: d2Stems.Duration - 60, Parts: []string{"intro_vocals", "intro_inst", "intro_drums"}}
		p, err = PlanTo(map[string]*Analysis{"a": d1Stems, "b": d2Stems}, Request{Current: "a", Rate: 1, LastTransition: StemBlend}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Duck))
		Expect(p.Transition.DuckDepth).To(BeNumerically(">", 0.5))

		// Exposed solo vocal on A must NOT trigger Duck (prevents vocal stuttering).
		d1Voc := songWithEnergy("VocalA", 124, 64, cMajor, 0, 52, -7)
		d1Voc.Grid = &Grid{BPM: 124, LocalJitter: 0.007, OnGrid: 0.99}
		d1Voc.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			d1Voc.BarVocalRatio[i] = 0.65
		}
		p, err = PlanTo(map[string]*Analysis{"a": d1Voc, "b": d2}, Request{Current: "a", Rate: 1, LastTransition: Blend}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).ToNot(Equal(Duck))

		// Drumless sparse intro on B (-9 dB full, -12 dB bass, not dead silence) must NOT trigger Duck,
		// and uses SoftBassSwap because bass stays sparse across the swap window.
		d2Ambient := songWithEnergy("AmbientIntro", 124, 64, cMajor, 0, -8, -7)
		d2Ambient.Grid = &Grid{BPM: 124, LocalJitter: 0.007, OnGrid: 0.99}
		d2Ambient.Mood = &Mood{Danceable: 0.95, Party: 0.85}
		d2Ambient.BarVocalRatio = make([]float64, 64)
		for i := range 16 {
			d2Ambient.BarEnergy[i] = [4]float64{-20, -16, -15, -16}
			d2Ambient.BarVocalRatio[i] = 0.35 // musical vocal/synth intro kept at bar 0
		}
		p, err = PlanTo(map[string]*Analysis{"a": d1, "b": d2Ambient}, Request{Current: "a", Rate: 1, LastTransition: Blend}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).ToNot(Equal(Duck))
		Expect(p.Transition.SoftBassSwap).To(BeTrue())

		// Exact 16-bar outro phrase (at n_bars - 16) is chosen rather than jumping back to an earlier verse.
		jb := songWithEnergy("ExactOutro", 125, 144, cMajor, 0, 58, -7)
		jb.Phrases = []int{0, 16, 96, 128}
		jb.BarVocalRatio = make([]float64, 144)
		for i := 96; i < 126; i++ {
			jb.BarVocalRatio[i] = 0.65
		}
		p, err = PlanTo(map[string]*Analysis{"a": jb, "b": d2}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.OutStart).To(Equal(jb.Downbeats[128]))

		// Dead-silent trailing bars on an ambient fade must be trimmed so the crossfade overlaps live audio.
		iamx := songWithEnergy("SilentTail", 120, 64, cMajor, 0, 50, -8)
		iamx.Duration = 148.0 // 20s of silence after the last bar at 126s
		ambientB := songWithEnergy("AmbientB", 0, 64, cMajor, 0, 20, -14)
		ambientB.Beatless = true
		ambientB.BarEnergy[0] = [4]float64{10, 10, 0, -34} // leading dead silence skipped
		p, err = PlanTo(map[string]*Analysis{"a": iamx, "b": ambientB}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Fade))
		Expect(p.Transition.OutEnd).To(BeNumerically("<", 132.0))
		Expect(p.Transition.InStart).To(BeNumerically(">", 0))

		// Dead-silent phrase dip (-34 dB) in A's outro must NOT be chosen over an earlier audible phrase.
		silentDip := songWithEnergy("SilentDip", 124, 96, cMajor, 0, 54, -7)
		silentDip.Phrases = []int{0, 32, 64, 80}
		for i := 80; i < 96; i++ {
			silentDip.BarEnergy[i] = [4]float64{20, 15, -5, -35}
		}
		p, err = PlanTo(map[string]*Analysis{"a": silentDip, "b": d2}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.OutStart).To(Equal(silentDip.Downbeats[64]))

		// Exposed bright drumless hook intro (e.g. Run Away With Me horns) uses a crisp downbeat Cut instead of clashing.
		horns := songWithEnergy("HornsIntro", 124, 80, cMajor, 0, 58, -6)
		horns.Phrases = []int{0, 32, 48, 64}
		for i := range 8 {
			horns.BarEnergy[i] = [4]float64{46, 37, 18, -16}
		}
		p, err = PlanTo(map[string]*Analysis{"a": d1, "b": horns}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Cut))

		// B-only vocal_tease stem blend when B has intro stems + vocal intro and A's outro is instrumental.
		instA := songWithEnergy("InstA", 124, 64, cMajor, 0, -12, -9)
		instA.BarVocalRatio = make([]float64, 64)
		vocB := songWithEnergy("VocB", 124, 64, cMajor, 0, -12, -9)
		vocB.BarVocalRatio = make([]float64, 64)
		for i := range 16 {
			vocB.BarVocalRatio[i] = 0.75
		}
		vocB.Stems = &StemInfo{IntroEnd: 45, OutroStart: 90, Parts: []string{"intro_vocals", "intro_inst"}}
		p, err = PlanTo(map[string]*Analysis{"a": instA, "b": vocB}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(StemBlend))
		Expect(p.Transition.StemMode).To(Equal("vocal_tease"))
	})

	It("cues past a low-energy non-vocal intro when leaving a high-energy track, and penalizes chill->aggressive whiplash", func() {
		lufs := func(v float64) *float64 { return &v }
		hi := songWithEnergy("HighEnergy", 121, 80, cMajor, 0, 56, -6)
		hi.LoudnessLUFS = lufs(-6.5)
		loIntro := songWithEnergy("LowIntro", 110, 80, cMajor, 0, 56, -7)
		loIntro.LoudnessLUFS = lufs(-7.0)
		loIntro.Phrases = []int{0, 8, 32, 64}
		for i := range 8 {
			loIntro.BarEnergy[i] = [4]float64{45, 30, 10, -13}
		}
		p, err := PlanTo(map[string]*Analysis{"a": hi, "b": loIntro}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.InStart).To(Equal(loIntro.Downbeats[8]))

		// Calibrated mood whiplash catches miu -> Dumbest Girl Alive / Trials -> Guillotine spreads.
		chill := songWithEnergy("Chill", 150, 64, cMajor, 0, -16, -12)
		chill.Mood = &Mood{Sad: 0.39, Happy: 0.19, Relaxed: 0.81, Aggressive: 0.10, Party: 0.36, Danceable: 0.79}
		agg := songWithEnergy("Aggressive", 75, 64, cMajor, 0, -10, -6)
		agg.Mood = &Mood{Sad: 0.12, Happy: 0.12, Relaxed: 0.39, Aggressive: 0.52, Party: 0.78, Danceable: 0.90}
		pen := moodWhiplashPenalty(map[string]*Analysis{"c": chill, "a": agg}, "c", nil, agg)
		Expect(pen).To(BeNumerically(">", 0.25))
	})

	It("rewards matching vocal cadence/flow and penalizes clashing off-beat vocal rhythms", func() {
		onBeat := []float64{0.5, 0, 0.4, 0, 0.5, 0, 0.4, 0, 0.5, 0, 0.4, 0, 0.5, 0, 0.4, 0}
		offBeat := []float64{0, 0.5, 0, 0.4, 0, 0.5, 0, 0.4, 0, 0.5, 0, 0.4, 0, 0.5, 0, 0.4}

		a := songWithEnergy("RapA", 130, 64, cMajor, 0, 50, -9)
		a.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			a.BarVocalRatio[i] = 0.65
		}
		a.VocalCadence = &VocalCadence{
			OutroGrid:        onBeat,
			FullGrid:         onBeat,
			SyllablesPerBeat: 2.4,
			TripletShare:     0.20,
			VocalBars:        48,
		}

		matched := songWithEnergy("RapMatched", 130, 64, cMajor, 0, 50, -9)
		matched.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			matched.BarVocalRatio[i] = 0.65
		}
		matched.VocalCadence = &VocalCadence{
			IntroGrid:        onBeat,
			FullGrid:         onBeat,
			SyllablesPerBeat: 2.2,
			TripletShare:     0.25,
			VocalBars:        52,
		}

		clashing := songWithEnergy("RapClashing", 130, 64, cMajor, 0, 50, -9)
		clashing.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			clashing.BarVocalRatio[i] = 0.65
		}
		clashing.VocalCadence = &VocalCadence{
			IntroGrid:        offBeat,
			FullGrid:         offBeat,
			SyllablesPerBeat: 0.7,
			TripletShare:     0.85,
			VocalBars:        52,
		}

		pMatch, err := PlanTo(map[string]*Analysis{"a": a, "b": matched}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		pClash, err := PlanTo(map[string]*Analysis{"a": a, "b": clashing}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())

		Expect(pMatch.Score.VocalFlow).To(BeNumerically(">", 0.85))
		Expect(pClash.Score.VocalFlow).To(BeNumerically("<", 0.30))
		Expect(pMatch.Score.Total).To(BeNumerically(">", pClash.Score.Total+0.08))
	})

	It("avoids hard-cutting into drumless vocal intros and detects moderate vocal overlap", func() {
		a := songWithEnergy("GrimeOut", 140, 80, cMajor, 0, 62, -3.5)
		a.BarVocalRatio = make([]float64, 80)
		for i := range 80 {
			a.BarVocalRatio[i] = 0.32
		}
		b := songWithEnergy("AcapellaIntro", 140, 80, cMajor, 0, 60, -4.2)
		b.BarVocalRatio = make([]float64, 80)
		for i := range 8 {
			b.BarEnergy[i] = [4]float64{-2, 20, 17, -16}
			b.BarVocalRatio[i] = 1.0
		}
		p, err := PlanTo(map[string]*Analysis{"a": a, "b": b}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.Type).To(Equal(Reverb))

		// Moderate competing vocals (0.30..0.42 in both tracks) register non-zero clash and shorten a 16-bar blend.
		v1 := songWithEnergy("FolkA", 135, 96, cMajor, 0, 52, -10)
		v2 := songWithEnergy("FolkB", 135, 96, cMajor, 0, 54, -10)
		v1.BarVocalRatio, v2.BarVocalRatio = make([]float64, 96), make([]float64, 96)
		for i := range 96 {
			v1.BarVocalRatio[i] = 0.34
			v2.BarVocalRatio[i] = 0.38
		}
		Expect(windowVocalClash(v1, v2, 64, 0, 16)).To(BeNumerically(">", 0.10))
		p2, err := PlanTo(map[string]*Analysis{"a": v1, "b": v2}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p2.Transition.Bars).To(BeNumerically("<", 16))
	})

	It("applies vocal clash penalties in PlanSet, catches upward 2x/arousal spikes, and exits late in long final sections", func() {
		// Mood-aware energy + upward 2x intensity + lyric arousal guard catch calm 70 BPM -> aggressive 140 BPM jumps.
		cur := songWithEnergy("Melancholic70", 70, 64, cMajor, 0, 40, -11)
		cur.Mood = &Mood{Sad: 0.15, Happy: 0.30, Relaxed: 0.60, Aggressive: 0.18, Party: 0.60, Danceable: 0.85}
		cur.LyricsMood = &LyricsMood{Valence: 0.5, Arousal: 0.3, Embedding: []float64{1, 0}}

		banger := songWithEnergy("Dubstep140", 140, 64, cMajor, 0, 40, -10)
		banger.Mood = &Mood{Sad: 0.10, Happy: 0.30, Relaxed: 0.35, Aggressive: 0.45, Party: 0.87, Danceable: 0.92}
		banger.LyricsMood = &LyricsMood{Valence: 0.6, Arousal: 0.7, Embedding: []float64{1, 0}}

		Expect(banger.trackEnergy()).To(BeNumerically(">", cur.trackEnergy()))
		Expect(moodWhiplashPenalty(map[string]*Analysis{"a": cur, "b": banger}, "a", nil, banger)).To(BeNumerically(">=", 0.18))
		Expect(arousalJumpPenalty(map[string]*Analysis{"a": cur, "b": banger}, "a", nil, banger)).To(BeNumerically(">", 0.0))

		// Downward cooling-off arousal drops are not penalised.
		Expect(arousalJumpPenalty(map[string]*Analysis{"a": banger, "b": cur}, "a", nil, cur)).To(Equal(0.0))

		// PlanSet prefers a clean instrumental intro over a clashing vocal intro when everything else is equal.
		lib := map[string]*Analysis{
			"cur":   songWithEnergy("Cur", 124, 64, cMajor, 0, 50, -9),
			"clean": songWithEnergy("Clean", 124, 64, cMajor, 0, 50, -9),
			"clash": songWithEnergy("Clash", 124, 64, cMajor, 0, 50, -9),
		}
		lib["cur"].BarVocalRatio = make([]float64, 64)
		lib["clean"].BarVocalRatio = make([]float64, 64)
		lib["clash"].BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			lib["cur"].BarVocalRatio[i] = 0.7
			lib["clash"].BarVocalRatio[i] = 0.7
		}
		set, err := PlanSet(lib, SetRequest{Current: "cur", Count: 1, Explain: true}, rand.New(rand.NewPCG(1, 1)), nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks[0].SongID).To(Equal("clean"))

		// Long final section without a phrase boundary past 72% synthesizes late 8-bar exit candidates.
		longEnd := songWithEnergy("LongEnd", 135, 120, cMajor, 0, 50, -10)
		longEnd.Phrases = []int{0, 8, 72}
		nxt := songWithEnergy("Next", 135, 80, cMajor, 0, 50, -10)
		p, err := PlanTo(map[string]*Analysis{"a": longEnd, "b": nxt}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(p.Transition.OutStart / longEnd.Duration).To(BeNumerically(">=", 0.75))

		// localBeatSteady rejects a blend window that switches tempo midway through.
		beatSwitch := songWithEnergy("BeatSwitch", 140, 80, cMajor, 0, 50, -9)
		beatSwitch.Beats = beatSwitch.Beats[:0]
		t := 0.5
		for i := range 160 {
			beatSwitch.Beats = append(beatSwitch.Beats, t)
			if i < 100 {
				t += 60.0 / 140.0
			} else {
				t += 60.0 / 120.0
			}
		}
		Expect(beatSwitch.localBeatSteady(beatSwitch.Beats[80], beatSwitch.Beats[120])).To(BeFalse())
	})

	It("prefers stem-covered exits, caps B-only vocal_tease over vocals, and guards non-blend cuts, ballad echoes, and vocal pickups", func() {
		// 1. Stem-aware exit window: when both tracks have stems, prefer an exit inside OutroStart so stem_blend runs
		// instead of picking an earlier non-stem bar that collapses into a 2-bar reverb wash.
		stemA := songWithEnergy("StemA", 140, 68, cMajor, 0, 50, -8)
		stemA.Phrases = []int{0, 8, 24, 44}
		stemA.Stems = &StemInfo{IntroEnd: 45, OutroStart: stemA.Downbeats[48], Parts: []string{"outro_vocals", "outro_inst"}}
		stemA.BarVocalRatio = make([]float64, 68)
		for i := range 68 {
			if i >= 44 && i <= 47 {
				stemA.BarVocalRatio[i] = 0.25 // slightly lower vocal bar right before OutroStart
			} else if i >= 48 {
				stemA.BarVocalRatio[i] = 0.65 // vocals inside OutroStart, cleanly separable with stems
			}
		}
		stemB := songWithEnergy("StemB", 70, 64, cMajor, 0, 50, -8)
		stemB.Stems = &StemInfo{IntroEnd: 45, OutroStart: 120, Parts: []string{"intro_vocals", "intro_inst"}}
		stemB.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			stemB.BarVocalRatio[i] = 0.65
		}
		pStem, err := PlanTo(map[string]*Analysis{"a": stemA, "b": stemB}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(pStem.Transition.Type).To(Equal(StemBlend))
		Expect(pStem.Transition.OutStart).To(BeNumerically(">=", stemA.Stems.OutroStart-1.0))

		// 2. B-only vocal_tease (A has no stems) caps a 16-bar overlap at 8 bars when A carries moderate vocals.
		noStemA := songWithEnergy("NoStemA", 135, 96, cMajor, 0, 50, -10)
		noStemA.BarVocalRatio = make([]float64, 96)
		for i := range 96 {
			noStemA.BarVocalRatio[i] = 0.20
		}
		teaseB := songWithEnergy("TeaseB", 67.5, 96, cMajor, 0, 50, -10)
		teaseB.Stems = &StemInfo{IntroEnd: 45, OutroStart: 200, Parts: []string{"intro_vocals", "intro_inst"}}
		teaseB.BarVocalRatio = make([]float64, 96)
		for i := range 96 {
			teaseB.BarVocalRatio[i] = 0.50
		}
		pTease, err := PlanTo(map[string]*Analysis{"a": noStemA, "b": teaseB}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(pTease.Transition.Type).To(Equal(StemBlend))
		Expect(pTease.Transition.StemMode).To(Equal("vocal_tease"))
		Expect(pTease.Transition.Bars).To(BeNumerically("<=", 8))

		// 3. planNonBlend never hard-cuts out of a relaxed/ambient track across a large BPM gap.
		relaxedA := songWithEnergy("RelaxedA", 120, 64, cMajor, 0, -14, -11)
		relaxedA.Sections = []Section{{StartBar: 48, EndBar: 64, Label: "breakdown"}}
		relaxedA.Mood = &Mood{Sad: 0.48, Relaxed: 0.86, Party: 0.25, Danceable: 0.75}
		downtempoB := songWithEnergy("DowntempoB", 85, 64, cMajor, 0, -14, -10)
		pCutGuard, err := PlanTo(map[string]*Analysis{"a": relaxedA, "b": downtempoB}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(pCutGuard.Transition.Type).To(Equal(Reverb))

		// 4. planNonBlend routes slow/relaxed/non-danceable ballads to Reverb instead of rhythmic Echo.
		balladA := songWithEnergy("BalladA", 152, 64, cMajor, 0, 50, -11)
		balladA.Mood = &Mood{Sad: 0.92, Relaxed: 0.97, Party: 0.01, Danceable: 0.03}
		balladA.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			balladA.BarVocalRatio[i] = 0.32
		}
		slowB := songWithEnergy("SlowB", 92, 64, cMajor, 0, 40, -15)
		pBallad, err := PlanTo(map[string]*Analysis{"a": balladA, "b": slowB}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(pBallad.Transition.Type).To(Equal(Reverb))

		// 5. Non-beatmatched transitions preserve pre-downbeat vocal pickups (Beats[0] before Downbeats[0]).
		pickupB := songWithEnergy("PickupB", 125, 64, cMajor, 0, 60, -8)
		pickupB.Downbeats[0] = 1.06
		pickupB.Beats = append([]float64{0.08, 0.58}, pickupB.Beats...)
		pickupB.BarVocalRatio = make([]float64, 64)
		for i := range 8 {
			pickupB.BarEnergy[i] = [4]float64{22, 36, 20, -14}
			pickupB.BarVocalRatio[i] = 0.90
		}
		outA := songWithEnergy("OutA", 125, 64, cMajor, 0, 50, -10)
		outA.BarVocalRatio = make([]float64, 64)
		for i := range 64 {
			outA.BarVocalRatio[i] = 0.30
		}
		pPickup, err := PlanTo(map[string]*Analysis{"a": outA, "b": pickupB}, Request{Current: "a", Rate: 1}, "b")
		Expect(err).ToNot(HaveOccurred())
		Expect(pPickup.Transition.Type).To(Equal(Reverb))
		Expect(pPickup.Transition.InStart).To(Equal(0.0))
	})
})

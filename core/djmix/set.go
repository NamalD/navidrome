package djmix

import (
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"sort"
	"time"
)

const (
	defaultSetCount = 4
	MaxSetCount     = 16 // deepest set PlanSet plans in one request
	beamWidth       = 8
	beamBranch      = 12
)

// SetRequest asks the planner to compose the next Count tracks ahead using beam-search lookahead
// along an oscillating energy wave, or along Trajectory when one is given.
type SetRequest struct {
	Current        string
	Rate           float64
	Semitones      int
	Count          int                   // tracks to plan ahead (default 4, max 16)
	Step           int                   // set step of Current, used to phase the energy wave and the trajectory
	Exclude        []string              // songs not to pick
	History        []string              // songs played before Current (latest last)
	LastTransition string                // transition type that brought us into Current
	AllowedTypes   []string              // optional allowlist of transition types (empty = all allowed)
	Stats          map[string]TrackStats // optional per-user play counts & last-played times
	Now            time.Time             // reference clock for recent-play cooldown (defaults to time.Now())
	Trajectory     *Trajectory           // optional mood walk / energy curve to follow instead of the wave
	Mode           string                // "" (by sound) or ModeLyrical (by lyric mood; Trajectory is then ignored)
	Explain        bool                  // fill each planned track's Plan.Explain
}

// SetPlan is a multi-track rolling plan: Tracks[0] leaves Current, Tracks[1] leaves Tracks[0], etc.
type SetPlan struct {
	Tracks []Plan `json:"tracks"`
	Mode   string `json:"mode,omitempty"` // ModeLyrical when the set was planned by lyric mood
}

// waveEnergy returns a target energy (0..1) for `step` in an endless set, anchored smoothly to the seed song's
// energy: builds gently toward a peak over 3-4 songs, dips into a breather, and rises again (period 8).
func waveEnergy(seedEnergy float64, step int) float64 {
	// sin wave shifted so step 0 starts near seedEnergy, rises on steps 1..3, dips on 5..6.
	phase := 2 * math.Pi * float64(step) / 8.0
	amp := 0.18
	target := seedEnergy + amp*math.Sin(phase)
	return clamp01(math.Max(0.20, math.Min(0.92, target)))
}

// PlanSet runs a beam search of depth req.Count over user-visible analysed tracks, scoring each step on
// similarity, tempo, directional Camelot harmony, energy wave alignment, vocal cleanliness, artist/album spacing,
// and transition variety. Picks weighted-randomly among the top 3 complete beams so repeated seeds still vary.
// With req.Trajectory, the step's trajectory target replaces the wave: candidates score on closeness to it
// (trajectoryFit, weighted above the wave's energy fit) and lose score for moving backwards along it or leaping
// ahead (trajectoryStepPenalty).
func PlanSet(lib map[string]*Analysis, req SetRequest, rnd *rand.Rand, allowed func(id string) bool) (*SetPlan, error) {
	start := lib[req.Current]
	if start == nil {
		return nil, ErrNotAnalysed
	}
	count := req.Count
	if count <= 0 {
		count = defaultSetCount
	}
	if count > MaxSetCount {
		count = MaxSetCount
	}
	if req.Rate <= 0 {
		req.Rate = 1
	}
	now := req.Now
	if now.IsZero() {
		now = time.Now()
	}

	// Pre-filter allowed candidates once so beam expansion never hits the DB callback repeatedly.
	pool := make([]string, 0, len(lib))
	for id, b := range lib {
		if b.Duration < 30 {
			continue
		}
		if allowed != nil && !allowed(id) {
			continue
		}
		pool = append(pool, id)
	}
	sort.Strings(pool)

	baseExcluded := map[string]bool{req.Current: true}
	for _, id := range req.Exclude {
		baseExcluded[id] = true
	}
	baseNames := map[string]bool{songName(start): true}
	for _, id := range append(append([]string{}, req.Exclude...), req.History...) {
		if p := lib[id]; p != nil {
			baseNames[songName(p)] = true
		}
	}

	seedEnergy := start.trackEnergy()
	if len(req.History) > 0 {
		if first := lib[req.History[0]]; first != nil {
			seedEnergy = first.trackEnergy()
		}
	}

	type beam struct {
		curID    string
		curRate  float64
		curSemis int
		lastTr   string
		history  []string
		excluded map[string]bool
		names    map[string]bool
		plans    []Plan
		score    float64
	}

	beams := []beam{{
		curID:    req.Current,
		curRate:  req.Rate,
		curSemis: req.Semitones,
		lastTr:   req.LastTransition,
		history:  append([]string{}, req.History...),
		excluded: baseExcluded,
		names:    baseNames,
	}}

	traj := req.Trajectory
	// Lyrical mode needs a lyric mood to start from and enough songs with one; otherwise the set goes by sound.
	lyrical := false
	if req.Mode == ModeLyrical {
		if _, ok := sessionLyrics(lib, start, req.History); ok {
			n := 0
			for _, id := range pool {
				if !baseExcluded[id] && lib[id].hasLyricsMood() {
					n++
				}
			}
			lyrical = n >= minLyricalPool
		}
	}
	if lyrical {
		traj = nil
	}
	mode := ""
	if lyrical {
		mode = ModeLyrical
	}
	for d := 0; d < count; d++ {
		step := req.Step + d + 1
		targetE := waveEnergy(seedEnergy, step)
		var target, prevTarget Point
		if traj != nil {
			target, prevTarget = traj.At(step), traj.At(step-1)
			if target.Set[dimEnergy] {
				targetE = target.V[dimEnergy]
			}
		}
		var nextBeams []beam
		for _, bm := range beams {
			a := lib[bm.curID]
			if a == nil {
				continue
			}
			energyDelta := targetE - a.trackEnergy()
			centroid := sessionSound(lib, a, bm.history)
			curPoint := a.point()
			if lyrical {
				// The beam's history always holds the lyric songs it picked, so the session is never empty here.
				centroid, _ = sessionLyrics(lib, a, bm.history)
				energyDelta = 0
			}

			type cand struct {
				id    string
				b     *Analysis
				sim   float64
				point Point
				along float64
			}
			cands := make([]cand, 0, len(pool))
			for _, id := range pool {
				if bm.excluded[id] {
					continue
				}
				b := lib[id]
				if b == nil || bm.names[songName(b)] {
					continue
				}
				if lyrical && !b.hasLyricsMood() {
					continue
				}
				c := cand{id: id, b: b, sim: cosine(centroid, b.Embedding)}
				if lyrical {
					c.sim = cosine(centroid, b.LyricsMood.Embedding)
				}
				if traj != nil {
					c.point = b.point()
					c.along, _ = trajectoryAlong(curPoint, c.point, prevTarget, target)
				}
				cands = append(cands, c)
			}
			if traj != nil {
				// Keep the walk monotonic: drop candidates that step back along it while enough others don't.
				forward := 0
				for _, c := range cands {
					if c.along >= 0 {
						forward++
					}
				}
				if forward >= minForward {
					kept := cands[:0]
					for _, c := range cands {
						if c.along >= 0 {
							kept = append(kept, c)
						}
					}
					cands = kept
				}
			}
			if len(cands) == 0 {
				continue
			}
			sims := make([]float64, len(cands))
			for i, c := range cands {
				sims[i] = c.sim
			}
			sort.Float64s(sims)

			stepPlans := make([]Plan, 0, len(cands))
			for _, c := range cands {
				rank := 0.5
				if len(cands) > 1 {
					below := sort.SearchFloat64s(sims, c.sim)
					equal := sort.SearchFloat64s(sims, math.Nextafter(c.sim, math.Inf(1))) - below
					rank = (float64(below) + float64(equal-1)/2) / float64(len(cands)-1)
				}
				if !lyrical && (len(c.b.Embedding) == 0 || len(centroid) == 0) {
					rank = 0
				}
				p := planFor(a, c.id, c.b, Request{
					Current:        bm.curID,
					Rate:           bm.curRate,
					Semitones:      bm.curSemis,
					LastTransition: bm.lastTr,
					AllowedTypes:   req.AllowedTypes,
					Mode:           mode,
					Explain:        req.Explain,
				}, rank, energyDelta)

				// Energy curve fit (1 when right on target, falling off smoothly with distance).
				eFit := clamp01(1 - math.Abs(c.b.trackEnergy()-targetE)/0.45)
				// Strong artist & album diversity across recent window and whole session.
				spacingPen := diversityPenalty(lib, bm.curID, bm.history, req.Exclude, c.b)
				// Prevent emotional/intensity whiplash (sharp single-step jumps, yo-yos, and short interludes).
				moodPen := moodWhiplashPenalty(lib, bm.curID, bm.history, c.b) + shortTrackPenalty(c.b)
				// Novelty vs familiarity balance + recent-play cooldown.
				novAdj := noveltyAdjustment(req.Stats, now, bm.curID, bm.history, c.id)
				// Avoid repeating non-blend exits back-to-back.
				varPen := 0.0
				if p.Transition.Type == bm.lastTr && (p.Transition.Type == Echo || p.Transition.Type == Reverb || p.Transition.Type == Cut) {
					varPen = 0.06
				}

				p.Score.Novelty = novAdj
				e := p.Explain
				var keyText string
				if e != nil && !lyrical {
					// The set scores sound, tempo and key with its own weights, replacing planFor's total.
					keyText = e.label("key")
					e.Factors = e.Factors[:0]
				}
				if lyrical {
					// planFor's total is already lyricalTotal; the audio mood whiplash and energy wave don't apply.
					p.Score.Total = clamp01(p.Score.Total + novAdj - spacingPen - shortTrackPenalty(c.b) - varPen)
					e.adjustments(novAdj, spacingPen, 0, shortTrackPenalty(c.b))
				} else if traj == nil {
					p.Score.Total = clamp01(
						0.38*p.Score.Similarity +
							0.25*p.Score.Tempo +
							0.22*p.Score.Key +
							0.15*eFit +
							novAdj -
							spacingPen -
							moodPen -
							varPen,
					)
					if e != nil {
						e.weighted("sound", soundLabel(p.Score.Similarity), p.Score.Similarity, 0.38)
						e.weighted("tempo", tempoLabel(a, c.b), p.Score.Tempo, 0.25)
						e.weighted("key", keyText, p.Score.Key, 0.22)
						e.weighted("energy", fmt.Sprintf("Energy %.2f, the set's wave aims for %.2f here", c.b.trackEnergy(), targetE), eFit, 0.15)
						e.TargetEnergy = scorePtr(targetE)
					}
				} else {
					candPoint := c.point
					p.Score.Total = clamp01(
						0.28*p.Score.Similarity +
							0.20*p.Score.Tempo +
							0.17*p.Score.Key +
							0.35*trajectoryFit(candPoint, target) +
							novAdj -
							spacingPen -
							moodPen -
							varPen -
							trajectoryStepPenalty(curPoint, candPoint, prevTarget, target),
					)
					if e != nil {
						e.weighted("sound", soundLabel(p.Score.Similarity), p.Score.Similarity, 0.28)
						e.weighted("tempo", tempoLabel(a, c.b), p.Score.Tempo, 0.20)
						e.weighted("key", keyText, p.Score.Key, 0.17)
						e.weighted("trajectory", "Fits where the mood walk should be at this step", trajectoryFit(candPoint, target), 0.35)
						e.adjust("trajectoryStep", "Steps backwards along the walk, or leaps ahead", -trajectoryStepPenalty(curPoint, candPoint, prevTarget, target))
					}
				}
				if e != nil && !lyrical {
					e.adjustments(novAdj, spacingPen, moodPen-shortTrackPenalty(c.b), shortTrackPenalty(c.b))
				}
				e.adjust("repeatExit", "Same kind of exit as the last mix", -varPen)
				stepPlans = append(stepPlans, p)
			}

			sort.Slice(stepPlans, func(i, j int) bool {
				if stepPlans[i].Score.Total != stepPlans[j].Score.Total {
					return stepPlans[i].Score.Total > stepPlans[j].Score.Total
				}
				return stepPlans[i].SongID < stepPlans[j].SongID
			})

			limit := min(beamBranch, len(stepPlans))
			if req.Explain {
				for i := range limit {
					rankAgainst(lib, stepPlans, i)
					stepPlans[i].Explain.How, stepPlans[i].Explain.Step = HowSet, d+1
				}
			}
			for _, p := range stepPlans[:limit] {
				ex := make(map[string]bool, len(bm.excluded)+1)
				maps.Copy(ex, bm.excluded)
				ex[p.SongID] = true

				names := make(map[string]bool, len(bm.names)+1)
				maps.Copy(names, bm.names)
				names[songName(lib[p.SongID])] = true

				hist := append(append([]string{}, bm.history...), bm.curID)
				if len(hist) > 8 {
					hist = hist[len(hist)-8:]
				}
				// Settled playback rate after handover: returns to 1.0 when ReturnBars > 0 or non-blend.
				nextRate := p.Transition.Rate
				if p.Transition.ReturnBars > 0 || (p.Transition.Type != Blend && p.Transition.Type != Filter && p.Transition.Type != Duck && p.Transition.Type != StemBlend) {
					nextRate = 1.0
				}
				nextBeams = append(nextBeams, beam{
					curID:    p.SongID,
					curRate:  nextRate,
					curSemis: p.Transition.Semitones,
					lastTr:   p.Transition.Type,
					history:  hist,
					excluded: ex,
					names:    names,
					plans:    append(append([]Plan{}, bm.plans...), p),
					score:    bm.score + p.Score.Total,
				})
			}
		}
		if len(nextBeams) == 0 {
			break
		}
		sort.Slice(nextBeams, func(i, j int) bool {
			if nextBeams[i].score != nextBeams[j].score {
				return nextBeams[i].score > nextBeams[j].score
			}
			return nextBeams[i].curID < nextBeams[j].curID
		})
		// Keep top beams with diverse ending tracks so the beam doesn't collapse onto one track.
		kept := make([]beam, 0, beamWidth)
		seenEnd := map[string]int{}
		for _, nb := range nextBeams {
			if seenEnd[nb.curID] >= 2 {
				continue
			}
			seenEnd[nb.curID]++
			kept = append(kept, nb)
			if len(kept) == beamWidth {
				break
			}
		}
		beams = kept
	}

	if len(beams) == 0 || len(beams[0].plans) == 0 {
		return nil, ErrNoCandidates
	}
	// Weighted random pick among the top 3 complete beams for freshness across sessions.
	k := min(3, len(beams))
	explained := func(i, from int) *SetPlan {
		for _, p := range beams[i].plans {
			if p.Explain != nil {
				p.Explain.SetRank, p.Explain.PickedFrom = i+1, from
			}
		}
		return &SetPlan{Tracks: beams[i].plans, Mode: mode}
	}
	if rnd == nil {
		return explained(0, 1), nil
	}
	var sum float64
	for i := 0; i < k; i++ {
		sum += weight(beams[i].score / float64(len(beams[i].plans)))
	}
	pick := rnd.Float64() * sum
	for i := 0; i < k; i++ {
		pick -= weight(beams[i].score / float64(len(beams[i].plans)))
		if pick <= 0 {
			return explained(i, k), nil
		}
	}
	return explained(k-1, k), nil
}

// SequenceRequest asks the planner to reorder TrackIDs into the smoothest DJ set ("Smart DJ Order").
// If CurrentID is non-empty and in TrackIDs, it stays pinned at index 0.
type SequenceRequest struct {
	TrackIDs  []string `json:"trackIds"`
	CurrentID string   `json:"currentId,omitempty"`
	Rate      float64  `json:"rate,omitempty"`
	Semitones int      `json:"semitones,omitempty"`
}

// SequencePair describes the planned transition between two consecutive tracks in a sequenced set.
type SequencePair struct {
	From       string     `json:"from"`
	To         string     `json:"to"`
	Transition Transition `json:"transition"`
	Score      Score      `json:"score"`
}

// SequenceResult returns the reordered track IDs (preserving every input track, including unanalysed ones)
// and the planned transitions between consecutive analysed tracks.
type SequenceResult struct {
	TrackIDs []string       `json:"trackIds"`
	Plans    []SequencePair `json:"plans"`
}

// Sequence reorders req.TrackIDs to maximize adjacent DJ mix quality (tempo, directional Camelot key, sound
// similarity, smooth energy flow, and artist spacing) using multi-start greedy construction + 2-opt refinement.
// Unanalysed tracks are preserved at the end so nothing is ever lost from a user's queue or playlist.
func Sequence(lib map[string]*Analysis, req SequenceRequest) (*SequenceResult, error) {
	if len(req.TrackIDs) == 0 {
		return &SequenceResult{TrackIDs: []string{}, Plans: []SequencePair{}}, nil
	}
	if req.Rate <= 0 {
		req.Rate = 1
	}

	var analysed []string
	var unanalysed []string
	pinnedIdx := -1
	for _, id := range req.TrackIDs {
		if lib[id] != nil {
			if req.CurrentID != "" && id == req.CurrentID && pinnedIdx == -1 {
				pinnedIdx = len(analysed)
			}
			analysed = append(analysed, id)
		} else {
			unanalysed = append(unanalysed, id)
		}
	}
	if len(analysed) <= 1 {
		out := append(analysed, unanalysed...)
		return &SequenceResult{TrackIDs: out, Plans: []SequencePair{}}, nil
	}

	// If CurrentID is pinned, move it to slot 0 of `analysed`.
	pinFirst := pinnedIdx >= 0
	if pinnedIdx > 0 {
		analysed[0], analysed[pinnedIdx] = analysed[pinnedIdx], analysed[0]
	}

	n := len(analysed)
	// Precompute directed pairwise transition scores between every pair (i -> j).
	pairScore := make([][]float64, n)
	for i := 0; i < n; i++ {
		pairScore[i] = make([]float64, n)
		a := lib[analysed[i]]
		for j := 0; j < n; j++ {
			if i == j {
				continue
			}
			b := lib[analysed[j]]
			sim := math.Max(0, cosine(a.Embedding, b.Embedding))
			eDiff := b.trackEnergy() - a.trackEnergy()
			// Smooth energy transitions (small rise preferred over jarring drop).
			eFlow := clamp01(1 - math.Abs(eDiff-0.03)/0.55)
			p := planFor(a, analysed[j], b, Request{Current: analysed[i], Rate: 1}, sim, eDiff)
			artistPen := 0.0
			if normText(a.Source.Artist) != "" && normText(a.Source.Artist) == normText(b.Source.Artist) {
				artistPen += 0.22
			}
			if normText(a.Source.Album) != "" && normText(a.Source.Album) == normText(b.Source.Album) {
				artistPen += 0.25
			}
			pairScore[i][j] = 0.35*p.Score.Similarity + 0.30*p.Score.Tempo + 0.23*p.Score.Key + 0.12*eFlow - artistPen
		}
	}

	pathScore := func(order []int) float64 {
		sum := 0.0
		for i := 0; i < len(order)-1; i++ {
			sum += pairScore[order[i]][order[i+1]]
		}
		return sum
	}

	buildGreedy := func(start int) []int {
		used := make([]bool, n)
		order := make([]int, 0, n)
		cur := start
		used[cur] = true
		order = append(order, cur)
		for len(order) < n {
			bestNext := -1
			bestVal := math.Inf(-1)
			for j := 0; j < n; j++ {
				if used[j] {
					continue
				}
				if pairScore[cur][j] > bestVal {
					bestVal = pairScore[cur][j]
					bestNext = j
				}
			}
			used[bestNext] = true
			order = append(order, bestNext)
			cur = bestNext
		}
		return order
	}

	// Choose candidate start indices: pinned 0, or up to 16 diverse starts (starting from lowest-energy tracks).
	var starts []int
	if pinFirst {
		starts = []int{0}
	} else {
		byEnergy := make([]int, n)
		for i := range n {
			byEnergy[i] = i
		}
		sort.Slice(byEnergy, func(i, j int) bool {
			ei, ej := lib[analysed[byEnergy[i]]].trackEnergy(), lib[analysed[byEnergy[j]]].trackEnergy()
			if ei != ej {
				return ei < ej
			}
			return analysed[byEnergy[i]] < analysed[byEnergy[j]]
		})
		limit := min(16, n)
		starts = byEnergy[:limit]
	}

	var bestOrder []int
	bestTotal := math.Inf(-1)
	for _, s := range starts {
		order := buildGreedy(s)
		// 2-opt local refinement (keeps index 0 fixed when pinFirst is true).
		minI := 0
		if pinFirst {
			minI = 1
		}
		improved := true
		for passes := 0; improved && passes < 25; passes++ {
			improved = false
			curScore := pathScore(order)
			for i := minI; i < n-1; i++ {
				for j := i + 1; j < n; j++ {
					// Reverse order[i..j] and check score.
					reverseInts(order[i : j+1])
					candScore := pathScore(order)
					if candScore > curScore+1e-6 {
						curScore = candScore
						improved = true
					} else {
						reverseInts(order[i : j+1])
					}
				}
			}
		}
		if sc := pathScore(order); sc > bestTotal {
			bestTotal = sc
			bestOrder = order
		}
	}

	ordered := make([]string, 0, len(req.TrackIDs))
	for _, idx := range bestOrder {
		ordered = append(ordered, analysed[idx])
	}
	ordered = append(ordered, unanalysed...)

	// Plan concrete transitions along the final ordered sequence.
	plans := make([]SequencePair, 0, len(bestOrder)-1)
	curRate := req.Rate
	curSemis := req.Semitones
	lastTr := ""
	for i := 0; i < len(bestOrder)-1; i++ {
		fromID := ordered[i]
		toID := ordered[i+1]
		a, b := lib[fromID], lib[toID]
		sim := math.Max(0, cosine(a.Embedding, b.Embedding))
		eDiff := b.trackEnergy() - a.trackEnergy()
		p := planFor(a, toID, b, Request{
			Current:        fromID,
			Rate:           curRate,
			Semitones:      curSemis,
			LastTransition: lastTr,
		}, sim, eDiff)
		plans = append(plans, SequencePair{
			From:       fromID,
			To:         toID,
			Transition: p.Transition,
			Score:      p.Score,
		})
		if p.Transition.ReturnBars > 0 || (p.Transition.Type != Blend && p.Transition.Type != Filter && p.Transition.Type != Duck && p.Transition.Type != StemBlend) {
			curRate = 1.0
		} else {
			curRate = p.Transition.Rate
		}
		curSemis = p.Transition.Semitones
		lastTr = p.Transition.Type
	}

	return &SequenceResult{
		TrackIDs: ordered,
		Plans:    plans,
	}, nil
}

func reverseInts(xs []int) {
	for i, j := 0, len(xs)-1; i < j; i, j = i+1, j-1 {
		xs[i], xs[j] = xs[j], xs[i]
	}
}

package djmix

import (
	"fmt"
	"math"
	"strings"
)

// How a song came to be planned, for Explanation.How.
const (
	HowSet    = "set"    // picked by PlanSet, planning several songs ahead
	HowNext   = "next"   // picked by Choose, one song at a time
	HowQueued = "queued" // the listener queued it; the planner only planned the mix into it (PlanTo)
)

// runnersUp is how many of the songs a pick beat Explanation lists.
const runnersUp = 3

// Factor is one part of a song's score: a weighted score (Weight × Score) or a signed adjustment (Score nil).
// Points is what it added to the total (negative for a penalty).
type Factor struct {
	Name   string   `json:"name"`  // sound, lyrics, tempo, key, energy, trajectory, vocalClash, vocalFlow, novelty, spacing, moodJump, valenceJump, arousalJump, vocalHarshnessJump, shortTrack, repeatExit, trajectoryStep
	Label  string   `json:"label"` // what it measures, in words, with the numbers behind it
	Score  *float64 `json:"score,omitempty"`
	Weight float64  `json:"weight,omitempty"`
	Points float64  `json:"points"`
	// Details are the specifics behind the label, one line each (styles, audio moods, lyric descriptions).
	Details []string `json:"details,omitempty"`
}

// Alternative is a song a pick was ranked against.
type Alternative struct {
	SongID string  `json:"songId"`
	Label  string  `json:"label"`
	Total  float64 `json:"total"`
}

// Explanation says why the planner picked a song: the parts of its score, its rank among the songs that could
// have been picked at that point, and the best of those it beat. Plans carry one only when the request asks
// (Request.Explain, SetRequest.Explain).
type Explanation struct {
	How          string        `json:"how"`
	Walk         string        `json:"walk,omitempty"`         // the mood walk preset the set followed, if any
	Step         int           `json:"step,omitempty"`         // 1 for the first song of a set, 2 for the next...
	Rank         int           `json:"rank,omitempty"`         // 1 = the best-scoring song at this point
	Candidates   int           `json:"candidates,omitempty"`   // how many songs could have been picked here
	PickedFrom   int           `json:"pickedFrom,omitempty"`   // picks are random among this many best (songs, or whole sets for How "set"), weighted by score
	SetRank      int           `json:"setRank,omitempty"`      // How "set": the rank of the planned run among those best runs
	TargetEnergy *float64      `json:"targetEnergy,omitempty"` // How "set" without a walk: the energy wave's target for this step
	Total        float64       `json:"total"`
	Factors      []Factor      `json:"factors"`
	RunnersUp    []Alternative `json:"runnersUp,omitempty"`
}

func (e *Explanation) add(name, label string, score *float64, weight, points float64) {
	if e == nil {
		return
	}
	e.Factors = append(e.Factors, Factor{Name: name, Label: label, Score: score, Weight: weight, Points: round3(points)})
}

// adjust adds a signed adjustment, leaving out ones that changed nothing.
func (e *Explanation) adjust(name, label string, points float64) {
	if points == 0 {
		return
	}
	e.add(name, label, nil, 0, points)
}

func scorePtr(v float64) *float64 { r := round3(v); return &r }

// weighted adds Weight × score as a factor.
func (e *Explanation) weighted(name, label string, score, weight float64) {
	e.add(name, label, scorePtr(score), weight, weight*score)
}

// rankAgainst fills Rank, Candidates and RunnersUp for plans[i] (sorted best first).
func rankAgainst(lib map[string]*Analysis, plans []Plan, i int) {
	e := plans[i].Explain
	if e == nil {
		return
	}
	e.Rank, e.Candidates, e.Total = i+1, len(plans), round3(plans[i].Score.Total)
	e.RunnersUp = e.RunnersUp[:0]
	for j := 0; j < len(plans) && len(e.RunnersUp) < runnersUp; j++ {
		if j == i {
			continue
		}
		e.RunnersUp = append(e.RunnersUp, Alternative{
			SongID: plans[j].SongID,
			Label:  labelOf(lib[plans[j].SongID], plans[j].SongID),
			Total:  round3(plans[j].Score.Total),
		})
	}
}

func labelOf(a *Analysis, id string) string {
	if a != nil {
		if l := songLabel(a); l != "" {
			return l
		}
	}
	return id
}

func camelot(k Key) string {
	c := k.Camelot()
	if c.Minor {
		return fmt.Sprintf("%dA", c.Number)
	}
	return fmt.Sprintf("%dB", c.Number)
}

// soundLabel and lyricsLabel describe a similarity given as a rank among the candidates (0..1).
func soundLabel(similarity float64) string {
	return fmt.Sprintf("Sound (style and texture): closer to the set so far than %d%% of the other songs it could pick", int(math.Round(similarity*100)))
}

func lyricsLabel(similarity float64) string {
	return fmt.Sprintf("Lyrics' mood: closer to the set so far than %d%% of the other songs with lyrics it could pick", int(math.Round(similarity*100)))
}

// titleOf is a song's title for explanations, or fallback when it has none.
func titleOf(a *Analysis, fallback string) string {
	if a != nil && a.Source.Title != "" {
		return a.Source.Title
	}
	return fallback
}

// styleList is up to 4 of a song's likeliest styles with their probabilities: "Experimental 25%, IDM 19%".
func styleList(styles []Style) string {
	var parts []string
	for _, s := range styles {
		if s.Name != "" && len(parts) < 4 {
			parts = append(parts, fmt.Sprintf("%s %d%%", s.short(), int(math.Round(s.P*100))))
		}
	}
	return strings.Join(parts, ", ")
}

// soundDetails says what the sound score is made of, in specifics it can show: the two songs' likeliest styles
// and those they share, and their audio moods. The score itself compares b with the blend of recent songs; these
// lines compare it with the song before (a) only, and say so.
func soundDetails(a, b *Analysis) []string {
	from, to := titleOf(a, "The song before"), titleOf(b, "This song")
	out := []string{"Compares " + to + " with the song before, " + from + "; the score compares it with the set so far (" +
		from + " in full, plus up to 3 songs before it at 30% each)."}
	if len(a.Styles) > 0 && len(b.Styles) > 0 {
		out = append(out, "Styles of "+from+": "+styleList(a.Styles), "Styles of "+to+": "+styleList(b.Styles))
		inA := map[string]bool{}
		for _, s := range a.Styles {
			inA[s.Name] = true
		}
		var shared []string
		for _, s := range b.Styles {
			if s.Name != "" && inA[s.Name] {
				shared = append(shared, s.short())
			}
		}
		if len(shared) > 0 {
			out = append(out, "Styles in both: "+strings.Join(shared, ", "))
		} else {
			out = append(out, "Styles in both: none of their likeliest")
		}
	} else {
		out = append(out, "Styles: not analysed yet for one or both songs")
	}
	if ma, mb := a.effectiveMood(), b.effectiveMood(); ma != nil && mb != nil {
		out = append(out, fmt.Sprintf("Audio mood, %s → %s: danceable %.2f → %.2f, party %.2f → %.2f, happy %.2f → %.2f, "+
			"sad %.2f → %.2f, relaxed %.2f → %.2f, aggressive %.2f → %.2f", from, to,
			ma.Danceable, mb.Danceable, ma.Party, mb.Party, ma.Happy, mb.Happy,
			ma.Sad, mb.Sad, ma.Relaxed, mb.Relaxed, ma.Aggressive, mb.Aggressive))
	}
	return out
}

// lyricDetails shows the lyric mood descriptions the lyrics score compares: ref's (the song before, see lyricRef)
// and b's.
func lyricDetails(ref, b *Analysis) []string {
	var out []string
	for _, s := range []*Analysis{ref, b} {
		if s != nil && s.hasLyricsMood() {
			out = append(out, fmt.Sprintf("%s (valence %+.2f, sad −1 to happy +1): %s",
				titleOf(s, "A song"), s.LyricsMood.Valence, s.LyricsMood.Description))
		}
	}
	return out
}

// detail attaches lines to the factor added last.
func (e *Explanation) detail(lines []string) {
	if e != nil && len(e.Factors) > 0 && len(lines) > 0 {
		e.Factors[len(e.Factors)-1].Details = lines
	}
}

func tempoLabel(a, b *Analysis) string {
	l := fmt.Sprintf("Tempo %.0f → %.0f BPM", a.BPM, b.BPM)
	if a.BPM > 0 {
		switch r := b.BPM / a.BPM; {
		case r >= 1.8 && r <= 2.2:
			l += " (double time: matched at half speed)"
		case r >= 0.45 && r <= 0.56:
			l += " (half time: matched at double speed)"
		}
	}
	return l
}

// keyLabel names the keys the key score compared: the playing song's (as transposed now, aSemis) and the next
// song's, and the transposition of the next song (bSemis) the score assumed, if any. pitched says whether the
// planned mix applies that transposition (only beatmatched mixes do).
func keyLabel(a, b *Analysis, aSemis, bSemis int, pitched bool) string {
	l := fmt.Sprintf("Key %s → %s", camelot(a.Key.Shifted(aSemis)), camelot(b.Key))
	switch {
	case bSemis == 0:
	case pitched:
		l += fmt.Sprintf(", pitched %+d st to %s in the mix", bSemis, camelot(b.Key.Shifted(bSemis)))
	default:
		l += fmt.Sprintf(" (scored as if pitched %+d st to %s, but this kind of mix doesn't change pitch)", bSemis, camelot(b.Key.Shifted(bSemis)))
	}
	return l
}

// label is the label of the factor called name, or "".
func (e *Explanation) label(name string) string {
	for _, f := range e.Factors {
		if f.Name == name {
			return f.Label
		}
	}
	return ""
}

// baseFactors are planFor's: by similarity (all of it named sound; Rank and PlanSet split off the lyrics' part),
// tempo and key, then the vocal clash left in the chosen transition and how well the two songs' vocal rhythms line
// up.
func (e *Explanation) baseFactors(a, b *Analysis, req Request, similarity, tempo, key, vocalPenalty, flowAdj float64, keyShift int, pitched bool) {
	keyText := keyLabel(a, b, req.Semitones, keyShift, pitched)
	e.weighted("sound", soundLabel(similarity), similarity, 0.45)
	e.weighted("tempo", tempoLabel(a, b), tempo, 0.30)
	e.weighted("key", keyText, key, 0.25)
	e.vocalFactors(vocalPenalty, flowAdj)
}

// similarityFactors adds the similarity part of b's score after a (weight of the total): the sound's rank, and,
// when b's lyrics were compared (hasLyric), the lyrics' rank taking lyricShare of the weight (see
// blendSimilarity); otherwise a line saying why they weren't. ref is lyricRef, for the lyric descriptions.
func (e *Explanation) similarityFactors(a, b, ref *Analysis, sound, lyric float64, hasLyric bool, weight float64) {
	if e == nil {
		return
	}
	if !hasLyric {
		e.weighted("sound", soundLabel(sound), sound, weight)
		e.detail(soundDetails(a, b))
		why := "no song in the set so far has a lyric mood"
		if !b.hasLyricsMood() {
			why = titleOf(b, "this song") + " has no lyric mood (no lyrics in Navidrome, marked instrumental, or not described yet)"
		}
		e.add("lyrics", "Lyrics not compared: "+why, nil, 0, 0)
		return
	}
	e.weighted("sound", soundLabel(sound), sound, weight*(1-lyricShare))
	e.detail(soundDetails(a, b))
	e.weighted("lyrics", lyricsLabel(lyric), lyric, weight*lyricShare)
	e.detail(lyricDetails(ref, b))
}

// splitSound replaces baseFactors' single sound factor with similarityFactors' sound and lyrics.
func (e *Explanation) splitSound(a, b, ref *Analysis, sound, lyric float64, hasLyric bool) {
	if e == nil || len(e.Factors) == 0 || e.Factors[0].Name != "sound" {
		return
	}
	weight, rest := e.Factors[0].Weight, append([]Factor{}, e.Factors[1:]...)
	e.Factors = e.Factors[:0]
	e.similarityFactors(a, b, ref, sound, lyric, hasLyric, weight)
	e.Factors = append(e.Factors, rest...)
}

// valenceJump adds the valence guard's penalty (valenceJumpPenalty) for b after ref, if any.
func (e *Explanation) valenceJump(penalty float64, ref, b *Analysis) {
	if penalty <= 0 || ref == nil || !b.hasLyricsMood() {
		return
	}
	e.adjust("valenceJump", fmt.Sprintf("Lyrics swing far between sad and happy: valence %+.2f (%s) → %+.2f (%s)",
		ref.LyricsMood.Valence, titleOf(ref, "the song before"), b.LyricsMood.Valence, titleOf(b, "this song")), -penalty)
}

// arousalJump adds the upward lyric arousal guard's penalty (arousalJumpPenalty) for b after ref, if any.
func (e *Explanation) arousalJump(penalty float64, ref, b *Analysis) {
	if penalty <= 0 || ref == nil || !b.hasLyricsMood() {
		return
	}
	e.adjust("arousalJump", fmt.Sprintf("Lyrics jump sharply in intensity: arousal %+.2f (%s) → %+.2f (%s)",
		ref.LyricsMood.Arousal, titleOf(ref, "the song before"), b.LyricsMood.Arousal, titleOf(b, "this song")), -penalty)
}

// vocalHarshnessJump adds the vocal-delivery guard's penalty (vocalHarshnessJumpPenalty) for b after ref, if any.
func (e *Explanation) vocalHarshnessJump(penalty float64, ref, b *Analysis) {
	if penalty <= 0 || !ref.hasVocalHarshness() || !b.hasVocalHarshness() {
		return
	}
	e.adjust("vocalHarshnessJump", fmt.Sprintf("Vocal delivery jumps sharply: harshness %.2f (%s) → %.2f (%s)",
		*ref.VocalHarshness, titleOf(ref, "the song before"), *b.VocalHarshness, titleOf(b, "this song")), -penalty)
}

// vocalFactors adds vocal clash and vocal flow adjustments to an explanation.
func (e *Explanation) vocalFactors(vocalPenalty, flowAdj float64) {
	e.adjust("vocalClash", "Vocals overlap in the mix", -vocalPenalty)
	if flowAdj > 0 {
		e.adjust("vocalFlow", "Vocal rhythms line up", flowAdj)
	} else {
		e.adjust("vocalFlow", "Vocal rhythms don't line up", flowAdj)
	}
}

// adjustments are the session-level adjustments Rank and PlanSet add on top of a song's score.
func (e *Explanation) adjustments(novelty, spacing, moodJump, short float64) {
	switch {
	case novelty > 0:
		e.adjust("novelty", "Rarely or never played: a fresh pick", novelty)
	case novelty < 0:
		e.adjust("novelty", "Played recently or often", novelty)
	}
	e.adjust("spacing", "Same artist or album played recently", -spacing)
	e.adjust("moodJump", "Sharp jump in energy or mood from the set", -moodJump)
	e.adjust("shortTrack", "Short song", -short)
}

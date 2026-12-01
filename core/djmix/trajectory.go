package djmix

import (
	"errors"
	"math"
)

// A trajectory ("mood walk") steers PlanSet along a planned path through mood/energy space, instead of the
// default energy wave: for example from a groovy song toward upbeat songs over 12 tracks, or warm-up -> peak ->
// cool-down. PlanSet scores each candidate on how close it sits to the path's target for its step and penalises
// moves backwards along the path or jumps far ahead of it. When at least minForward candidates would move
// forward (or hold), PlanSet does not consider the ones that would move backwards at all.

// Dimensions of a Point: energy (trackEnergy) and the six mood probabilities.
const (
	dimEnergy = iota
	dimSad
	dimHappy
	dimRelaxed
	dimAggressive
	dimParty
	dimDanceable
	numDims
)

// Point is a position in mood/energy space. Set marks the dimensions it has a value for: a song without
// mood data has only energy, and a target constrains only the dimensions its preset names.
type Point struct {
	V   [numDims]float64
	Set [numDims]bool
}

// Waypoint places a target Point at a fraction At (0..1) of a trajectory's length.
type Waypoint struct {
	At    float64
	Point Point
}

// Trajectory is a path of waypoints walked over Length set steps. Start is the set step of the song the walk
// began from (the step its Points[0] describes). Before Start the path holds its first waypoint; after
// Start+Length it holds its last one.
type Trajectory struct {
	Start  int
	Length int
	Points []Waypoint
}

// Walk presets accepted by NewTrajectory.
const (
	WalkBuild      = "build"      // raise energy
	WalkWindDown   = "winddown"   // lower energy
	WalkArc        = "arc"        // warm up to a peak at 60% of the length, then cool down
	WalkUpbeat     = "upbeat"     // toward happy
	WalkGroovy     = "groovy"     // toward danceable
	WalkChill      = "chill"      // toward relaxed, lower energy
	WalkParty      = "party"      // toward party, higher energy
	WalkIntense    = "intense"    // toward aggressive, higher energy
	WalkMelancholy = "melancholy" // toward sad, lower energy
)

const (
	minWalkLength = 2
	maxWalkLength = MaxSetCount
	moodGoal      = 0.85 // a mood walk aims for this probability on its mood
	minForward    = 3    // forward candidates needed before backward ones are dropped
)

var ErrUnknownWalk = errors.New("djmix: unknown walk preset")

var walkMoodDim = map[string]int{
	WalkUpbeat:     dimHappy,
	WalkGroovy:     dimDanceable,
	WalkChill:      dimRelaxed,
	WalkParty:      dimParty,
	WalkIntense:    dimAggressive,
	WalkMelancholy: dimSad,
}

// NewTrajectory builds the path for a walk preset, starting from origin's own energy and mood. A mood the
// origin has no data for starts at 0.5. length is clamped to 2..16 steps.
func NewTrajectory(preset string, origin *Analysis, start, length int) (*Trajectory, error) {
	if origin == nil {
		return nil, ErrNotAnalysed
	}
	length = max(minWalkLength, min(maxWalkLength, length))
	o := origin.point()
	e0 := o.V[dimEnergy]
	from, to := Point{}, Point{}
	setDim := func(dim int, a, b float64) {
		from.V[dim], from.Set[dim] = a, true
		to.V[dim], to.Set[dim] = b, true
	}
	t := &Trajectory{Start: start, Length: length}
	switch preset {
	case WalkBuild:
		setDim(dimEnergy, e0, math.Min(0.92, math.Max(e0+0.30, 0.75)))
	case WalkWindDown:
		setDim(dimEnergy, e0, math.Max(0.20, math.Min(e0-0.30, 0.40)))
	case WalkArc:
		peak := Point{}
		peak.V[dimEnergy], peak.Set[dimEnergy] = math.Min(0.92, math.Max(e0+0.30, 0.85)), true
		setDim(dimEnergy, e0, math.Max(0.20, math.Min(e0, 0.40)))
		t.Points = []Waypoint{{At: 0, Point: from}, {At: 0.6, Point: peak}, {At: 1, Point: to}}
		return t, nil
	default:
		dim, ok := walkMoodDim[preset]
		if !ok {
			return nil, ErrUnknownWalk
		}
		m0 := 0.5
		if o.Set[dim] {
			m0 = o.V[dim]
		}
		setDim(dim, m0, math.Max(m0, moodGoal))
		switch preset {
		case WalkChill, WalkMelancholy:
			setDim(dimEnergy, e0, math.Max(0.20, math.Min(e0, 0.40)))
		case WalkParty, WalkIntense:
			setDim(dimEnergy, e0, math.Min(0.92, math.Max(e0, 0.75)))
		}
	}
	t.Points = []Waypoint{{At: 0, Point: from}, {At: 1, Point: to}}
	return t, nil
}

// At returns the target Point for set step `step`, interpolating linearly between waypoints.
func (t *Trajectory) At(step int) Point {
	if len(t.Points) == 0 {
		return Point{}
	}
	progress := clamp01(float64(step-t.Start) / float64(max(1, t.Length)))
	if progress <= t.Points[0].At {
		return t.Points[0].Point
	}
	for i := 1; i < len(t.Points); i++ {
		a, b := t.Points[i-1], t.Points[i]
		if progress > b.At {
			continue
		}
		f := 0.0
		if b.At > a.At {
			f = (progress - a.At) / (b.At - a.At)
		}
		var p Point
		for d := range numDims {
			if a.Point.Set[d] && b.Point.Set[d] {
				p.V[d], p.Set[d] = a.Point.V[d]+f*(b.Point.V[d]-a.Point.V[d]), true
			}
		}
		return p
	}
	return t.Points[len(t.Points)-1].Point
}

// point places the song in mood/energy space (mood dimensions only when it has mood data).
func (a *Analysis) point() Point {
	var p Point
	p.V[dimEnergy], p.Set[dimEnergy] = a.trackEnergy(), true
	if m := a.effectiveMood(); m != nil {
		p.V[dimSad], p.V[dimHappy], p.V[dimRelaxed] = m.Sad, m.Happy, m.Relaxed
		p.V[dimAggressive], p.V[dimParty], p.V[dimDanceable] = m.Aggressive, m.Party, m.Danceable
		for d := dimSad; d < numDims; d++ {
			p.Set[d] = true
		}
	}
	return p
}

// trajectoryFit scores how close a song sits to the step's target: 1 on target, 0 at an RMS distance of 0.30
// or more over the dimensions both have. A song without mood data, when the target names a mood, can match only
// on energy and loses 0.12 so songs with known mood are preferred.
func trajectoryFit(song, target Point) float64 {
	var sum float64
	n, missing := 0, false
	for d := range numDims {
		if !target.Set[d] {
			continue
		}
		if !song.Set[d] {
			missing = true
			continue
		}
		diff := song.V[d] - target.V[d]
		sum += diff * diff
		n++
	}
	fit := 0.5
	if n > 0 {
		fit = clamp01(1 - math.Sqrt(sum/float64(n))/0.30)
	}
	if missing {
		fit -= 0.12
	}
	return fit
}

// trajectoryAlong measures a move from cur to cand along the path's direction for this step
// (prevTarget -> target), over the dimensions all four points have. It returns the signed distance moved along
// that direction and the length of the step the path itself takes; a path length below 1e-3 means the path is
// holding (before its start or after its end) and has no direction.
func trajectoryAlong(cur, cand, prevTarget, target Point) (along, pathStep float64) {
	var dir, move [numDims]float64
	for d := range numDims {
		if !target.Set[d] || !prevTarget.Set[d] || !cur.Set[d] || !cand.Set[d] {
			continue
		}
		dir[d] = target.V[d] - prevTarget.V[d]
		move[d] = cand.V[d] - cur.V[d]
		pathStep += dir[d] * dir[d]
	}
	pathStep = math.Sqrt(pathStep)
	if pathStep < 1e-3 {
		return 0, pathStep
	}
	for d := range numDims {
		along += move[d] * dir[d]
	}
	return along / pathStep, pathStep
}

// trajectoryStepPenalty penalises a move that goes backwards at all along the path (see trajectoryAlong), or
// leaps further ahead than 2.5 path steps plus 0.10. While the path is holding, it returns 0 and trajectoryFit
// alone keeps the set near the target.
func trajectoryStepPenalty(cur, cand, prevTarget, target Point) float64 {
	along, pathStep := trajectoryAlong(cur, cand, prevTarget, target)
	if pathStep < 1e-3 {
		return 0
	}
	pen := 0.0
	if along < 0 {
		pen += 0.12 + 1.6*(-along)
	}
	if limit := 2.5*pathStep + 0.10; along > limit {
		pen += 1.2 * (along - limit)
	}
	return pen
}

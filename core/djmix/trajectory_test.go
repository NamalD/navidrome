package djmix

import (
	"fmt"
	"math/rand/v2"

	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

// walkLibrary builds n compatible songs (similar tempo, nearby keys, varied sound, one artist and album each)
// with random mood and energy, so a set could move in any direction and only the trajectory decides which.
func walkLibrary(n int, seed uint64) map[string]*Analysis {
	r := rand.New(rand.NewPCG(seed, seed+1))
	keys := []Key{cMajor, aMinor, gMajor, {PitchClass: 4, Minor: true, Confidence: "high"}}
	lib := make(map[string]*Analysis, n)
	for i := range n {
		a := songWithEnergy(fmt.Sprintf("s%02d", i), 120+r.Float64()*4-2, 96, keys[r.IntN(len(keys))], r.IntN(8),
			12+r.Float64()*20, -22+r.Float64()*14)
		a.Source.Album = fmt.Sprintf("Album %d", i)
		a.Mood = &Mood{
			Sad: r.Float64() * 0.6, Happy: r.Float64(), Relaxed: r.Float64() * 0.6,
			Aggressive: r.Float64() * 0.4, Party: r.Float64(), Danceable: r.Float64(),
		}
		lib[fmt.Sprintf("id%02d", i)] = a
	}
	return lib
}

var _ = Describe("Mood walk and energy curve trajectories", func() {
	It("builds each preset from the origin's own energy and mood", func() {
		origin := songWithEnergy("o", 120, 96, cMajor, 0, 20, -14)
		origin.Mood = &Mood{Happy: 0.3, Danceable: 0.8}
		e0 := origin.trackEnergy()

		up, err := NewTrajectory(WalkUpbeat, origin, 5, 12)
		Expect(err).ToNot(HaveOccurred())
		Expect(up.At(5).V[dimHappy]).To(BeNumerically("~", 0.3, 1e-9))
		Expect(up.At(11).V[dimHappy]).To(BeNumerically("~", 0.3+0.5*(moodGoal-0.3), 1e-9))
		Expect(up.At(17).V[dimHappy]).To(BeNumerically("~", moodGoal, 1e-9))
		Expect(up.At(40).V[dimHappy]).To(BeNumerically("~", moodGoal, 1e-9)) // holds after the end
		Expect(up.At(0).V[dimHappy]).To(BeNumerically("~", 0.3, 1e-9))       // holds before the start
		Expect(up.At(8).Set[dimEnergy]).To(BeFalse())                        // upbeat leaves energy free

		arc, err := NewTrajectory(WalkArc, origin, 0, 10)
		Expect(err).ToNot(HaveOccurred())
		Expect(arc.At(0).V[dimEnergy]).To(BeNumerically("~", e0, 1e-9))
		Expect(arc.At(6).V[dimEnergy]).To(BeNumerically(">=", 0.85))
		Expect(arc.At(10).V[dimEnergy]).To(BeNumerically("<=", 0.40))

		build, _ := NewTrajectory(WalkBuild, origin, 0, 8)
		Expect(build.At(8).V[dimEnergy]).To(BeNumerically(">", e0))
		down, _ := NewTrajectory(WalkWindDown, origin, 0, 8)
		Expect(down.At(8).V[dimEnergy]).To(BeNumerically("<", e0))

		long, _ := NewTrajectory(WalkChill, origin, 0, 99)
		Expect(long.Length).To(Equal(MaxSetCount))

		_, err = NewTrajectory("sideways", origin, 0, 8)
		Expect(err).To(MatchError(ErrUnknownWalk))
		_, err = NewTrajectory(WalkUpbeat, nil, 0, 8)
		Expect(err).To(MatchError(ErrNotAnalysed))
	})

	It("plans 12 tracks ahead from 80% groovy / 30% upbeat toward upbeat, rising every step without jumps", func() {
		lib := walkLibrary(80, 7)
		origin := songWithEnergy("origin", 120, 96, cMajor, 0, 22, -15)
		origin.Mood = &Mood{Happy: 0.3, Danceable: 0.8, Party: 0.5}
		lib["origin"] = origin

		traj, err := NewTrajectory(WalkUpbeat, origin, 0, 12)
		Expect(err).ToNot(HaveOccurred())
		set, err := PlanSet(lib, SetRequest{Current: "origin", Count: 12, Trajectory: traj}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(12))

		prev := origin.Mood.Happy
		for i, p := range set.Tracks {
			h := lib[p.SongID].Mood.Happy
			Expect(h).To(BeNumerically(">=", prev), "step %d moved back from %.2f to %.2f", i+1, prev, h)
			Expect(h-prev).To(BeNumerically("<=", 0.25), "step %d jumped from %.2f to %.2f", i+1, prev, h)
			prev = h
		}
		Expect(prev).To(BeNumerically(">=", 0.75))
	})

	It("continues a walk across rolling batches from the set step where it began", func() {
		lib := walkLibrary(80, 11)
		origin := songWithEnergy("origin", 120, 96, cMajor, 0, 22, -15)
		origin.Mood = &Mood{Happy: 0.2, Danceable: 0.6}
		lib["origin"] = origin
		traj, _ := NewTrajectory(WalkUpbeat, origin, 3, 10) // walk chosen while the 4th song (step 3) played

		first, err := PlanSet(lib, SetRequest{Current: "origin", Step: 3, Count: 5, Trajectory: traj}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		anchor := first.Tracks[len(first.Tracks)-1].SongID
		exclude := []string{"origin"}
		for _, p := range first.Tracks {
			exclude = append(exclude, p.SongID)
		}
		second, err := PlanSet(lib, SetRequest{Current: anchor, Step: 8, Count: 5, Exclude: exclude, Trajectory: traj}, nil, nil)
		Expect(err).ToNot(HaveOccurred())

		prev := origin.Mood.Happy
		for _, p := range append(first.Tracks, second.Tracks...) {
			h := lib[p.SongID].Mood.Happy
			Expect(h).To(BeNumerically(">=", prev))
			prev = h
		}
		Expect(prev).To(BeNumerically(">=", 0.75))
	})

	It("follows a warm-up -> peak -> cool-down energy arc", func() {
		lib := walkLibrary(90, 3)
		origin := songWithEnergy("origin", 120, 96, cMajor, 0, 18, -18)
		origin.Mood = &Mood{Happy: 0.5, Danceable: 0.5}
		lib["origin"] = origin
		traj, _ := NewTrajectory(WalkArc, origin, 0, 10)

		set, err := PlanSet(lib, SetRequest{Current: "origin", Count: 10, Trajectory: traj}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(10))
		energy := []float64{origin.trackEnergy()}
		for _, p := range set.Tracks {
			energy = append(energy, lib[p.SongID].trackEnergy())
		}
		// Rising to the peak at step 6, falling after it.
		for i := 1; i <= 6; i++ {
			Expect(energy[i]).To(BeNumerically(">=", energy[i-1]-0.02), "warm-up step %d: %v", i, energy)
		}
		for i := 7; i <= 10; i++ {
			Expect(energy[i]).To(BeNumerically("<=", energy[i-1]+0.02), "cool-down step %d: %v", i, energy)
		}
		Expect(energy[6]).To(BeNumerically(">", energy[0]+0.15))
		Expect(energy[10]).To(BeNumerically("<", energy[6]-0.2))
	})

	It("plans up to 16 tracks ahead and caps deeper requests there", func() {
		lib := walkLibrary(60, 5)
		set, err := PlanSet(lib, SetRequest{Current: "id00", Count: 30}, nil, nil)
		Expect(err).ToNot(HaveOccurred())
		Expect(set.Tracks).To(HaveLen(MaxSetCount))
	})

	It("scores fit only on dimensions both points have, preferring songs with known mood", func() {
		target := Point{}
		target.V[dimEnergy], target.Set[dimEnergy] = 0.6, true
		target.V[dimHappy], target.Set[dimHappy] = 0.8, true
		onTarget := target
		energyOnly := Point{}
		energyOnly.V[dimEnergy], energyOnly.Set[dimEnergy] = 0.6, true
		Expect(trajectoryFit(onTarget, target)).To(BeNumerically("~", 1, 1e-9))
		Expect(trajectoryFit(energyOnly, target)).To(BeNumerically("~", 0.88, 1e-9))
	})

	It("penalises moving backwards or leaping ahead, but not holding", func() {
		at := func(v float64) Point {
			p := Point{}
			p.V[dimHappy], p.Set[dimHappy] = v, true
			return p
		}
		prevT, t := at(0.40), at(0.45) // the path moves +0.05 per step
		Expect(trajectoryStepPenalty(at(0.40), at(0.46), prevT, t)).To(BeZero())
		Expect(trajectoryStepPenalty(at(0.40), at(0.30), prevT, t)).To(BeNumerically(">", 0.25))
		Expect(trajectoryStepPenalty(at(0.40), at(0.399), prevT, t)).To(BeNumerically(">=", 0.12)) // any step back
		Expect(trajectoryStepPenalty(at(0.40), at(0.90), prevT, t)).To(BeNumerically(">", 0.3))
		Expect(trajectoryStepPenalty(at(0.40), at(0.30), t, t)).To(BeZero()) // holding: no direction
	})
})

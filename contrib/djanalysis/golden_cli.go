//go:build ignore

// golden_cli evaluates golden DJ regression cases against the live core/djmix planner and real cached analyses.
// Usage: go run ./contrib/djanalysis/golden_cli.go --cache ~/hdd/djanalysis/cache --cases ~/hdd/djanalysis/golden.json
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/navidrome/navidrome/core/djmix"
)

type goldenCase struct {
	ID           string   `json:"id"`
	Kind         string   `json:"kind"`   // "song" or "transition"
	Expect       string   `json:"expect"` // "good" or "bad"
	FromID       string   `json:"fromId"`
	ToID         string   `json:"toId"`
	FromLabel    string   `json:"fromLabel,omitempty"`
	ToLabel      string   `json:"toLabel,omitempty"`
	History      []string `json:"history,omitempty"`
	PreferOverID string   `json:"preferOverId,omitempty"` // optional: expect PreferOverID to rank better than ToID
	MinRank      int      `json:"minRank,omitempty"`      // bad song: rank must be > MinRank (default 5)
	MaxRankPct   float64  `json:"maxRankPct,omitempty"`   // good song: rank/candidates must be <= MaxRankPct (default 0.25)
	ForbidTypes  []string `json:"forbidTypes,omitempty"`  // transition: planned type must not be in this list
	MaxBars      int      `json:"maxBars,omitempty"`      // transition: planned bars must be <= MaxBars
	MinOutFrac   float64  `json:"minOutFrac,omitempty"`   // transition: outStart/duration must be >= MinOutFrac
	Tags         []string `json:"tags,omitempty"`
	Comment      string   `json:"comment,omitempty"`
}

type goldenResult struct {
	ID          string             `json:"id"`
	Kind        string             `json:"kind"`
	Expect      string             `json:"expect"`
	Pair        string             `json:"pair"`
	Passed      bool               `json:"passed"`
	Skipped     bool               `json:"skipped,omitempty"`
	Reason      string             `json:"reason,omitempty"`
	Rank        int                `json:"rank,omitempty"`
	Candidates  int                `json:"candidates,omitempty"`
	RankPct     float64            `json:"rankPct,omitempty"`
	Score       float64            `json:"score,omitempty"`
	Top3        []string           `json:"top3,omitempty"`
	Transition  *djmix.Transition  `json:"transition,omitempty"`
	OutFrac     float64            `json:"outFrac,omitempty"`
}

func songLabel(a *djmix.Analysis, fallback string) string {
	if a == nil {
		return fallback
	}
	if a.Source.Artist != "" && a.Source.Title != "" {
		return a.Source.Artist + " - " + a.Source.Title
	}
	if a.Source.Title != "" {
		return a.Source.Title
	}
	return fallback
}

func loadLibrary(cacheDir string) (map[string]*djmix.Analysis, error) {
	entries, err := os.ReadDir(cacheDir)
	if err != nil {
		return nil, err
	}
	lib := make(map[string]*djmix.Analysis, len(entries))
	for _, ent := range entries {
		if ent.IsDir() || !strings.HasSuffix(ent.Name(), ".json") {
			continue
		}
		id := strings.TrimSuffix(ent.Name(), ".json")
		raw, err := os.ReadFile(filepath.Join(cacheDir, ent.Name()))
		if err != nil {
			continue
		}
		a, err := djmix.ParseAnalysis(raw)
		if err != nil {
			continue
		}
		lib[id] = a
	}
	return lib, nil
}

func evalCase(lib map[string]*djmix.Analysis, c goldenCase, rankCache map[string][]djmix.Plan) goldenResult {
	a, b := lib[c.FromID], lib[c.ToID]
	pair := fmt.Sprintf("%s -> %s", songLabel(a, c.FromLabel), songLabel(b, c.ToLabel))
	res := goldenResult{ID: c.ID, Kind: c.Kind, Expect: c.Expect, Pair: pair}
	if a == nil || b == nil {
		res.Skipped = true
		res.Passed = true
		res.Reason = "missing cached analysis"
		return res
	}

	if c.Kind == "song" {
		cacheKey := c.FromID + "|" + strings.Join(c.History, ",")
		ranked, ok := rankCache[cacheKey]
		if !ok {
			var err error
			ranked, err = djmix.Rank(lib, djmix.Request{Current: c.FromID, Rate: 1, History: c.History})
			if err != nil {
				res.Reason = fmt.Sprintf("Rank error: %v", err)
				return res
			}
			rankCache[cacheKey] = ranked
		}
		res.Candidates = len(ranked)
		for i := 0; i < min(3, len(ranked)); i++ {
			res.Top3 = append(res.Top3, fmt.Sprintf("%s (%.3f)", songLabel(lib[ranked[i].SongID], ranked[i].SongID), ranked[i].Score.Total))
		}
		rankIdx := -1
		prefIdx := -1
		for i, p := range ranked {
			if p.SongID == c.ToID {
				rankIdx = i + 1
				res.Score = p.Score.Total
			}
			if c.PreferOverID != "" && p.SongID == c.PreferOverID {
				prefIdx = i + 1
			}
		}
		if rankIdx < 0 {
			res.Reason = "candidate not in ranked pool"
			return res
		}
		res.Rank = rankIdx
		res.RankPct = float64(rankIdx) / float64(max(1, len(ranked)))

		if c.PreferOverID != "" && prefIdx > 0 {
			if prefIdx < rankIdx {
				res.Passed = true
			} else {
				res.Reason = fmt.Sprintf("preferred rank %d did not beat rejected rank %d", prefIdx, rankIdx)
			}
			return res
		}

		if c.Expect == "bad" {
			minRank := c.MinRank
			if minRank <= 0 {
				minRank = 5
			}
			if rankIdx > minRank {
				res.Passed = true
			} else {
				res.Reason = fmt.Sprintf("bad pick still ranked #%d (want > #%d)", rankIdx, minRank)
			}
			return res
		}

		maxPct := c.MaxRankPct
		if maxPct <= 0 {
			maxPct = 0.25
		}
		if res.RankPct <= maxPct {
			res.Passed = true
		} else {
			res.Reason = fmt.Sprintf("good pick dropped to #%d/%d (%.1f%% > %.0f%%)", rankIdx, len(ranked), res.RankPct*100, maxPct*100)
		}
		return res
	}

	// Transition case.
	plan, err := djmix.PlanTo(lib, djmix.Request{Current: c.FromID, Rate: 1, History: c.History}, c.ToID)
	if err != nil {
		res.Reason = fmt.Sprintf("PlanTo error: %v", err)
		return res
	}
	tr := plan.Transition
	res.Transition = &tr
	res.Score = plan.Score.Total
	if a.Duration > 0 {
		res.OutFrac = tr.OutStart / a.Duration
	}

	var failures []string
	if len(c.ForbidTypes) > 0 && slices.Contains(c.ForbidTypes, tr.Type) {
		failures = append(failures, fmt.Sprintf("planned forbidden type %q", tr.Type))
	}
	if c.MaxBars > 0 && tr.Bars > c.MaxBars {
		failures = append(failures, fmt.Sprintf("planned %d bars (want <= %d)", tr.Bars, c.MaxBars))
	}
	if c.MinOutFrac > 0 && res.OutFrac < c.MinOutFrac {
		failures = append(failures, fmt.Sprintf("exited at %.0f%% (want >= %.0f%%)", res.OutFrac*100, c.MinOutFrac*100))
	}
	if len(failures) == 0 {
		res.Passed = true
	} else {
		res.Reason = strings.Join(failures, "; ")
	}
	return res
}

func main() {
	var cacheDir, casesPath string
	flag.StringVar(&cacheDir, "cache", "", "path to djanalysis cache directory")
	flag.StringVar(&casesPath, "cases", "", "path to golden cases JSON file")
	flag.Parse()

	if cacheDir == "" || casesPath == "" {
		fmt.Fprintln(os.Stderr, "usage: golden_cli --cache DIR --cases FILE")
		os.Exit(2)
	}
	raw, err := os.ReadFile(casesPath)
	if err != nil {
		fmt.Fprintf(os.Stderr, "read cases: %v\n", err)
		os.Exit(1)
	}
	var cases []goldenCase
	if err := json.Unmarshal(raw, &cases); err != nil {
		fmt.Fprintf(os.Stderr, "parse cases: %v\n", err)
		os.Exit(1)
	}
	lib, err := loadLibrary(cacheDir)
	if err != nil {
		fmt.Fprintf(os.Stderr, "load library: %v\n", err)
		os.Exit(1)
	}

	rankCache := map[string][]djmix.Plan{}
	results := make([]goldenResult, 0, len(cases))
	for _, c := range cases {
		results = append(results, evalCase(lib, c, rankCache))
	}
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(results); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

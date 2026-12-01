//go:build ignore

// plan_cli prints exact core/djmix transition plans for local micro-mix testing.
// Usage: go run ./contrib/djanalysis/plan_cli.go --cache ~/hdd/djanalysis/cache --pair A:B [--pair B:C ...] [--types filter,duck,reverb,stem_blend,echo]
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/navidrome/navidrome/core/djmix"
)

type multiFlag []string

func (m *multiFlag) String() string     { return strings.Join(*m, ",") }
func (m *multiFlag) Set(v string) error { *m = append(*m, v); return nil }

func main() {
	var cacheDir, typesStr string
	var pairs multiFlag
	flag.StringVar(&cacheDir, "cache", "", "path to djanalysis cache directory")
	flag.StringVar(&typesStr, "types", "", "optional comma-separated allowlist of transition types")
	flag.Var(&pairs, "pair", "song pair as FROM_ID:TO_ID (repeatable)")
	flag.Parse()

	if cacheDir == "" || len(pairs) == 0 {
		fmt.Fprintln(os.Stderr, "usage: plan_cli --cache DIR --pair A:B [--pair B:C] [--types t1,t2]")
		os.Exit(2)
	}

	var allowed []string
	if typesStr != "" {
		for _, t := range strings.Split(typesStr, ",") {
			if t = strings.TrimSpace(t); t != "" {
				allowed = append(allowed, t)
			}
		}
	}

	// Only load the JSON files referenced by --pair so startup is instant (<10 ms).
	needed := map[string]bool{}
	type spec struct{ from, to string }
	var specs []spec
	for _, raw := range pairs {
		parts := strings.SplitN(raw, ":", 2)
		if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
			fmt.Fprintf(os.Stderr, "invalid --pair %q (want FROM:TO)\n", raw)
			os.Exit(2)
		}
		needed[parts[0]] = true
		needed[parts[1]] = true
		specs = append(specs, spec{from: parts[0], to: parts[1]})
	}

	lib := map[string]*djmix.Analysis{}
	for id := range needed {
		p := filepath.Join(cacheDir, id+".json")
		b, err := os.ReadFile(p)
		if err != nil {
			fmt.Fprintf(os.Stderr, "read %s: %v\n", p, err)
			os.Exit(1)
		}
		a, err := djmix.ParseAnalysis(b)
		if err != nil {
			fmt.Fprintf(os.Stderr, "parse %s: %v\n", p, err)
			os.Exit(1)
		}
		lib[id] = a
	}

	type outItem struct {
		From   string      `json:"from"`
		To     string      `json:"to"`
		FromA  string      `json:"fromLabel"`
		ToA    string      `json:"toLabel"`
		Plan   *djmix.Plan `json:"plan"`
	}

	var out []outItem
	lastTr := ""
	curRate := 1.0
	curSemis := 0
	prevTo := ""
	for _, s := range specs {
		// Carry rate/semitones/lastTransition forward only when pairs chain sequentially (A->B, B->C).
		if s.from != prevTo {
			lastTr = ""
			curRate = 1.0
			curSemis = 0
		}
		plan, err := djmix.PlanTo(lib, djmix.Request{
			Current:        s.from,
			Rate:           curRate,
			Semitones:      curSemis,
			LastTransition: lastTr,
			AllowedTypes:   allowed,
		}, s.to)
		if err != nil {
			fmt.Fprintf(os.Stderr, "PlanTo %s->%s: %v\n", s.from, s.to, err)
			os.Exit(1)
		}
		a, b := lib[s.from], lib[s.to]
		out = append(out, outItem{
			From:  s.from,
			To:    s.to,
			FromA: fmt.Sprintf("%s - %s", a.Source.Artist, a.Source.Title),
			ToA:   fmt.Sprintf("%s - %s", b.Source.Artist, b.Source.Title),
			Plan:  plan,
		})
		lastTr = plan.Transition.Type
		if plan.Transition.ReturnBars > 0 || (plan.Transition.Type != djmix.Blend && plan.Transition.Type != djmix.Filter && plan.Transition.Type != djmix.Duck && plan.Transition.Type != djmix.StemBlend) {
			curRate = 1.0
		} else {
			curRate = plan.Transition.Rate
		}
		curSemis = plan.Transition.Semitones
		prevTo = s.to
	}

	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	if err := enc.Encode(out); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

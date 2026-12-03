// Command nowplaylist builds Navidrome playlists from a Last.fm listening history and the time of day. It runs on
// the desktop, not in the Navidrome image. See README.md.
package main

import (
	"context"
	"flag"
	"fmt"
	"net/http"
	"os"
	"os/signal"
	"time"

	"github.com/NamalD/navidrome/contrib/nowplaylist/lastfm"
	"github.com/NamalD/navidrome/contrib/nowplaylist/listenbrainz"
	"github.com/NamalD/navidrome/contrib/nowplaylist/score"
	"github.com/NamalD/navidrome/contrib/nowplaylist/store"
	"github.com/NamalD/navidrome/contrib/nowplaylist/subsonic"
)

const usage = `usage: nowplaylist <command>

commands:
  sync    copy new Last.fm plays into the local history and compare the count with Last.fm's
  now     rank the library for this moment and replace the songs of the "Now" playlist in Navidrome
          -n        dry run: print the picks, change nothing
          -at TIME  rank for another moment, e.g. 2026-11-28T08:00 (local time)
  discover  pick this week's new albums from Last.fm and ListenBrainz and upload them to Navidrome's Download page
          -n        dry run: print the picks, upload nothing
`

func main() {
	if len(os.Args) < 2 {
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt)
	defer stop()

	var err error
	switch os.Args[1] {
	case "sync":
		err = runSync(ctx)
	case "now":
		err = runNow(ctx, os.Args[2:])
	case "discover":
		err = runDiscover(ctx, os.Args[2:])
	default:
		fmt.Fprint(os.Stderr, usage)
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "nowplaylist:", err)
		os.Exit(1)
	}
}

func runSync(ctx context.Context) error {
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	db, err := store.Open(cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()
	lfm := lastfm.NewClient(cfg.LastfmAPIKey)

	added, err := syncHistory(ctx, lfm, db, cfg.LastfmUser, time.Now(), os.Stderr)
	if err != nil {
		return err
	}
	stored, err := db.Count(ctx)
	if err != nil {
		return err
	}
	fmt.Printf("%d new plays, %d stored in %s\n", added, stored, cfg.DBPath)

	// Last.fm's own total, as a check. It can run a little ahead of the history when plays are scrobbled during
	// the sync, and behind when two plays of one track share a second (stored once).
	total, err := lfm.PlayCount(ctx, cfg.LastfmUser)
	if err != nil {
		return fmt.Errorf("checking the total: %w", err)
	}
	fmt.Printf("Last.fm reports %d scrobbles\n", total)
	return nil
}

func runNow(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("now", flag.ContinueOnError)
	dry := fs.Bool("n", false, "dry run")
	atFlag := fs.String("at", "", "moment to rank for, local time (2006-01-02T15:04)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	at := time.Now()
	if *atFlag != "" {
		t, err := time.ParseInLocation("2006-01-02T15:04", *atFlag, time.Local)
		if err != nil {
			return fmt.Errorf("-at: %w", err)
		}
		at = t
	}

	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := cfg.requireNavidrome(); err != nil {
		return err
	}
	db, err := store.Open(cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()
	return buildNow(ctx, lastfm.NewClient(cfg.LastfmAPIKey),
		subsonic.NewClient(cfg.NavidromeURL, cfg.NavidromeUser, cfg.NavidromePassword), db,
		nowOptions{at: at, dryRun: *dry, out: os.Stdout, log: os.Stderr})
}

func runDiscover(ctx context.Context, args []string) error {
	fs := flag.NewFlagSet("discover", flag.ContinueOnError)
	dry := fs.Bool("n", false, "dry run")
	if err := fs.Parse(args); err != nil {
		return err
	}
	cfg, err := loadConfig()
	if err != nil {
		return err
	}
	if err := cfg.requireNavidrome(); err != nil {
		return err
	}
	if !*dry {
		if err := cfg.requireUploadKey(); err != nil {
			return err
		}
	}
	db, err := store.Open(cfg.DBPath)
	if err != nil {
		return err
	}
	defer db.Close()

	songs, err := subsonic.NewClient(cfg.NavidromeURL, cfg.NavidromeUser, cfg.NavidromePassword).Songs(ctx)
	if err != nil {
		return fmt.Errorf("listing the library: %w", err)
	}
	owned := library{albums: map[string]bool{}, tracks: map[string]bool{}}
	for _, s := range songs {
		owned.albums[score.AlbumKey(s.Artist, s.Album)] = true
		if s.DisplayAlbumArtist != "" {
			owned.albums[score.AlbumKey(s.DisplayAlbumArtist, s.Album)] = true
		}
		for _, ar := range s.AlbumArtists {
			if ar.Name != "" {
				owned.albums[score.AlbumKey(ar.Name, s.Album)] = true
			}
		}
		owned.tracks[score.TrackKey(s.Artist, s.Title)] = true
	}
	upload := uploadSuggestions(&http.Client{Timeout: 30 * time.Second}, cfg.NavidromeURL, cfg.UploadKey)
	return buildDiscover(ctx, lastfm.NewClient(cfg.LastfmAPIKey), listenbrainz.NewClient(), owned, db, upload,
		discoverOptions{at: time.Now(), dryRun: *dry, lbUser: cfg.ListenBrainzUser, out: os.Stdout, log: os.Stderr})
}

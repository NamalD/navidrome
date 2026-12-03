package downloader

import (
	"math"
	"time"

	"github.com/navidrome/navidrome/model"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("Suggestions", func() {
	now := time.Date(2026, 12, 3, 18, 0, 0, 0, time.UTC)

	Describe("Validate", func() {
		It("rejects invalid scores", func() {
			Expect(Suggestions{Albums: []SuggestedAlbum{{Title: "A", Artist: "B", Score: -0.1}}}.Validate()).To(MatchError(ErrInvalidSuggestions))
			Expect(Suggestions{Albums: []SuggestedAlbum{{Title: "A", Artist: "B", Score: math.NaN()}}}.Validate()).To(MatchError(ErrInvalidSuggestions))
			Expect(Suggestions{Albums: []SuggestedAlbum{{Title: "A", Artist: "B", Score: math.Inf(1)}}}.Validate()).To(MatchError(ErrInvalidSuggestions))
			Expect(Suggestions{Albums: []SuggestedAlbum{{Title: "A", Artist: "B", Score: 0.85}}}.Validate()).To(Succeed())
		})
	})

	Describe("AlbumKey", func() {
		It("matches editions, parentheticals, colons, and featuring credits", func() {
			Expect(AlbumKey("The National", "Boxer (Deluxe Edition)")).To(Equal(AlbumKey("National", "Boxer")))
			Expect(AlbumKey("Daft Punk", "Random Access Memories (10th Anniversary Edition)")).
				To(Equal(AlbumKey("Daft Punk", "Random Access Memories")))
			Expect(AlbumKey("Artist", "Album (Part 1) (Deluxe Edition)")).
				To(Equal(AlbumKey("Artist", "Album (Part 1)")))
			Expect(AlbumKey("Artist", "Album: Special Edition")).
				To(Equal(AlbumKey("Artist", "Album")))
			Expect(AlbumKey("Artist", "Album (Explicit)")).
				To(Equal(AlbumKey("Artist", "Album")))
			Expect(AlbumKey("Artist feat. Guest", "Bangarang EP")).
				To(Equal(AlbumKey("Artist", "Bangarang")))
		})
	})

	Describe("FilterAndRankSuggestions", func() {
		It("filters out albums already in the library across editions, participants, and MBZ release group", func() {
			s := Suggestions{
				GeneratedAt: now,
				Albums: []SuggestedAlbum{
					{Title: "3D Country (Deluxe Edition)", Artist: "Geese", Score: 0.9},
					{Title: "Skinty Fia", Artist: "Fontaines D.C.", Score: 0.8},
					{Title: "Untrue", Artist: "Burial", InfoURL: "https://musicbrainz.org/release-group/rg-untrue", Score: 0.7},
					{Title: "Collab Record", Artist: "Artist B", Score: 0.6},
					{Title: "Deleted Album", Artist: "Old Artist", Score: 0.5},
				},
			}
			albums := model.Albums{
				{ID: "1", Name: "3D Country", AlbumArtist: "Geese"},
				{ID: "2", Name: "Untrue (Different Title)", AlbumArtist: "Burial", MbzReleaseGroupID: "RG-UNTRUE"},
				{
					ID:          "3",
					Name:        "Collab Record",
					AlbumArtist: "Artist A",
					Participants: model.Participants{
						model.RoleArtist: {{Artist: model.Artist{Name: "Artist B"}}},
					},
				},
				{ID: "4", Name: "Deleted Album", AlbumArtist: "Old Artist", Missing: true},
			}

			got := FilterAndRankSuggestions(s, albums, nil, now, 15)
			Expect(got.Albums).To(HaveLen(2))
			Expect(got.Albums[0].Title).To(Equal("Skinty Fia"))
			Expect(got.Albums[1].Title).To(Equal("Deleted Album"))
		})

		It("re-orders picks higher when related or same-artist albums are newly added", func() {
			s := Suggestions{
				GeneratedAt: now.Add(-3 * 24 * time.Hour),
				Albums: []SuggestedAlbum{
					{Title: "Top Baseline", Artist: "Artist Alpha", Score: 0.90, Seeds: []string{"Seed Old"}},
					{Title: "Related Pick", Artist: "Artist Beta", Score: 0.65, Seeds: []string{"Fresh Seed"}},
					{Title: "Same Artist Pick", Artist: "Fresh Direct", Score: 0.60},
				},
			}
			// Before adding anything new, base scores decide the order.
			initial := FilterAndRankSuggestions(s, nil, nil, now, 15)
			Expect(initial.Albums[0].Title).To(Equal("Top Baseline"))
			Expect(initial.Albums[1].Title).To(Equal("Related Pick"))
			Expect(initial.Albums[2].Title).To(Equal("Same Artist Pick"))

			// After newly adding an album by Fresh Direct and an album by Fresh Seed (and playing it),
			// those picks rise above the older baseline pick.
			played := now.Add(-2 * time.Hour)
			albums := model.Albums{
				{
					ID:          "old-1",
					Name:        "Older Record",
					AlbumArtist: "Seed Old",
					CreatedAt:   now.Add(-180 * 24 * time.Hour),
				},
				{
					ID:          "new-1",
					Name:        "Brand New Album",
					AlbumArtist: "Fresh Direct",
					CreatedAt:   now.Add(-1 * time.Hour),
					Annotations: model.Annotations{PlayCount: 5, PlayDate: &played, Starred: true},
				},
				{
					ID:          "new-2",
					Name:        "Seed New Album",
					AlbumArtist: "Fresh Seed",
					CreatedAt:   now.Add(-2 * time.Hour),
					Annotations: model.Annotations{PlayCount: 6, PlayDate: &played},
				},
			}
			artists := model.Artists{
				{
					ID:   "ar-seed",
					Name: "Fresh Seed",
					SimilarArtists: model.Artists{
						{Name: "Artist Beta"},
					},
				},
			}

			reordered := FilterAndRankSuggestions(s, albums, artists, now, 15)
			Expect(reordered.Albums).To(HaveLen(3))
			Expect(reordered.Albums[0].Title).To(Equal("Same Artist Pick"))
			Expect(reordered.Albums[1].Title).To(Equal("Related Pick"))
			Expect(reordered.Albums[2].Title).To(Equal("Top Baseline"))
		})

		It("extracts seeds from legacy Reason strings when Score and Seeds are absent", func() {
			s := Suggestions{
				GeneratedAt: now.Add(-3 * 24 * time.Hour),
				Albums: []SuggestedAlbum{
					{Title: "First Legacy", Artist: "Unrelated", Reason: "Similar to Quiet Artist"},
					{Title: "Second Legacy", Artist: "Boosted Band", Reason: "Similar to New Obsession and Someone Else"},
				},
			}
			played := now.Add(-time.Hour)
			albums := model.Albums{
				{
					ID:          "a1",
					Name:        "Just Downloaded",
					AlbumArtist: "New Obsession",
					CreatedAt:   now.Add(-time.Hour),
					Annotations: model.Annotations{PlayCount: 10, PlayDate: &played, Starred: true},
				},
			}
			reordered := FilterAndRankSuggestions(s, albums, nil, now, 15)
			Expect(reordered.Albums).To(HaveLen(2))
			Expect(reordered.Albums[0].Title).To(Equal("Second Legacy"))
		})

		It("backfills up to maxDisplay from deeper candidates when top picks are owned", func() {
			s := Suggestions{
				GeneratedAt: now,
				Albums: []SuggestedAlbum{
					{Title: "Owned 1", Artist: "A1", Score: 0.95},
					{Title: "Keep 1", Artist: "A2", Score: 0.90},
					{Title: "Keep 2", Artist: "A3", Score: 0.80},
					{Title: "Keep 3", Artist: "A4", Score: 0.70},
				},
			}
			albums := model.Albums{{ID: "1", Name: "Owned 1", AlbumArtist: "A1"}}
			got := FilterAndRankSuggestions(s, albums, nil, now, 2)
			Expect(got.Albums).To(HaveLen(2))
			Expect(got.Albums[0].Title).To(Equal("Keep 1"))
			Expect(got.Albums[1].Title).To(Equal("Keep 2"))
		})
	})
})

package listenbrainz

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func testClient(t *testing.T, h http.HandlerFunc) *Client {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	c := NewClient()
	c.BaseURL = srv.URL
	return c
}

func TestRecommendationsIsEmptyBeforeTheModelRuns(t *testing.T) {
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/1/cf/recommendation/user/alice/recording" || r.URL.Query().Get("count") != "50" {
			t.Errorf("unexpected request %s", r.URL)
		}
		w.WriteHeader(http.StatusNoContent)
	})
	recs, err := c.Recommendations(context.Background(), "alice", 50)
	if err != nil || len(recs) != 0 {
		t.Errorf("recs = %v, err = %v", recs, err)
	}
}

func TestRecommendationsAndTheirReleases(t *testing.T) {
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/1/cf/recommendation/user/alice/recording":
			w.Write([]byte(`{"payload":{"count":2,"mbids":[{"recording_mbid":"r1","score":0.08},{"recording_mbid":"r2","score":0.05}]}}`))
		case "/1/metadata/recording/":
			if got := r.URL.Query().Get("recording_mbids"); got != "r1,r2" || r.URL.Query().Get("inc") != "artist release" {
				t.Errorf("metadata query %v", r.URL.Query())
			}
			w.Write([]byte(`{"r1":{"artist":{"name":"Tycho"},"recording":{"name":"Awake"},
				"release":{"name":"Awake","album_artist_name":"Tycho","mbid":"rel1","release_group_mbid":"rg1","caa_release_mbid":"rel1c","year":2014}}}`))
		default:
			t.Errorf("unexpected path %s", r.URL.Path)
		}
	})
	ctx := context.Background()
	recs, err := c.Recommendations(ctx, "alice", 2)
	if err != nil || len(recs) != 2 || recs[0] != (Recommendation{"r1", 0.08}) {
		t.Fatalf("recs = %v, err = %v", recs, err)
	}
	meta, err := c.Recordings(ctx, []string{"r1", "r2"})
	if err != nil {
		t.Fatal(err)
	}
	want := Recording{Artist: "Tycho", Title: "Awake", Release: "Awake", ReleaseArtist: "Tycho", ReleaseMBID: "rel1",
		ReleaseGroupMBID: "rg1", CoverReleaseMBID: "rel1c", Year: 2014}
	if len(meta) != 1 || meta["r1"] != want {
		t.Errorf("meta = %+v", meta)
	}
}

func TestRecordingsAsksInBatches(t *testing.T) {
	var calls int
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) {
		calls++
		if n := len(strings.Split(r.URL.Query().Get("recording_mbids"), ",")); n > metadataBatch {
			t.Errorf("asked for %d at once", n)
		}
		w.Write([]byte(`{}`))
	})
	ids := make([]string, 60)
	for i := range ids {
		ids[i] = "r"
	}
	if _, err := c.Recordings(context.Background(), ids); err != nil {
		t.Fatal(err)
	}
	if calls != 3 {
		t.Errorf("%d requests for 60 recordings", calls)
	}
}

func TestErrorsAreReported(t *testing.T) {
	c := testClient(t, func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) })
	if _, err := c.Recommendations(context.Background(), "alice", 5); err == nil || !strings.Contains(err.Error(), "503") {
		t.Errorf("err = %v", err)
	}
}

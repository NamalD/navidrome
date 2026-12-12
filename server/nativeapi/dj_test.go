package nativeapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/conf/configtest"
	"github.com/navidrome/navidrome/core/auth"
	"github.com/navidrome/navidrome/model"
	"github.com/navidrome/navidrome/server"
	"github.com/navidrome/navidrome/tests"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("DJ analysis endpoints", func() {
	var router http.Handler
	var ds *tests.MockDataStore
	var userToken string
	analysis := `{"schema":1,"bpm":120.5,"key":{"camelot":"8A"},"embedding":[0.1,0.2]}`

	upload := func(method, path, body, key string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		if key != "" {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, req)
		return w
	}
	newRouter := func() {
		router = server.JWTVerifier(New(ds, nil, nil, nil, tests.NewMockLibraryService(), tests.NewMockUserService(), nil, nil, nil, nil, nil, nil))
	}

	BeforeEach(func() {
		DeferCleanup(configtest.SetupConfig())
		conf.Server.SessionTimeout = time.Minute
		conf.Server.EnableSharing = false
		conf.Server.DJ.UploadKey = "s3cret"

		userRepo := tests.CreateMockUserRepo()
		mfRepo := tests.CreateMockMediaFileRepo()
		mfRepo.SetData(model.MediaFiles{{ID: "song-1", Title: "One"}})
		ds = &tests.MockDataStore{MockedUser: userRepo, MockedProperty: &tests.MockedPropertyRepo{}, MockedMediaFile: mfRepo}
		auth.Init(ds)
		user := model.User{ID: "user-1", UserName: "user", NewPassword: "userpass"}
		Expect(userRepo.Put(&user)).To(Succeed())
		var err error
		userToken, err = auth.CreateToken(&user)
		Expect(err).ToNot(HaveOccurred())
		newRouter()
	})

	It("stores an upload and lists its checksum", func() {
		w := upload(http.MethodPut, "/dj/upload/song-1", analysis, "s3cret")
		Expect(w.Code).To(Equal(http.StatusNoContent), w.Body.String())

		w = upload(http.MethodGet, "/dj/upload/", "", "s3cret")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var sums map[string]string
		Expect(json.Unmarshal(w.Body.Bytes(), &sums)).To(Succeed())
		Expect(sums).To(HaveKey("song-1"))
		Expect(sums["song-1"]).To(HaveLen(64))
	})

	It("lists songs' lyrics, from tags first, else fetched, to the upload key only", func() {
		tagged := `[{"lang":"eng","synced":true,"line":[{"start":1000,"value":"First line "},{"start":2000,"value":"Second line"}]},{"lang":"spa","line":[{"value":"Primera"}]}]`
		fetched := `[{"lang":"xxx","line":[{"value":"Fetched words"}]}]`
		ds.MockedMediaFile.(*tests.MockMediaFileRepo).SetData(model.MediaFiles{
			{ID: "tagged", Lyrics: tagged, FetchedLyrics: fetched},
			{ID: "fetched", Lyrics: "[]", FetchedLyrics: fetched},
			{ID: "none", Lyrics: "[]"},
			{ID: "blank", Lyrics: `[{"lang":"eng","line":[{"value":" "}]}]`},
			{ID: "gone", Lyrics: tagged, Missing: true},
		})

		Expect(upload(http.MethodGet, "/dj/upload/lyrics", "", "").Code).To(Equal(http.StatusUnauthorized))
		w := upload(http.MethodGet, "/dj/upload/lyrics", "", "s3cret")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var res map[string]djLyrics
		Expect(json.Unmarshal(w.Body.Bytes(), &res)).To(Succeed())
		Expect(res).To(HaveLen(2))
		Expect(res["tagged"].Text).To(Equal("First line\nSecond line"))
		Expect(res["tagged"].Lang).To(Equal("eng"))
		Expect(res["tagged"].SHA256).To(HaveLen(64))
		Expect(res["fetched"].Text).To(Equal("Fetched words"))
		Expect(res["fetched"].SHA256).ToNot(Equal(res["tagged"].SHA256))
	})

	It("refuses uploads without the key or with a wrong one", func() {
		Expect(upload(http.MethodPut, "/dj/upload/song-1", analysis, "").Code).To(Equal(http.StatusUnauthorized))
		Expect(upload(http.MethodPut, "/dj/upload/song-1", analysis, "wrong").Code).To(Equal(http.StatusUnauthorized))
		Expect(ds.DJAnalysis(nil).Checksums()).To(BeEmpty())
	})

	It("has no upload endpoints when no key is set", func() {
		conf.Server.DJ.UploadKey = ""
		newRouter()
		// An empty key must not match an empty bearer token.
		Expect(upload(http.MethodPut, "/dj/upload/song-1", analysis, "").Code).ToNot(Equal(http.StatusNoContent))
		Expect(ds.DJAnalysis(nil).Checksums()).To(BeEmpty())
	})

	It("rejects unknown songs and documents without a schema", func() {
		Expect(upload(http.MethodPut, "/dj/upload/nope", analysis, "s3cret").Code).To(Equal(http.StatusNotFound))
		Expect(upload(http.MethodPut, "/dj/upload/song-1", `{"bpm":1}`, "s3cret").Code).To(Equal(http.StatusBadRequest))
		Expect(upload(http.MethodPut, "/dj/upload/song-1", `not json`, "s3cret").Code).To(Equal(http.StatusBadRequest))
		big := `{"schema":1,"x":"` + strings.Repeat("a", maxDJAnalysisSize) + `"}`
		Expect(upload(http.MethodPut, "/dj/upload/song-1", big, "s3cret").Code).To(Equal(http.StatusRequestEntityTooLarge))
	})

	It("serves the analysis to a logged-in user without the embedding", func() {
		Expect(upload(http.MethodPut, "/dj/upload/song-1", analysis, "s3cret").Code).To(Equal(http.StatusNoContent))

		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/analysis/song-1", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var doc map[string]any
		Expect(json.Unmarshal(w.Body.Bytes(), &doc)).To(Succeed())
		Expect(doc).To(HaveKeyWithValue("bpm", 120.5))
		Expect(doc).ToNot(HaveKey("embedding"))

		withLyrics := `{"schema":1,"bpm":120.5,"embedding":[0.1],"lyrics_mood":{"valence":-0.4,"embedding":[0.3,0.4]}}`
		Expect(upload(http.MethodPut, "/dj/upload/song-1", withLyrics, "s3cret").Code).To(Equal(http.StatusNoContent))
		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/analysis/song-1", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		doc = nil
		Expect(json.Unmarshal(w.Body.Bytes(), &doc)).To(Succeed())
		Expect(doc).To(HaveKeyWithValue("lyrics_mood", map[string]any{"valence": -0.4}))

		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/analysis/song-1", &bytes.Buffer{}, ""))
		Expect(w.Code).To(Equal(http.StatusUnauthorized))
	})

	It("plans the next song among the ones the user can see", func() {
		mf := ds.MockedMediaFile.(*tests.MockMediaFileRepo)
		mf.SetData(model.MediaFiles{{ID: "song-1", Title: "One"}, {ID: "song-2", Title: "Two"}})
		steady := func(title string, bpm float64) string {
			beat := 60 / bpm
			var beats, downbeats []float64
			for i := range 256 {
				beats = append(beats, 0.5+float64(i)*beat)
				if i%4 == 0 {
					downbeats = append(downbeats, 0.5+float64(i)*beat)
				}
			}
			doc, _ := json.Marshal(map[string]any{
				"schema": 1, "duration": 256*beat + 2, "bpm": bpm, "beats": beats, "downbeats": downbeats,
				"phrases": []int{0, 16, 32, 48}, "key": map[string]any{"pitch_class": 0, "confidence": "high"},
				"embedding": []float64{1, 0.1}, "source": map[string]any{"artist": "A", "title": title},
			})
			return string(doc)
		}
		repo := ds.DJAnalysis(nil)
		Expect(repo.Put("song-1", []byte(steady("One", 124)))).To(Succeed())
		Expect(repo.Put("song-2", []byte(steady("Two", 126)))).To(Succeed())
		// Analysed, but not in the library any more (or not visible to this user).
		Expect(repo.Put("gone", []byte(steady("Gone", 124)))).To(Succeed())

		get := func(query string) *httptest.ResponseRecorder {
			w := httptest.NewRecorder()
			router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/next?"+query, &bytes.Buffer{}, userToken))
			return w
		}
		for range 10 {
			w := get("current=song-1&rate=1")
			Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
			var plan struct {
				SongID     string `json:"songId"`
				Transition struct {
					Type string  `json:"type"`
					Rate float64 `json:"rate"`
				} `json:"transition"`
			}
			Expect(json.Unmarshal(w.Body.Bytes(), &plan)).To(Succeed())
			Expect(plan.SongID).To(Equal("song-2"))
			Expect(plan.Transition.Type).To(Equal("blend"))
			Expect(plan.Transition.Rate).To(BeNumerically("~", 124.0/126, 1e-9))
		}
		Expect(get("current=song-1").Body.String()).ToNot(ContainSubstring(`"explain"`))
		w := get("current=song-1&explain=1")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var explained struct {
			Explain struct {
				How        string `json:"how"`
				Rank       int    `json:"rank"`
				Candidates int    `json:"candidates"`
				Factors    []struct {
					Name string `json:"name"`
				} `json:"factors"`
			} `json:"explain"`
		}
		Expect(json.Unmarshal(w.Body.Bytes(), &explained)).To(Succeed())
		// "gone" is analysed but not in this user's library, so it isn't counted.
		Expect(explained.Explain.How).To(Equal("next"))
		Expect(explained.Explain.Rank).To(Equal(1))
		Expect(explained.Explain.Candidates).To(Equal(1))
		Expect(explained.Explain.Factors).ToNot(BeEmpty())
		Expect(get("current=song-1&exclude=song-2").Code).To(Equal(http.StatusNotFound))
		w = get("current=song-2&next=song-1&explain=1")
		Expect(w.Body.String()).To(ContainSubstring(`"how":"queued"`))
		w = get("current=song-2&next=song-1")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		Expect(w.Body.String()).To(ContainSubstring(`"songId":"song-1"`))
		Expect(get("current=song-1&next=gone").Code).To(Equal(http.StatusNotFound))
		Expect(get("current=nope").Code).To(Equal(http.StatusNotFound))
		Expect(get("").Code).To(Equal(http.StatusBadRequest))
		Expect(get("current=song-1&rate=abc").Code).To(Equal(http.StatusBadRequest))
	})

	It("answers 404 for a song that has not been analysed", func() {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/analysis/song-1", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusNotFound))
	})

	It("plans a multi-track rolling set via /dj/set and sequences tracks via POST /dj/sequence", func() {
		mf := ds.MockedMediaFile.(*tests.MockMediaFileRepo)
		mf.SetData(model.MediaFiles{
			{ID: "s1", Title: "One"},
			{ID: "s2", Title: "Two"},
			{ID: "s3", Title: "Three"},
			{ID: "s4", Title: "Four"},
		})
		steady := func(title string, bpm float64) []byte {
			beat := 60 / bpm
			var beats, downbeats []float64
			for i := range 256 {
				beats = append(beats, 0.5+float64(i)*beat)
				if i%4 == 0 {
					downbeats = append(downbeats, 0.5+float64(i)*beat)
				}
			}
			doc, _ := json.Marshal(map[string]any{
				"schema": 1, "duration": 256*beat + 2, "bpm": bpm, "beats": beats, "downbeats": downbeats,
				"phrases": []int{0, 16, 32, 48}, "key": map[string]any{"pitch_class": 0, "confidence": "high"},
				"embedding": []float64{1, 0.1}, "source": map[string]any{"artist": "Artist " + title, "title": title},
			})
			return doc
		}
		repo := ds.DJAnalysis(nil)
		Expect(repo.Put("s1", steady("One", 120))).To(Succeed())
		Expect(repo.Put("s2", steady("Two", 122))).To(Succeed())
		Expect(repo.Put("s3", steady("Three", 92))).To(Succeed())
		Expect(repo.Put("s4", steady("Four", 94))).To(Succeed())

		// Rolling set lookahead
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/set?current=s1&count=3", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var setResp struct {
			Tracks []struct {
				SongID string `json:"songId"`
			} `json:"tracks"`
		}
		Expect(json.Unmarshal(w.Body.Bytes(), &setResp)).To(Succeed())
		Expect(setResp.Tracks).To(HaveLen(3))

		// Mood walk: a preset steering the set from the song it began on.
		set := func(query string) *httptest.ResponseRecorder {
			w := httptest.NewRecorder()
			router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/set?"+query, &bytes.Buffer{}, userToken))
			return w
		}
		w = set("current=s1&count=3&walk=build&walkOrigin=s1&walkStart=0&walkLength=12")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		Expect(json.Unmarshal(w.Body.Bytes(), &setResp)).To(Succeed())
		Expect(setResp.Tracks).To(HaveLen(3))
		Expect(set("current=s1&count=16&walk=arc").Code).To(Equal(http.StatusOK)) // 16 ahead allowed
		Expect(set("current=s1&count=17").Code).To(Equal(http.StatusBadRequest))
		Expect(set("current=s1&walk=sideways").Code).To(Equal(http.StatusBadRequest))
		Expect(set("current=s1&walk=build&walkLength=1").Code).To(Equal(http.StatusBadRequest))
		Expect(set("current=s1&walk=build&walkLength=17").Code).To(Equal(http.StatusBadRequest))
		Expect(set("current=s1&walk=build&walkStart=-1").Code).To(Equal(http.StatusBadRequest))
		Expect(set("current=s1&walk=build&walkOrigin=song-1").Code).To(Equal(http.StatusNotFound))

		// Smart DJ Order sequence
		body := bytes.NewBufferString(`{"trackIds":["s1","s3","s2","s4"],"currentId":"s1"}`)
		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodPost, "/dj/sequence", body, userToken))
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var seqResp struct {
			TrackIDs []string `json:"trackIds"`
			Plans    []struct {
				From string `json:"from"`
				To   string `json:"to"`
			} `json:"plans"`
		}
		Expect(json.Unmarshal(w.Body.Bytes(), &seqResp)).To(Succeed())
		Expect(seqResp.TrackIDs).To(Equal([]string{"s1", "s2", "s3", "s4"}))
		Expect(seqResp.Plans).To(HaveLen(3))
	})

	It("uploads and serves intro/outro stem clips while rejecting invalid parts", func() {
		conf.Server.DataFolder = conf.NewDir(GinkgoT().TempDir())
		payload := "fLaC-fake-stem-bytes"
		for _, part := range []string{"intro_vocals", "intro_drums", "outro_drums"} {
			w := upload(http.MethodPut, "/dj/upload/song-1/stems/"+part, payload+"-"+part, "s3cret")
			Expect(w.Code).To(Equal(http.StatusNoContent), w.Body.String())
		}

		// Reject invalid stem part names.
		Expect(upload(http.MethodPut, "/dj/upload/song-1/stems/evil", payload, "s3cret").Code).To(Equal(http.StatusBadRequest))
		// Reject unauthorized upload.
		Expect(upload(http.MethodPut, "/dj/upload/song-1/stems/intro_vocals", payload, "wrong").Code).To(Equal(http.StatusUnauthorized))

		// Serve lossless FLAC clips to authenticated user.
		for _, part := range []string{"intro_vocals", "intro_drums", "outro_drums"} {
			w := httptest.NewRecorder()
			router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/stems/song-1/"+part, &bytes.Buffer{}, userToken))
			Expect(w.Code).To(Equal(http.StatusOK))
			Expect(w.Header().Get("Content-Type")).To(Equal("audio/flac"))
			Expect(w.Body.String()).To(Equal(payload + "-" + part))
		}

		// Missing stem returns 404.
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/stems/song-1/outro_inst", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusNotFound))
	})

	It("uses per-user PlayCount and PlayDate from MediaFiles when ranking /dj/next and /dj/set", func() {
		recent := time.Now().Add(-6 * time.Hour)
		mf := ds.MockedMediaFile.(*tests.MockMediaFileRepo)
		mf.SetData(model.MediaFiles{
			{ID: "seed", Title: "Seed", Annotations: model.Annotations{PlayCount: 10}},
			{ID: "heard", Title: "Heard", Annotations: model.Annotations{PlayCount: 6, PlayDate: &recent}},
			{ID: "fresh", Title: "Fresh", Annotations: model.Annotations{PlayCount: 0}},
		})
		makeDoc := func(artist, album, title string) []byte {
			beat := 60.0 / 124.0
			var beats, downbeats []float64
			for i := range 256 {
				beats = append(beats, 0.5+float64(i)*beat)
				if i%4 == 0 {
					downbeats = append(downbeats, 0.5+float64(i)*beat)
				}
			}
			doc, _ := json.Marshal(map[string]any{
				"schema": 1, "duration": 256*beat + 2, "bpm": 124.0, "beats": beats, "downbeats": downbeats,
				"phrases": []int{0, 16, 32, 48}, "key": map[string]any{"pitch_class": 0, "confidence": "high"},
				"embedding": []float64{1, 0.1}, "source": map[string]any{"artist": artist, "album": album, "title": title},
			})
			return doc
		}
		repo := ds.DJAnalysis(nil)
		Expect(repo.Put("seed", makeDoc("Flume", "Skin", "Seed"))).To(Succeed())
		Expect(repo.Put("heard", makeDoc("Artist A", "Album A", "Heard"))).To(Succeed())
		Expect(repo.Put("fresh", makeDoc("Artist B", "Album B", "Fresh"))).To(Succeed())

		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/set?current=seed&count=1", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var resp struct {
			Tracks []struct {
				SongID string `json:"songId"`
				Score  struct {
					Novelty float64 `json:"novelty"`
				} `json:"score"`
			} `json:"tracks"`
		}
		Expect(json.Unmarshal(w.Body.Bytes(), &resp)).To(Succeed())
		Expect(resp.Tracks).To(HaveLen(1))
		// Fresh (PlayCount=0) receives positive novelty boost vs recently played Heard (PlayCount=6, 6h ago).
		if resp.Tracks[0].SongID == "fresh" {
			Expect(resp.Tracks[0].Score.Novelty).To(BeNumerically(">", 0))
		} else {
			Expect(resp.Tracks[0].Score.Novelty).To(BeNumerically("<", 0))
		}
	})

	It("saves and resets user mood overrides and preserves them across desktop re-uploads", func() {
		Expect(upload(http.MethodPut, "/dj/upload/song-1", analysis, "s3cret").Code).To(Equal(http.StatusNoContent))

		// Save user mood correction.
		body := bytes.NewBufferString(`{"sad":0.9,"happy":0.05,"relaxed":0.7,"aggressive":0.0,"party":0.0,"danceable":0.2}`)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodPut, "/dj/analysis/song-1/mood", body, userToken))
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		Expect(w.Body.String()).To(ContainSubstring(`"mood_override"`))
		Expect(w.Body.String()).To(ContainSubstring(`"sad":0.9`))

		// Desktop re-uploads fresh automated analysis: mood_override must survive!
		updatedAnalysis := `{"schema":2,"bpm":120.5,"key":{"camelot":"8A"},"mood":{"sad":0.1,"happy":0.8},"embedding":[0.1,0.2]}`
		Expect(upload(http.MethodPut, "/dj/upload/song-1", updatedAnalysis, "s3cret").Code).To(Equal(http.StatusNoContent))

		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/analysis/song-1", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusOK))
		var doc map[string]any
		Expect(json.Unmarshal(w.Body.Bytes(), &doc)).To(Succeed())
		Expect(doc).To(HaveKey("mood"))
		Expect(doc).To(HaveKey("mood_override"))

		// Reset clears mood_override.
		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodPut, "/dj/analysis/song-1/mood", bytes.NewBufferString(`{"reset":true}`), userToken))
		Expect(w.Code).To(Equal(http.StatusOK))
		Expect(w.Body.String()).ToNot(ContainSubstring(`"mood_override"`))
	})

	It("records rolling DJ mix logs from client telemetry onto disk without exposing a read endpoint", func() {
		dir := GinkgoT().TempDir()
		conf.Server.DataFolder = conf.NewDir(dir)
		postBody := bytes.NewBufferString(`{"kind":"mix_start","sessionId":"sess-1","uiVersion":"0.64.2 (abc)","fromId":"song-1","toId":"song-2","plannedType":"duck","actualType":"duck","warp":{"locked":true,"aMovedMs":4}}`)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodPost, "/dj/log", postBody, userToken))
		Expect(w.Code).To(Equal(http.StatusNoContent))

		outcomeBody := bytes.NewBufferString(`{"kind":"play_outcome","sessionId":"sess-1","fromId":"song-1","toId":"song-2","outcome":"early_skip","playedSec":12.4,"durationSec":200,"autoAdded":true,"activeSession":true}`)
		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodPost, "/dj/log", outcomeBody, userToken))
		Expect(w.Code).To(Equal(http.StatusNoContent))

		overrideBody := bytes.NewBufferString(`{"kind":"queue_override","sessionId":"sess-1","fromId":"song-1","toId":"song-2","replacedById":"song-1","reason":"replaced"}`)
		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodPost, "/dj/log", overrideBody, userToken))
		Expect(w.Code).To(Equal(http.StatusNoContent))

		raw, err := os.ReadFile(filepath.Join(dir, djLogFilename))
		Expect(err).ToNot(HaveOccurred())
		lines := bytes.Split(bytes.TrimSpace(raw), []byte("\n"))
		Expect(lines).To(HaveLen(3))
		var entry map[string]any
		Expect(json.Unmarshal(lines[0], &entry)).To(Succeed())
		Expect(entry).To(HaveKeyWithValue("kind", "mix_start"))
		Expect(entry).To(HaveKeyWithValue("actualType", "duck"))
		Expect(entry).To(HaveKeyWithValue("sessionId", "sess-1"))
		Expect(entry).To(HaveKey("appVersion"))

		var outcome map[string]any
		Expect(json.Unmarshal(lines[1], &outcome)).To(Succeed())
		Expect(outcome).To(HaveKeyWithValue("outcome", "early_skip"))
		Expect(outcome).To(HaveKeyWithValue("autoAdded", true))
		Expect(outcome).To(HaveKeyWithValue("activeSession", true))

		var override map[string]any
		Expect(json.Unmarshal(lines[2], &override)).To(Succeed())
		Expect(override).To(HaveKeyWithValue("kind", "queue_override"))
		Expect(override).To(HaveKeyWithValue("replacedById", "song-1"))
		Expect(override).To(HaveKeyWithValue("reason", "replaced"))

		// Retrieval endpoint should not exist for regular users (upload-key export lives under /dj/upload/logs).
		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/logs", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusNotFound))

		// Upload-key log export streams rotated (.1) then current log lines in chronological order.
		Expect(os.WriteFile(filepath.Join(dir, djLogFilename+".1"), []byte(`{"kind":"mix_start","sessionId":"sess-0"}`+"\n"), 0o640)).To(Succeed())
		Expect(upload(http.MethodGet, "/dj/upload/logs", "", "").Code).To(Equal(http.StatusUnauthorized))
		Expect(upload(http.MethodGet, "/dj/upload/logs", "", "wrong").Code).To(Equal(http.StatusUnauthorized))
		w = upload(http.MethodGet, "/dj/upload/logs", "", "s3cret")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		Expect(w.Header().Get("Content-Type")).To(Equal("application/x-ndjson"))
		exportLines := bytes.Split(bytes.TrimSpace(w.Body.Bytes()), []byte("\n"))
		Expect(exportLines).To(HaveLen(4))
		Expect(string(exportLines[0])).To(ContainSubstring(`"sessionId":"sess-0"`))
		Expect(string(exportLines[3])).To(ContainSubstring(`"kind":"queue_override"`))
	})

	It("exports DJ feedback via upload key only", func() {
		fb := model.DJFeedback{FromID: "song-1", ToID: "song-2", Target: model.DJFeedbackTargetSong, Rating: -1, Comment: "off vibe"}
		Expect(ds.DJFeedback(nil).Add(&fb)).To(Succeed())

		Expect(upload(http.MethodGet, "/dj/upload/feedback", "", "").Code).To(Equal(http.StatusUnauthorized))
		Expect(upload(http.MethodGet, "/dj/upload/feedback", "", "wrong").Code).To(Equal(http.StatusUnauthorized))

		w := upload(http.MethodGet, "/dj/upload/feedback", "", "s3cret")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		Expect(w.Header().Get("Content-Type")).To(Equal("application/x-ndjson"))
		Expect(w.Body.String()).To(ContainSubstring(`"comment":"off vibe"`))
	})

	It("stores worker status via upload key and exposes coverage + status to admins only", func() {
		admin := model.User{ID: "admin-1", UserName: "admin", NewPassword: "adminpass", IsAdmin: true}
		Expect(ds.MockedUser.Put(&admin)).To(Succeed())
		adminToken, err := auth.CreateToken(&admin)
		Expect(err).ToNot(HaveOccurred())

		mf := ds.MockedMediaFile.(*tests.MockMediaFileRepo)
		mf.SetData(model.MediaFiles{{ID: "song-1", Title: "One"}, {ID: "song-2", Title: "Two"}})
		mf.SetCountAll(2)
		Expect(upload(http.MethodPut, "/dj/upload/song-1", analysis, "s3cret").Code).To(Equal(http.StatusNoContent))

		// Rejects invalid status uploads and missing keys.
		Expect(upload(http.MethodPut, "/dj/upload/status", `{"state":"running"}`, "").Code).To(Equal(http.StatusUnauthorized))
		Expect(upload(http.MethodPut, "/dj/upload/status", `{"state":""}`, "s3cret").Code).To(Equal(http.StatusBadRequest))

		statusPayload := `{"state":"paused_game","game":"game.exe","pending":1,"nextRunAt":"2026-12-02T00:31:34Z"}`
		Expect(upload(http.MethodPut, "/dj/upload/status", statusPayload, "s3cret").Code).To(Equal(http.StatusNoContent))

		// Non-admin is forbidden.
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/status", &bytes.Buffer{}, userToken))
		Expect(w.Code).To(Equal(http.StatusForbidden))

		// Admin receives coverage counts plus stored worker status.
		w = httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/status", &bytes.Buffer{}, adminToken))
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())

		var got struct {
			TotalSongs    int64          `json:"totalSongs"`
			AnalysedSongs int64          `json:"analysedSongs"`
			PendingSongs  int64          `json:"pendingSongs"`
			Worker        map[string]any `json:"worker"`
		}
		Expect(json.Unmarshal(w.Body.Bytes(), &got)).To(Succeed())
		Expect(got.TotalSongs).To(Equal(int64(2)))
		Expect(got.AnalysedSongs).To(Equal(int64(1)))
		Expect(got.PendingSongs).To(Equal(int64(1)))
		Expect(got.Worker).To(HaveKeyWithValue("state", "paused_game"))
		Expect(got.Worker).To(HaveKeyWithValue("game", "game.exe"))
		Expect(got.Worker).To(HaveKeyWithValue("nextRunAt", "2026-12-02T00:31:34Z"))
	})

	It("reports stored stem clip sizes via GET /dj/upload/stems", func() {
		dir := GinkgoT().TempDir()
		conf.Server.DataFolder = conf.NewDir(dir)

		mf := ds.MockedMediaFile.(*tests.MockMediaFileRepo)
		mf.SetData(model.MediaFiles{{ID: "song-1", Title: "One"}})

		Expect(upload(http.MethodGet, "/dj/upload/stems", "", "").Code).To(Equal(http.StatusUnauthorized))
		w := upload(http.MethodGet, "/dj/upload/stems", "", "s3cret")
		Expect(w.Code).To(Equal(http.StatusOK))
		Expect(w.Body.String()).To(MatchJSON(`{}`))

		Expect(upload(http.MethodPut, "/dj/upload/song-1/stems/intro_vocals", "fLaC12345", "s3cret").Code).To(Equal(http.StatusNoContent))
		Expect(upload(http.MethodPut, "/dj/upload/song-1/stems/outro_inst", "fLaC1234567890", "s3cret").Code).To(Equal(http.StatusNoContent))

		w = upload(http.MethodGet, "/dj/upload/stems", "", "s3cret")
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var manifest map[string]map[string]int64
		Expect(json.Unmarshal(w.Body.Bytes(), &manifest)).To(Succeed())
		Expect(manifest).To(Equal(map[string]map[string]int64{
			"song-1": {
				"intro_vocals": 9,
				"outro_inst":   14,
			},
		}))
	})
})

package nativeapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"time"

	"github.com/navidrome/navidrome/conf"
	"github.com/navidrome/navidrome/conf/configtest"
	"github.com/navidrome/navidrome/consts"
	"github.com/navidrome/navidrome/core/auth"
	"github.com/navidrome/navidrome/model"
	"github.com/navidrome/navidrome/server"
	"github.com/navidrome/navidrome/tests"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("DJ feedback endpoints", func() {
	var router http.Handler
	var ds *tests.MockDataStore
	var userToken string

	send := func(method, path, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(method, path, bytes.NewBufferString(body), userToken))
		return w
	}

	BeforeEach(func() {
		DeferCleanup(configtest.SetupConfig())
		conf.Server.SessionTimeout = time.Minute
		conf.Server.EnableSharing = false

		userRepo := tests.CreateMockUserRepo()
		mfRepo := tests.CreateMockMediaFileRepo()
		mfRepo.SetData(model.MediaFiles{{ID: "song-1", Title: "One"}, {ID: "song-2", Title: "Two"}})
		ds = &tests.MockDataStore{MockedUser: userRepo, MockedProperty: &tests.MockedPropertyRepo{}, MockedMediaFile: mfRepo}
		auth.Init(ds)
		user := model.User{ID: "user-1", UserName: "user", NewPassword: "userpass"}
		Expect(userRepo.Put(&user)).To(Succeed())
		var err error
		userToken, err = auth.CreateToken(&user)
		Expect(err).ToNot(HaveOccurred())
		router = server.JWTVerifier(New(ds, nil, nil, nil, tests.NewMockLibraryService(), tests.NewMockUserService(), nil, nil, nil, nil, nil, nil))

		doc := func(title string, bpm float64, pitch int) []byte {
			b, _ := json.Marshal(map[string]any{
				"schema": 2, "duration": 200, "bpm": bpm,
				"key":             map[string]any{"pitch_class": pitch, "minor": true, "confidence": "high"},
				"bar_vocal_ratio": []float64{0.1, 0.2, 0.9, 0.8},
				"mood":            map[string]any{"happy": 0.7, "party": 0.6},
				"embedding":       []float64{1, 0}, "source": map[string]any{"artist": "A", "title": title},
			})
			return b
		}
		Expect(ds.DJAnalysis(nil).Put("song-1", doc("One", 124, 9))).To(Succeed())
		Expect(ds.DJAnalysis(nil).Put("song-2", doc("Two", 126, 4))).To(Succeed())
	})

	It("stores a thumb with both songs' features and the player's snapshot, then takes a comment", func() {
		w := send(http.MethodPost, "/dj/feedback", `{"fromId":"song-1","toId":"song-2","target":"transition","rating":-1,
			"client":{"plan":{"transition":{"type":"blend","bars":16}},"mix":{"actualType":"blend"},"ratedDuring":"mix"}}`)
		Expect(w.Code).To(Equal(http.StatusCreated), w.Body.String())
		var created model.DJFeedback
		Expect(json.Unmarshal(w.Body.Bytes(), &created)).To(Succeed())
		Expect(created.ID).ToNot(BeEmpty())
		Expect(created.Rating).To(Equal(-1))
		Expect(created.AppVersion).To(Equal(consts.Version))

		var ctx map[string]any
		Expect(json.Unmarshal(created.Context, &ctx)).To(Succeed())
		Expect(ctx).To(HaveKey("from"))
		Expect(ctx["from"]).To(HaveKeyWithValue("label", "A - One"))
		Expect(ctx["from"]).To(HaveKeyWithValue("key", "8A"))
		Expect(ctx["to"]).To(HaveKeyWithValue("bpm", 126.0))
		Expect(ctx).To(HaveKeyWithValue("keyCompatibility", BeNumerically(">", 0)))
		Expect(ctx["client"]).To(HaveKeyWithValue("ratedDuring", "mix"))

		w = send(http.MethodPut, "/dj/feedback/"+created.ID, `{"rating":-1,"comment":"  bass clashed  ","tags":["Clashed","clashed",""]}`)
		Expect(w.Code).To(Equal(http.StatusOK), w.Body.String())
		var updated model.DJFeedback
		Expect(json.Unmarshal(w.Body.Bytes(), &updated)).To(Succeed())
		Expect(updated.Comment).To(Equal("bass clashed"))
		Expect(updated.Tags).To(Equal([]string{"clashed"}))

		w = send(http.MethodGet, "/dj/feedback", "")
		Expect(w.Code).To(Equal(http.StatusOK))
		Expect(w.Header().Get("Content-Type")).To(Equal("application/x-ndjson"))
		lines := strings.Split(strings.TrimSpace(w.Body.String()), "\n")
		Expect(lines).To(HaveLen(1))
		Expect(lines[0]).To(ContainSubstring(`"comment":"bass clashed"`))
		Expect(lines[0]).To(ContainSubstring(`"appVersion":"` + consts.Version + `"`))
	})

	It("stores a rating on a song that has no analysis, without features", func() {
		mf := ds.MockedMediaFile.(*tests.MockMediaFileRepo)
		mf.SetData(model.MediaFiles{{ID: "song-1"}, {ID: "song-3"}})
		w := send(http.MethodPost, "/dj/feedback", `{"fromId":"song-1","toId":"song-3","target":"song","rating":1}`)
		Expect(w.Code).To(Equal(http.StatusCreated), w.Body.String())
		Expect(w.Body.String()).ToNot(ContainSubstring(`"to":`))
	})

	It("rejects bad ratings, targets, unknown songs and unknown ids", func() {
		Expect(send(http.MethodPost, "/dj/feedback", `{"fromId":"song-1","toId":"song-2","target":"song","rating":0}`).Code).To(Equal(http.StatusBadRequest))
		Expect(send(http.MethodPost, "/dj/feedback", `{"fromId":"song-1","toId":"song-2","target":"vibe","rating":1}`).Code).To(Equal(http.StatusBadRequest))
		Expect(send(http.MethodPost, "/dj/feedback", `{"fromId":"song-1","target":"song","rating":1}`).Code).To(Equal(http.StatusBadRequest))
		Expect(send(http.MethodPost, "/dj/feedback", `{"fromId":"song-1","toId":"nope","target":"song","rating":1}`).Code).To(Equal(http.StatusNotFound))
		long := `{"rating":1,"comment":"` + strings.Repeat("a", djFeedbackMaxComment+1) + `"}`
		Expect(send(http.MethodPut, "/dj/feedback/fb-1", long).Code).To(Equal(http.StatusBadRequest))
		Expect(send(http.MethodPut, "/dj/feedback/missing", `{"rating":1}`).Code).To(Equal(http.StatusNotFound))
	})

	It("needs a logged-in user", func() {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, createAuthenticatedRequest(http.MethodGet, "/dj/feedback", &bytes.Buffer{}, ""))
		Expect(w.Code).To(Equal(http.StatusUnauthorized))
	})
})

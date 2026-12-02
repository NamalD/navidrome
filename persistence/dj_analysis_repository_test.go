package persistence

import (
	"context"

	sq "github.com/Masterminds/squirrel"
	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model"
	"github.com/navidrome/navidrome/model/request"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("DJAnalysisRepository", func() {
	var repo model.DJAnalysisRepository
	var mr model.MediaFileRepository

	BeforeEach(func() {
		ctx := request.WithUser(log.NewContext(context.TODO()), model.User{ID: "userid", IsAdmin: true})
		repo = NewDJAnalysisRepository(ctx, GetDBXBuilder())
		mr = NewMediaFileRepository(ctx, GetDBXBuilder())
		s := mf(model.MediaFile{ID: "dj-1", Title: "One"})
		s.LibraryID = 1
		Expect(mr.Put(&s)).To(Succeed())
		DeferCleanup(func() { _ = mr.Delete(s.ID) })
	})

	It("stores, replaces and lists analyses", func() {
		Expect(repo.Put("dj-1", []byte(`{"schema":1,"bpm":120}`))).To(Succeed())
		first, err := repo.Get("dj-1")
		Expect(err).ToNot(HaveOccurred())
		Expect(first.Analysis).To(Equal(`{"schema":1,"bpm":120}`))

		Expect(repo.Put("dj-1", []byte(`{"schema":1,"bpm":121}`))).To(Succeed())
		second, err := repo.Get("dj-1")
		Expect(err).ToNot(HaveOccurred())
		Expect(second.Analysis).To(ContainSubstring("121"))
		Expect(second.Checksum).ToNot(Equal(first.Checksum))

		sums, err := repo.Checksums()
		Expect(err).ToNot(HaveOccurred())
		Expect(sums).To(HaveKeyWithValue("dj-1", second.Checksum))
		all, err := repo.GetAll()
		Expect(err).ToNot(HaveOccurred())
		Expect(all).To(ContainElement(HaveField("MediaFileID", "dj-1")))
	})

	It("reports a song without analysis as not found", func() {
		_, err := repo.Get("dj-none")
		Expect(err).To(MatchError(model.ErrNotFound))
	})

	It("exposes DJAnalysed on MediaFile and DJAnalysedCount on Album", func() {
		ctx := request.WithUser(log.NewContext(context.TODO()), model.User{ID: "userid", IsAdmin: true})
		ar := NewAlbumRepository(ctx, GetDBXBuilder())

		alb := model.Album{ID: "dj-alb-1", Name: "DJ Album", LibraryID: 1, SongCount: 2}
		Expect(ar.Put(&alb)).To(Succeed())

		s1 := mf(model.MediaFile{ID: "dj-a1", Title: "Track 1", AlbumID: alb.ID})
		s1.LibraryID = 1
		s2 := mf(model.MediaFile{ID: "dj-a2", Title: "Track 2", AlbumID: alb.ID})
		s2.LibraryID = 1
		Expect(mr.Put(&s1)).To(Succeed())
		Expect(mr.Put(&s2)).To(Succeed())
		DeferCleanup(func() {
			_ = mr.Delete(s1.ID)
			_ = mr.Delete(s2.ID)
			_, _ = ar.(*albumRepository).executeSQL(sq.Delete("album").Where(sq.Eq{"id": alb.ID}))
		})

		got1, err := mr.Get(s1.ID)
		Expect(err).ToNot(HaveOccurred())
		Expect(got1.DJAnalysed).To(BeFalse())

		gotAlb, err := ar.Get(alb.ID)
		Expect(err).ToNot(HaveOccurred())
		Expect(gotAlb.DJAnalysedCount).To(Equal(0))

		Expect(repo.Put(s1.ID, []byte(`{"schema":2,"bpm":124}`))).To(Succeed())

		got1, err = mr.Get(s1.ID)
		Expect(err).ToNot(HaveOccurred())
		Expect(got1.DJAnalysed).To(BeTrue())
		got2, err := mr.Get(s2.ID)
		Expect(err).ToNot(HaveOccurred())
		Expect(got2.DJAnalysed).To(BeFalse())

		gotAlb, err = ar.Get(alb.ID)
		Expect(err).ToNot(HaveOccurred())
		Expect(gotAlb.DJAnalysedCount).To(Equal(1))
	})
})

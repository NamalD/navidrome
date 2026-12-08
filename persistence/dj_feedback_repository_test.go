package persistence

import (
	"context"
	"encoding/json"

	"github.com/navidrome/navidrome/log"
	"github.com/navidrome/navidrome/model"
	"github.com/navidrome/navidrome/model/request"
	. "github.com/onsi/ginkgo/v2"
	. "github.com/onsi/gomega"
)

var _ = Describe("DJFeedbackRepository", func() {
	repoFor := func(userID string) model.DJFeedbackRepository {
		ctx := request.WithUser(log.NewContext(context.TODO()), model.User{ID: userID})
		return NewDJFeedbackRepository(ctx, GetDBXBuilder())
	}

	It("stores ratings per user, updates only the owner's, and lists them oldest first", func() {
		mine := repoFor("fb-user-1")
		theirs := repoFor("fb-user-2")

		first := model.DJFeedback{FromID: "a", ToID: "b", Target: model.DJFeedbackTargetSong, Rating: 1,
			AppVersion: "0.64.2 (abc1234)", Context: json.RawMessage(`{"from":{"bpm":120}}`)}
		Expect(mine.Add(&first)).To(Succeed())
		Expect(first.ID).ToNot(BeEmpty())
		Expect(first.UserID).To(Equal("fb-user-1"))
		second := model.DJFeedback{FromID: "b", ToID: "c", Target: model.DJFeedbackTargetTransition, Rating: -1}
		Expect(mine.Add(&second)).To(Succeed())

		_, err := theirs.Update(first.ID, -1, "not mine", nil)
		Expect(err).To(MatchError(model.ErrNotFound))

		updated, err := mine.Update(first.ID, -1, "wrong vibe", []string{"wrong vibe"})
		Expect(err).ToNot(HaveOccurred())
		Expect(updated.Rating).To(Equal(-1))
		Expect(updated.Comment).To(Equal("wrong vibe"))
		Expect(updated.Tags).To(Equal([]string{"wrong vibe"}))
		Expect(updated.AppVersion).To(Equal("0.64.2 (abc1234)"))
		Expect(string(updated.Context)).To(MatchJSON(`{"from":{"bpm":120}}`))

		all, err := mine.GetAll()
		Expect(err).ToNot(HaveOccurred())
		Expect(all).To(HaveLen(2))
		Expect(all[0].ID).To(Equal(first.ID))
		Expect(all[0].AppVersion).To(Equal("0.64.2 (abc1234)"))
		Expect(all[1].AppVersion).To(BeEmpty())
		Expect(all[1].Tags).To(Equal([]string{}))
		Expect(string(all[1].Context)).To(Equal("{}"))

		Expect(theirs.GetAll()).To(BeEmpty())

		third := model.DJFeedback{FromID: "c", ToID: "d", Target: model.DJFeedbackTargetSong, Rating: 1}
		Expect(theirs.Add(&third)).To(Succeed())

		allUsers, err := mine.GetAllUsers()
		Expect(err).ToNot(HaveOccurred())
		Expect(allUsers).To(HaveLen(3))
		Expect(allUsers[0].ID).To(Equal(first.ID))
		Expect(allUsers[2].ID).To(Equal(third.ID))
	})
})

package persistence

import (
	"context"
	"encoding/json"
	"time"

	. "github.com/Masterminds/squirrel"
	"github.com/navidrome/navidrome/db"
	"github.com/navidrome/navidrome/model"
	"github.com/navidrome/navidrome/model/id"
	"github.com/pocketbase/dbx"
)

const dbDJFeedbackTable = db.DJFeedbackTable

type djFeedbackRepository struct {
	sqlRepository
}

func NewDJFeedbackRepository(ctx context.Context, db dbx.Builder) model.DJFeedbackRepository {
	r := &djFeedbackRepository{}
	r.ctx = ctx
	r.db = db
	r.tableName = dbDJFeedbackTable
	return r
}

type djFeedbackRow struct {
	ID        string    `db:"id"`
	UserID    string    `db:"user_id"`
	FromID    string    `db:"from_id"`
	ToID      string    `db:"to_id"`
	Target    string    `db:"target"`
	Rating    int       `db:"rating"`
	Comment   string    `db:"comment"`
	Tags       string    `db:"tags"`
	Context    string    `db:"context"`
	AppVersion string    `db:"app_version"`
	CreatedAt  time.Time `db:"created_at"`
	UpdatedAt  time.Time `db:"updated_at"`
}

func (row djFeedbackRow) toModel() model.DJFeedback {
	f := model.DJFeedback{
		ID: row.ID, UserID: row.UserID, FromID: row.FromID, ToID: row.ToID, Target: row.Target,
		Rating: row.Rating, Comment: row.Comment, AppVersion: row.AppVersion,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
		Tags: []string{},
	}
	_ = json.Unmarshal([]byte(row.Tags), &f.Tags)
	if f.Tags == nil {
		f.Tags = []string{}
	}
	if json.Valid([]byte(row.Context)) {
		f.Context = json.RawMessage(row.Context)
	} else {
		f.Context = json.RawMessage("{}")
	}
	return f
}

func marshalDJFeedbackTags(tags []string) string {
	if tags == nil {
		tags = []string{}
	}
	b, _ := json.Marshal(tags)
	return string(b)
}

func (r *djFeedbackRepository) Add(f *model.DJFeedback) error {
	now := time.Now()
	f.ID = id.NewRandom()
	f.UserID = loggedUser(r.ctx).ID
	f.CreatedAt, f.UpdatedAt = now, now
	if len(f.Context) == 0 || !json.Valid(f.Context) {
		f.Context = json.RawMessage("{}")
	}
	if f.Tags == nil {
		f.Tags = []string{}
	}
	insert := Insert(r.tableName).
		Columns("id", "user_id", "from_id", "to_id", "target", "rating", "comment", "tags", "context", "app_version", "created_at", "updated_at").
		Values(f.ID, f.UserID, f.FromID, f.ToID, f.Target, f.Rating, f.Comment, marshalDJFeedbackTags(f.Tags), string(f.Context), f.AppVersion, now, now)
	_, err := r.executeSQL(insert)
	return err
}

func (r *djFeedbackRepository) Update(feedbackID string, rating int, comment string, tags []string) (*model.DJFeedback, error) {
	where := And{Eq{"id": feedbackID}, Eq{"user_id": loggedUser(r.ctx).ID}}
	n, err := r.executeSQL(Update(r.tableName).
		Set("rating", rating).
		Set("comment", comment).
		Set("tags", marshalDJFeedbackTags(tags)).
		Set("updated_at", time.Now()).
		Where(where))
	if err != nil {
		return nil, err
	}
	if n == 0 {
		return nil, model.ErrNotFound
	}
	var row djFeedbackRow
	if err := r.queryOne(Select("*").From(r.tableName).Where(where), &row); err != nil {
		return nil, err
	}
	f := row.toModel()
	return &f, nil
}

func (r *djFeedbackRepository) GetAll() ([]model.DJFeedback, error) {
	var rows []djFeedbackRow
	sel := Select("*").From(r.tableName).Where(Eq{"user_id": loggedUser(r.ctx).ID}).OrderBy("created_at", "id")
	if err := r.queryAll(sel, &rows); err != nil {
		return nil, err
	}
	out := make([]model.DJFeedback, len(rows))
	for i, row := range rows {
		out[i] = row.toModel()
	}
	return out, nil
}

func (r *djFeedbackRepository) GetAllUsers() ([]model.DJFeedback, error) {
	var rows []djFeedbackRow
	sel := Select("*").From(r.tableName).OrderBy("created_at", "id")
	if err := r.queryAll(sel, &rows); err != nil {
		return nil, err
	}
	out := make([]model.DJFeedback, len(rows))
	for i, row := range rows {
		out[i] = row.toModel()
	}
	return out, nil
}

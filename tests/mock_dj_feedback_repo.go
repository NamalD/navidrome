package tests

import (
	"encoding/json"
	"strconv"
	"sync"
	"time"

	"github.com/navidrome/navidrome/model"
)

// MockDJFeedbackRepo keeps DJ feedback in memory. It doesn't separate users: every row belongs to the caller.
type MockDJFeedbackRepo struct {
	mu   sync.Mutex
	Data []model.DJFeedback
	Err  error
}

func (m *MockDJFeedbackRepo) Add(f *model.DJFeedback) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.Err != nil {
		return m.Err
	}
	now := time.Now()
	f.ID = "fb-" + strconv.Itoa(len(m.Data)+1)
	f.CreatedAt, f.UpdatedAt = now, now
	if len(f.Context) == 0 {
		f.Context = json.RawMessage("{}")
	}
	if f.Tags == nil {
		f.Tags = []string{}
	}
	m.Data = append(m.Data, *f)
	return nil
}

func (m *MockDJFeedbackRepo) Update(id string, rating int, comment string, tags []string) (*model.DJFeedback, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.Err != nil {
		return nil, m.Err
	}
	for i := range m.Data {
		if m.Data[i].ID == id {
			if tags == nil {
				tags = []string{}
			}
			m.Data[i].Rating, m.Data[i].Comment, m.Data[i].Tags = rating, comment, tags
			m.Data[i].UpdatedAt = time.Now()
			f := m.Data[i]
			return &f, nil
		}
	}
	return nil, model.ErrNotFound
}

func (m *MockDJFeedbackRepo) GetAll() ([]model.DJFeedback, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.Err != nil {
		return nil, m.Err
	}
	return append([]model.DJFeedback(nil), m.Data...), nil
}

func (m *MockDJFeedbackRepo) GetAllUsers() ([]model.DJFeedback, error) {
	return m.GetAll()
}

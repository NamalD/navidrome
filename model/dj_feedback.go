package model

import (
	"encoding/json"
	"time"
)

// DJFeedback targets: what a rating is about.
const (
	DJFeedbackTargetSong       = "song"       // the DJ's choice of the next song
	DJFeedbackTargetTransition = "transition" // how the mix from one song into the next sounded
)

// DJFeedback is one listener rating of a DJ mix decision, the move from song FromID into song ToID.
type DJFeedback struct {
	ID        string          `json:"id"`
	UserID    string          `json:"userId"`
	FromID    string          `json:"fromId"`
	ToID      string          `json:"toId"`
	Target    string          `json:"target"` // DJFeedbackTargetSong or DJFeedbackTargetTransition
	Rating    int             `json:"rating"` // 1 thumbs up, -1 thumbs down
	Comment    string          `json:"comment"`
	Tags       []string        `json:"tags"`
	Context    json.RawMessage `json:"context"`              // snapshot of both songs' analysis and the plan when rated
	AppVersion string          `json:"appVersion,omitempty"` // server build version (tag + git sha) when rated
	CreatedAt  time.Time       `json:"createdAt"`
	UpdatedAt  time.Time       `json:"updatedAt"`
}

// DJFeedbackRepository stores DJFeedback. Every call acts for the user in its context: Add stores the row as
// theirs, and Update and GetAll see only their rows.
type DJFeedbackRepository interface {
	// Add stores f as a new rating, setting its ID, UserID and timestamps.
	Add(f *DJFeedback) error
	// Update changes the rating, comment and tags of the user's rating id, returning it; ErrNotFound when the
	// user has no rating with that id.
	Update(id string, rating int, comment string, tags []string) (*DJFeedback, error)
	// GetAll lists the user's ratings, oldest first.
	GetAll() ([]DJFeedback, error)
	// GetAllUsers lists every stored rating across all users, oldest first (for upload-key exports).
	GetAllUsers() ([]DJFeedback, error)
}

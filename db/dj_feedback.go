package db

import (
	"context"
	"database/sql"
	"fmt"
)

// DJFeedbackTable holds the listener's thumbs up/down (and optional comments and tags) on DJ mix decisions: the
// song the DJ picked, and the transition into it. Each row carries a JSON snapshot of both songs' analysis and
// the plan at the time, so the dataset can be analysed (or trained on) without the analyses it came from.
// Rows don't reference media_file, so feedback stays when a song leaves the library.
const DJFeedbackTable = "dj_feedback"

// ensureDJFeedback creates the DJ feedback table. Like ensureDJAnalysis it runs on every startup instead of
// being a migration, so an upstream migration released later can't find the database ahead of it.
func ensureDJFeedback(ctx context.Context, db *sql.DB) error {
	_, err := db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS `+DJFeedbackTable+` (
		id         VARCHAR(255) NOT NULL PRIMARY KEY,
		user_id    VARCHAR(255) NOT NULL,
		from_id    VARCHAR(255) NOT NULL,
		to_id      VARCHAR(255) NOT NULL,
		target     VARCHAR(16)  NOT NULL,
		rating     INTEGER      NOT NULL,
		comment    TEXT         NOT NULL DEFAULT '',
		tags       TEXT         NOT NULL DEFAULT '[]',
		context    TEXT         NOT NULL DEFAULT '{}',
		created_at DATETIME     NOT NULL,
		updated_at DATETIME     NOT NULL
	)`)
	if err != nil {
		return fmt.Errorf("creating %s: %w", DJFeedbackTable, err)
	}
	_, err = db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS dj_feedback_user_created ON `+DJFeedbackTable+`(user_id, created_at)`)
	if err != nil {
		return fmt.Errorf("indexing %s: %w", DJFeedbackTable, err)
	}
	return nil
}

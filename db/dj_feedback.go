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
		id          VARCHAR(255) NOT NULL PRIMARY KEY,
		user_id     VARCHAR(255) NOT NULL,
		from_id     VARCHAR(255) NOT NULL,
		to_id       VARCHAR(255) NOT NULL,
		target      VARCHAR(16)  NOT NULL,
		rating      INTEGER      NOT NULL,
		comment     TEXT         NOT NULL DEFAULT '',
		tags        TEXT         NOT NULL DEFAULT '[]',
		context     TEXT         NOT NULL DEFAULT '{}',
		app_version VARCHAR(64)  NOT NULL DEFAULT '',
		created_at  DATETIME     NOT NULL,
		updated_at  DATETIME     NOT NULL
	)`)
	if err != nil {
		return fmt.Errorf("creating %s: %w", DJFeedbackTable, err)
	}
	if err := ensureDJFeedbackColumn(ctx, db, "app_version", "VARCHAR(64) NOT NULL DEFAULT ''"); err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS dj_feedback_user_created ON `+DJFeedbackTable+`(user_id, created_at)`)
	if err != nil {
		return fmt.Errorf("indexing %s: %w", DJFeedbackTable, err)
	}
	return nil
}

func ensureDJFeedbackColumn(ctx context.Context, db *sql.DB, name, def string) error {
	rows, err := db.QueryContext(ctx, `PRAGMA table_info(`+DJFeedbackTable+`)`)
	if err != nil {
		return fmt.Errorf("inspecting %s: %w", DJFeedbackTable, err)
	}
	defer rows.Close()
	for rows.Next() {
		var cid int
		var colName, colType string
		var notNull, pk int
		var dflt sql.NullString
		if err := rows.Scan(&cid, &colName, &colType, &notNull, &dflt, &pk); err != nil {
			return fmt.Errorf("scanning %s schema: %w", DJFeedbackTable, err)
		}
		if colName == name {
			return nil
		}
	}
	if err := rows.Err(); err != nil {
		return fmt.Errorf("iterating %s schema: %w", DJFeedbackTable, err)
	}
	if _, err := db.ExecContext(ctx, `ALTER TABLE `+DJFeedbackTable+` ADD COLUMN `+name+` `+def); err != nil {
		return fmt.Errorf("adding %s.%s: %w", DJFeedbackTable, name, err)
	}
	return nil
}

-- +goose Up
-- The AI's quick read of the PR, shown on its card: {explain, risk, confidence, tests, undo, reach},
-- each indicator {level, reason}. NULL for a review that ended without the AI's answer.
ALTER TABLE reviews ADD COLUMN brief JSONB;

-- +goose Down
ALTER TABLE reviews DROP COLUMN brief;

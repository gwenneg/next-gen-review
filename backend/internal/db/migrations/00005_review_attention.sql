-- +goose Up
-- The points the maintainer should look at, shown on the PR's card: [{kind, title, detail, path,
-- source}]. The ones the changed files call for are stored when the review starts (source "files"),
-- and the AI's are added when it ends (source "model").
ALTER TABLE reviews ADD COLUMN attention JSONB NOT NULL DEFAULT '[]';

-- +goose Down
ALTER TABLE reviews DROP COLUMN attention;

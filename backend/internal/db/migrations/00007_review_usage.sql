-- +goose Up
-- The tokens a review used, by kind, and its cost at API list price: {input, cacheWrite, cacheRead,
-- output, thinking, costUsd}. costUsd is null when the run stopped before claude's result. NULL for a
-- review that ended before claude used any tokens.
ALTER TABLE reviews ADD COLUMN usage JSONB;

-- +goose Down
ALTER TABLE reviews DROP COLUMN usage;

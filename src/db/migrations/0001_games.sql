CREATE TABLE "games" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"score_order" text NOT NULL,
	"max_score" integer NOT NULL,
	"key_hash" text,
	CONSTRAINT "games_key_hash_unique" UNIQUE("key_hash"),
	CONSTRAINT "games_score_order" CHECK ("games"."score_order" in ('asc', 'desc')),
	CONSTRAINT "games_max_score" CHECK ("games"."max_score" >= 0)
);

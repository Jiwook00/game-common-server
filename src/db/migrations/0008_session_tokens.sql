ALTER TABLE "games" ADD COLUMN "session_min_ms" integer;--> statement-breakpoint
ALTER TABLE "scores" ADD COLUMN "session_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "games" ADD CONSTRAINT "games_session_min_ms" CHECK ("games"."session_min_ms" is null or "games"."session_min_ms" between 1 and 3600000);
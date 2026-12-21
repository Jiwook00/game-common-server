CREATE TABLE "hidden_scores" (
	"score_id" bigint PRIMARY KEY NOT NULL,
	"reason" text NOT NULL,
	"hidden_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "moderation_revision" bigint;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "flag_min_duration_ms" integer;--> statement-breakpoint
ALTER TABLE "games" ADD COLUMN "flag_max_score_percent" integer;--> statement-breakpoint
ALTER TABLE "hidden_scores" ADD CONSTRAINT "hidden_scores_score_id_scores_id_fk" FOREIGN KEY ("score_id") REFERENCES "public"."scores"("id") ON DELETE no action ON UPDATE no action;
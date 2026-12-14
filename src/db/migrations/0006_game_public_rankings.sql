CREATE TABLE "game_public_rankings" (
	"game_id" text PRIMARY KEY NOT NULL,
	"player_ids" text NOT NULL,
	CONSTRAINT "game_public_rankings_player_ids" CHECK ("game_public_rankings"."player_ids" in ('full', 'masked'))
);
--> statement-breakpoint
ALTER TABLE "game_public_rankings" ADD CONSTRAINT "game_public_rankings_game_id_games_id_fk" FOREIGN KEY ("game_id") REFERENCES "public"."games"("id") ON DELETE no action ON UPDATE no action;
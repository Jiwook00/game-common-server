import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { eq } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import { games } from "../db/schema";
import { createGameKey, hashCredential } from "./game-key";
import { gameFields, isGameId, type Game } from "./game";

@Injectable()
export class GamesService {
  constructor(@Inject(DATABASE) private readonly db: Database) {}

  async register(game: Game): Promise<Game & { gameKey: string }> {
    const gameKey = createGameKey();
    const [registered] = await this.db
      .insert(games)
      .values({ ...game, keyHash: hashCredential(gameKey).toString("hex") })
      .onConflictDoNothing({ target: games.id })
      .returning(gameFields);
    if (registered === undefined) {
      throw new ConflictException("이미 등록된 게임 ID다");
    }
    return { ...registered, gameKey };
  }

  async list(): Promise<Game[]> {
    return this.db.select(gameFields).from(games).orderBy(games.id);
  }

  async updateAllowedOrigins(
    id: string,
    allowedOrigins: string[],
  ): Promise<Game> {
    if (!isGameId(id)) throw new NotFoundException("등록된 게임이 없다");
    const [updated] = await this.db
      .update(games)
      .set({ allowedOrigins })
      .where(eq(games.id, id))
      .returning(gameFields);
    if (updated === undefined)
      throw new NotFoundException("등록된 게임이 없다");
    return updated;
  }

  async rotateKey(id: string): Promise<{ gameKey: string }> {
    const gameKey = createGameKey();
    await this.setKeyHash(id, hashCredential(gameKey).toString("hex"));
    return { gameKey };
  }

  async revokeKey(id: string): Promise<void> {
    await this.setKeyHash(id, null);
  }

  async findByKey(gameKey: string): Promise<Game | undefined> {
    const [game] = await this.db
      .select(gameFields)
      .from(games)
      .where(eq(games.keyHash, hashCredential(gameKey).toString("hex")));
    return game;
  }

  private async setKeyHash(id: string, keyHash: string | null): Promise<void> {
    if (!isGameId(id)) throw new NotFoundException("등록된 게임이 없다");
    const [updated] = await this.db
      .update(games)
      .set({ keyHash })
      .where(eq(games.id, id))
      .returning({ id: games.id });
    if (updated === undefined)
      throw new NotFoundException("등록된 게임이 없다");
  }
}

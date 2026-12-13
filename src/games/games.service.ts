import {
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { eq, sql } from "drizzle-orm";
import { DATABASE, type Database } from "../db/database.module";
import { games } from "../db/schema";
import { GameKeyCache } from "./game-key-cache";
import { createGameKey, hashCredential } from "./game-key";
import { gameFields, isGameId, type Game } from "./game";

@Injectable()
export class GamesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly cache: GameKeyCache,
  ) {}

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
      .returning({ ...gameFields, keyHash: games.keyHash });
    if (updated === undefined)
      throw new NotFoundException("등록된 게임이 없다");
    const { keyHash, ...game } = updated;
    if (keyHash !== null) await this.cache.block(keyHash);
    return game;
  }

  async rotateKey(id: string): Promise<{ gameKey: string }> {
    const gameKey = createGameKey();
    await this.setKeyHash(id, hashCredential(gameKey).toString("hex"));
    return { gameKey };
  }

  async revokeKey(id: string): Promise<void> {
    await this.setKeyHash(id, null);
  }

  /** 캐시에 있으면 캐시에서, 없으면 DB에서 읽고 캐시를 채운다. 없는 키는 캐시하지 않는다 */
  async findByKey(gameKey: string): Promise<Game | undefined> {
    const keyHash = hashCredential(gameKey).toString("hex");
    const cached = await this.cache.read(keyHash);
    if (cached !== undefined) return cached;

    const [game] = await this.db
      .select(gameFields)
      .from(games)
      .where(eq(games.keyHash, keyHash));
    if (game !== undefined) await this.cache.fill(keyHash, game);
    return game;
  }

  private async setKeyHash(id: string, keyHash: string | null): Promise<void> {
    if (!isGameId(id)) throw new NotFoundException("등록된 게임이 없다");
    // 바꾸기 전 해시를 같은 문장에서 잠가 읽는다. 그 키의 캐시를 막아야 한다
    const {
      rows: [updated],
    } = await this.db.execute<{ previous: string | null }>(sql`
      UPDATE games SET key_hash = ${keyHash}
      FROM (SELECT id, key_hash FROM games WHERE id = ${id} FOR UPDATE) old
      WHERE games.id = old.id
      RETURNING old.key_hash AS previous
    `);
    if (updated === undefined)
      throw new NotFoundException("등록된 게임이 없다");
    if (updated.previous !== null) await this.cache.block(updated.previous);
  }
}

import { isIP } from "node:net";

// 환경 변수는 여기서 한 번만 읽고 검증한다. 다른 곳에서 process.env를 직접 읽지 않는다.

export interface AppConfig {
  port: number;
  databaseUrl: string;
  dbPoolMax: number;
  redisUrl: string;
  rateLimitPerMinute: number;
  trustedProxyIp?: string;
  adminToken?: string;
  /** 판 시작 토큰 서명 비밀키. 없으면 토큰을 켠 게임의 시작·제출이 503이다 */
  sessionTokenSecret?: string;
}

export const ADMIN_TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;
export const SESSION_TOKEN_SECRET_PATTERN = /^[A-Za-z0-9_-]{32,128}$/;

export class ConfigError extends Error {
  constructor(problems: string[]) {
    super(
      `환경 변수가 올바르지 않다:\n${problems.map((p) => `  - ${p}`).join("\n")}`,
    );
    this.name = "ConfigError";
  }
}

type Env = Record<string, string | undefined>;

function readUrl(
  env: Env,
  name: string,
  protocols: string[],
  problems: string[],
): string {
  const value = env[name];
  if (value === undefined || value === "") {
    problems.push(`${name}가 없다`);
    return "";
  }
  try {
    const url = new URL(value);
    // 스킴만 맞고 호스트가 없는 주소(postgres:///db 등)도 URL로는 읽힌다
    if (!protocols.includes(url.protocol) || url.hostname === "")
      throw new Error();
  } catch {
    problems.push(
      `${name}는 호스트가 있는 ${protocols.join(" 또는 ")} 주소여야 한다`,
    );
  }
  return value;
}

export function loadConfig(env: Env): AppConfig {
  const problems: string[] = [];
  const databaseUrl = readUrl(
    env,
    "DATABASE_URL",
    ["postgres:", "postgresql:"],
    problems,
  );
  const redisUrl = readUrl(env, "REDIS_URL", ["redis:", "rediss:"], problems);

  const rawPort = env["PORT"] ?? "3000";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    problems.push(`PORT는 0~65535 사이의 정수여야 한다(받은 값: ${rawPort})`);
  }

  const dbPoolMax = Number(env["DB_POOL_MAX"] ?? "10");
  if (!Number.isSafeInteger(dbPoolMax) || dbPoolMax < 1) {
    problems.push("DB_POOL_MAX는 양의 정수여야 한다");
  }

  const rateLimitPerMinute = Number(env["RATE_LIMIT_PER_MINUTE"] ?? "120");
  if (!Number.isSafeInteger(rateLimitPerMinute) || rateLimitPerMinute < 1) {
    problems.push("RATE_LIMIT_PER_MINUTE는 양의 정수여야 한다");
  }

  const trustedProxyIp = env["TRUSTED_PROXY_IP"] || undefined;
  if (trustedProxyIp !== undefined && isIP(trustedProxyIp) === 0) {
    problems.push("TRUSTED_PROXY_IP는 단일 IP 주소여야 한다");
  }

  const adminToken = env["ADMIN_TOKEN"] || undefined;
  if (adminToken !== undefined && !ADMIN_TOKEN_PATTERN.test(adminToken)) {
    problems.push(
      "ADMIN_TOKEN은 영문자, 숫자, _ 또는 -로 이루어진 32~128자여야 한다",
    );
  }

  const sessionTokenSecret = env["SESSION_TOKEN_SECRET"] || undefined;
  if (
    sessionTokenSecret !== undefined &&
    !SESSION_TOKEN_SECRET_PATTERN.test(sessionTokenSecret)
  ) {
    problems.push(
      "SESSION_TOKEN_SECRET은 영문자, 숫자, _ 또는 -로 이루어진 32~128자여야 한다",
    );
  }

  if (problems.length > 0) throw new ConfigError(problems);
  const config: AppConfig = {
    port,
    databaseUrl,
    dbPoolMax,
    redisUrl,
    rateLimitPerMinute,
  };
  if (trustedProxyIp !== undefined) config.trustedProxyIp = trustedProxyIp;
  if (adminToken !== undefined) config.adminToken = adminToken;
  if (sessionTokenSecret !== undefined) {
    config.sessionTokenSecret = sessionTokenSecret;
  }
  return config;
}

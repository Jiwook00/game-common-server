// 환경 변수는 여기서 한 번만 읽고 검증한다. 다른 곳에서 process.env를 직접 읽지 않는다.

export interface AppConfig {
  port: number;
  databaseUrl: string;
  redisUrl: string;
}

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
    if (!protocols.includes(new URL(value).protocol)) throw new Error();
  } catch {
    problems.push(`${name}는 ${protocols.join(" 또는 ")} 주소여야 한다`);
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

  if (problems.length > 0) throw new ConfigError(problems);
  return { port, databaseUrl, redisUrl };
}

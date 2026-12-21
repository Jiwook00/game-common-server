import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config/config";

describe("H6 설정 검증", () => {
  const valid = {
    DATABASE_URL: "postgres://gcs:gcs@localhost:5432/gcs",
    REDIS_URL: "redis://localhost:6379",
  };

  it("H6 필수 값이 모두 있으면 설정을 돌려주고 PORT 기본값은 3000이다", () => {
    expect(loadConfig(valid)).toEqual({
      port: 3000,
      dbPoolMax: 10,
      rateLimitPerMinute: 120,
      databaseUrl: valid.DATABASE_URL,
      redisUrl: valid.REDIS_URL,
    });
  });

  it("H6 PORT를 숫자로 읽는다", () => {
    expect(loadConfig({ ...valid, PORT: "8080" }).port).toBe(8080);
  });

  it("E13 DB 풀 크기를 양의 정수로 읽고 잘못된 값은 거절한다", () => {
    expect(loadConfig({ ...valid, DB_POOL_MAX: "25" })).toMatchObject({
      dbPoolMax: 25,
    });
    for (const value of ["", "0", "1.5", "many", "9007199254740992"]) {
      expect(() => loadConfig({ ...valid, DB_POOL_MAX: value })).toThrow(
        /DB_POOL_MAX/,
      );
    }
  });

  it("H6 DATABASE_URL이 없으면 어느 변수가 문제인지 밝히며 실패한다", () => {
    expect(() => loadConfig({ REDIS_URL: valid.REDIS_URL })).toThrow(
      /DATABASE_URL/,
    );
  });

  it("H6 문제가 여러 개면 한 번에 모두 알린다", () => {
    expect(() =>
      loadConfig({ REDIS_URL: "http://example.com", PORT: "abc" }),
    ).toThrow(/DATABASE_URL[\s\S]*REDIS_URL[\s\S]*PORT/);
  });

  it("H6 주소의 스킴이 틀리면 실패한다", () => {
    expect(() =>
      loadConfig({ ...valid, DATABASE_URL: "mysql://localhost/db" }),
    ).toThrow(/DATABASE_URL/);
  });

  it.each([
    ["DATABASE_URL", "postgres:///gcs"],
    ["DATABASE_URL", "postgresql:gcs"],
    ["REDIS_URL", "redis://"],
    ["REDIS_URL", "redis:6379"],
  ])("H6 %s에 호스트가 없으면(%s) 실패한다", (name, value) => {
    expect(() => loadConfig({ ...valid, [name]: value })).toThrow(
      new RegExp(name),
    );
  });

  it("B9 분당 한도는 양의 정수만 받는다", () => {
    expect(
      loadConfig({ ...valid, RATE_LIMIT_PER_MINUTE: "2" }).rateLimitPerMinute,
    ).toBe(2);
    for (const value of ["", "0", "1.5", "many"]) {
      expect(() =>
        loadConfig({ ...valid, RATE_LIMIT_PER_MINUTE: value }),
      ).toThrow(/RATE_LIMIT_PER_MINUTE/);
    }
  });

  it("B12 신뢰 프록시는 단일 IP만 받는다", () => {
    expect(
      loadConfig({ ...valid, TRUSTED_PROXY_IP: "192.0.2.1" }).trustedProxyIp,
    ).toBe("192.0.2.1");
    for (const value of [
      "true",
      "1",
      "loopback",
      "192.0.2.0/24",
      "192.0.2.1,192.0.2.2",
    ]) {
      expect(() => loadConfig({ ...valid, TRUSTED_PROXY_IP: value })).toThrow(
        /TRUSTED_PROXY_IP/,
      );
    }
  });

  it("A5 ADMIN_TOKEN 형식이 잘못되면 토큰 원문 없이 오류를 알린다", () => {
    const invalid = "too short";
    expect(() => loadConfig({ ...valid, ADMIN_TOKEN: invalid })).toThrow(
      /ADMIN_TOKEN/,
    );
    expect(() => loadConfig({ ...valid, ADMIN_TOKEN: invalid })).not.toThrow(
      /too short/,
    );
  });

  it("S8 SESSION_TOKEN_SECRET은 없어도 되고, 있으면 형식을 지켜야 한다", () => {
    expect(loadConfig(valid).sessionTokenSecret).toBeUndefined();
    const secret = "a1".repeat(16);
    expect(
      loadConfig({ ...valid, SESSION_TOKEN_SECRET: secret }).sessionTokenSecret,
    ).toBe(secret);
    for (const value of ["short", "a".repeat(129), `${"a".repeat(31)}!`]) {
      expect(() =>
        loadConfig({ ...valid, SESSION_TOKEN_SECRET: value }),
      ).toThrow(/SESSION_TOKEN_SECRET/);
    }
  });
});

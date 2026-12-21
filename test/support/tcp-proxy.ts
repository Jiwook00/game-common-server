// 서버와 실제 Redis 사이에 두는 TCP 중계. 연결을 끊었다가 되살려 "Redis 장애 뒤 복구"를 재현한다.
// Redis 자체는 그대로라 끊긴 동안에도 저장된 값이 남는다(이전 값을 보존한 채 돌아오는 Redis).
import { connect, createServer, type Server, type Socket } from "node:net";

export interface TcpProxy {
  /** 중계를 가리키는 주소(원래 주소에서 호스트·포트만 바꾼다) */
  url: string;
  /** 열린 연결을 모두 끊고, 되살릴 때까지 새 연결도 바로 끊는다 */
  cut(): void;
  restore(): void;
  /** 연결을 유지하면서 Redis의 응답만 차단한다 */
  stallReplies(): void;
  close(): Promise<void>;
}

export async function startTcpProxy(targetUrl: string): Promise<TcpProxy> {
  const target = new URL(targetUrl);
  const sockets = new Set<Socket>();
  let open = true;
  let stalled = false;

  const server: Server = createServer((client) => {
    if (!open) {
      client.destroy();
      return;
    }
    const upstream = connect(Number(target.port || 6379), target.hostname);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      socket.on("error", () => {
        client.destroy();
        upstream.destroy();
      });
    }
    client.pipe(upstream);
    upstream.on("data", (data: Buffer) => {
      if (!stalled) client.write(data);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("중계 포트를 얻지 못했다");
  }
  const url = new URL(targetUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);

  return {
    url: url.toString(),
    cut() {
      open = false;
      for (const socket of sockets) socket.destroy();
    },
    restore() {
      open = true;
      stalled = false;
    },
    stallReplies() {
      stalled = true;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

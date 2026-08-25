import { RedisMemoryServer } from "redis-memory-server";

const redisServerBinary = Bun.which("redis-server");
if (!redisServerBinary) {
	throw new Error("redis-server is required; install Redis and ensure redis-server is available on PATH");
}

const port = Number(process.env.PORT ?? 6379);
const host = process.env.HOST ?? "127.0.0.1";

const redisServer = new RedisMemoryServer({
	instance: { ip: host, port },
	binary: { systemBinary: redisServerBinary },
	autoStart: true,
});
const redisPort = await redisServer.getPort();
const redisHost = await redisServer.getHost();
console.log(`Redis server running at ${redisHost}:${redisPort}`);

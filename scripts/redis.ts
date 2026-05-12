import { RedisMemoryServer } from "redis-memory-server";

const port = Number(process.env.REDIS_PORT ?? 6379);
const host = process.env.HOST ?? "127.0.0.1";

const redisServer = new RedisMemoryServer({
	instance: { ip: host, port },
	autoStart: true,
});
const redisPort = await redisServer.getPort();
const redisHost = await redisServer.getHost();
console.log(`Redis server running at ${redisHost}:${redisPort}`);

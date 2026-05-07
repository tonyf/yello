import { RedisMemoryServer } from "redis-memory-server";

const port = Number(process.env.PORT ?? 6379);

const redisServer = new RedisMemoryServer({
	instance: { port },
	autoStart: true,
});
const redisPort = await redisServer.getPort();
console.log("Redis server started on port", redisPort);

import { AppendInput, AppendRecord, S2, type S2Basin } from "@s2-dev/streamstore";
import { createMiddleware } from "hono/factory";

export { type AppendAck, AppendInput, AppendRecord } from "@s2-dev/streamstore";

export type ChatStore = {
	basin: S2Basin;
};

function requireEnv(name: "S2_ACCESS_TOKEN" | "S2_BASIN") {
	const value = process.env[name];
	if (!value) throw new Error(`${name} is not configured`);
	return value;
}

export function createS2Basin() {
	const basinEndpoint = process.env.S2_BASIN_ENDPOINT;
	return new S2({
		accessToken: requireEnv("S2_ACCESS_TOKEN"),
		retry: { appendRetryPolicy: "noSideEffects" },
		...(basinEndpoint ? { endpoints: { basin: basinEndpoint } } : {}),
	}).basin(requireEnv("S2_BASIN"));
}

export function chatStreamName(chatId: string) {
	return `chats/${chatId}`;
}

export function appendJsonRecord(basin: S2Basin, stream: string, value: unknown) {
	return basin.stream(stream).append(
		AppendInput.create([
			AppendRecord.string({
				body: JSON.stringify(value),
				// The basin requires client timestamps; appends without one are rejected 422.
				timestamp: Date.now(),
			}),
		]),
	);
}

export async function deleteStream(stream: string) {
	await createS2Basin().streams.delete({ stream });
}

export const useChatStore = createMiddleware(async (c, next) => {
	c.set("basin", createS2Basin());
	await next();
});

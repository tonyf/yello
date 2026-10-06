import { S2, type S2Basin, S2Error } from "@s2-dev/streamstore";
import { createMiddleware } from "hono/factory";

export type { AppendAck } from "@s2-dev/streamstore";

export type ChatStore = {
	basin: S2Basin;
};

function requireEnv(name: "S2_ACCESS_TOKEN" | "S2_BASIN") {
	const value = process.env[name];

	if (!value) {
		throw new Error(`${name} is not configured`);
	}

	return value;
}

let basin: S2Basin | undefined;

/** One SDK client per server process; configuration is fixed at startup. */
export function getS2Basin() {
	if (basin) return basin;
	const basinEndpoint = process.env.S2_BASIN_ENDPOINT;

	const options: ConstructorParameters<typeof S2>[0] = {
		accessToken: requireEnv("S2_ACCESS_TOKEN"),
		retry: {
			appendRetryPolicy: "noSideEffects",
		},
	};

	if (basinEndpoint) options.endpoints = { basin: basinEndpoint };

	return (basin = new S2(options).basin(requireEnv("S2_BASIN")));
}

/** Delete every generation belonging to a deleted chat. */
export async function deleteChatStreams(chatId: string, basin = getS2Basin(), signal?: AbortSignal) {
	await deleteStreamsUnder(`chats/${chatId}/`, basin, signal);
}

/** Delete a deleted agent's event inbox. */
export async function deleteAgentStreams(agentId: string, basin = getS2Basin(), signal?: AbortSignal) {
	await deleteStreamsUnder(`agents/${agentId}/`, basin, signal);
}

/** Delete one abandoned generation without affecting an agent's current inbox. */
export async function deleteS2Stream(stream: string, basin = getS2Basin(), signal?: AbortSignal) {
	const timeout = AbortSignal.timeout(5_000);
	await deleteStreamIfPresent(basin, stream, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
}

async function deleteStreamsUnder(prefix: string, basin: S2Basin, signal?: AbortSignal) {
	const timeout = AbortSignal.timeout(5_000);
	const options = { signal: signal ? AbortSignal.any([signal, timeout]) : timeout };

	for await (const stream of basin.streams.listAll({ prefix }, options))
		await deleteStreamIfPresent(basin, stream.name, options);
}

export function isMissingS2Stream(cause: unknown) {
	return cause instanceof S2Error && cause.status === 404;
}

async function deleteStreamIfPresent(basin: S2Basin, stream: string, options: { signal: AbortSignal }) {
	try {
		await basin.streams.delete({ stream }, options);
	} catch (error) {
		if (!isMissingS2Stream(error)) {
			throw error;
		}
	}
}

export const useChatStore = createMiddleware(async (c, next) => {
	c.set("basin", getS2Basin());
	await next();
});

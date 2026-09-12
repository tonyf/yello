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

	basin = new S2(options).basin(requireEnv("S2_BASIN"));

	return basin;
}

/** Delete every generation belonging to a deleted chat. */
export async function deleteChatStreams(chatId: string, basin = getS2Basin()) {
	for await (const stream of basin.streams.listAll({ prefix: `chats/${chatId}/` }))
		await deleteStreamIfPresent(basin, stream.name);
}

export function isMissingS2Stream(cause: unknown) {
	return cause instanceof S2Error && cause.status === 404;
}

async function deleteStreamIfPresent(basin: S2Basin, stream: string) {
	try {
		await basin.streams.delete({ stream });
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

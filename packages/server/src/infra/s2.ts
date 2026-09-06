import { AppendInput, AppendRecord, S2, type S2Basin, S2Error, type StreamPosition } from "@s2-dev/streamstore";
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

let cachedBasin: { key: string; value: S2Basin } | undefined;

export function createS2Basin() {
	const basinEndpoint = process.env.S2_BASIN_ENDPOINT;

	const cacheKey = JSON.stringify([requireEnv("S2_ACCESS_TOKEN"), requireEnv("S2_BASIN"), basinEndpoint]);
	if (cachedBasin?.key === cacheKey) return cachedBasin.value;
	const value = new S2({
		accessToken: requireEnv("S2_ACCESS_TOKEN"),
		retry: {
			appendRetryPolicy: "noSideEffects",
		},
		...(basinEndpoint
			? {
					endpoints: {
						basin: basinEndpoint,
					},
				}
			: {}),
	}).basin(requireEnv("S2_BASIN"));
	cachedBasin = { key: cacheKey, value };
	return value;
}

export function chatStreamName(chatId: string) {
	return `chats/${chatId}`;
}

export function appendJsonRecord(
	basin: S2Basin,
	stream: string,
	value: unknown,
	options?: {
		matchSeqNum?: number;
		timestamp?: Date | number;
	},
) {
	return basin.stream(stream).append(
		AppendInput.create(
			[
				AppendRecord.string({
					body: JSON.stringify(value),

					// The basin requires client timestamps.
					timestamp: options?.timestamp ?? Date.now(),
				}),
			],
			{
				matchSeqNum: options?.matchSeqNum,
			},
		),
	);
}

/**
 * Returns the current stream tail.
 *
 * A stream that has never been created is treated as an empty stream
 * with sequence number 0.
 */
export async function checkTailOrEmpty(basin: S2Basin, stream: string) {
	try {
		return await basin.stream(stream).checkTail();
	} catch (error) {
		if (!isMissingS2Stream(error)) {
			throw error;
		}

		return {
			tail: {
				seqNum: 0,
				timestamp: new Date(0),
			} satisfies StreamPosition,
		};
	}
}

/**
 * Deletes a chat's S2 stream if it exists.
 */
export async function deleteChatStreams(chatId: string, basin = createS2Basin()) {
	await deleteStreamIfPresent(basin, chatStreamName(chatId));
}

export function isMissingS2Stream(error: unknown) {
	return error instanceof S2Error && error.status === 404;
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
	c.set("basin", createS2Basin());
	await next();
});

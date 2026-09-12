import { getRedisClient } from "@server/infra/redis";
import { Position, Receipt } from "@server/protocol/directional";
import { z } from "zod";

const Checkpoint = z.strictObject({
	tail: Position,
	latestMessagePosition: Position,
	receipt: Receipt.nullable(),
});

export type ActivityCheckpoint = z.infer<typeof Checkpoint>;

/** Rebuildable read index only; writer authorization and recovery always inspect S2. */
export class DirectionalActivityIndex {
	private readonly local = new Map<string, ActivityCheckpoint>();
	constructor(private readonly redis = getRedisClient) {}

	private sourceKey(key: string) {
		return `${process.env.S2_BASIN_ENDPOINT ?? "s2"}:${process.env.S2_BASIN ?? "default"}:${key}`;
	}

	private remember(key: string, checkpoint: ActivityCheckpoint) {
		const previous = this.local.get(key);

		if (previous && BigInt(previous.tail) > BigInt(checkpoint.tail)) return;
		this.local.delete(key);
		this.local.set(key, structuredClone(checkpoint));

		if (this.local.size > 1024) {
			const oldest = this.local.keys().next();

			if (!oldest.done) this.local.delete(oldest.value);
		}
	}
	async get(key: string): Promise<ActivityCheckpoint | null> {
		key = this.sourceKey(key);
		const local = this.local.get(key);

		if (local) {
			this.local.delete(key);
			this.local.set(key, local);

			return structuredClone(local);
		}

		try {
			const raw = await this.redis()?.get(key);

			if (!raw) return null;
			const checkpoint = Checkpoint.parse(JSON.parse(raw));
			this.remember(key, checkpoint);

			return checkpoint;
		} catch {
			return null;
		}
	}
	async set(key: string, checkpoint: ActivityCheckpoint) {
		key = this.sourceKey(key);
		this.remember(key, checkpoint);

		try {
			// An older concurrent write can only cause extra replay on the next cache miss.
			await this.redis()?.set(key, JSON.stringify(checkpoint), "EX", 86400);
		} catch {
			// Keep the bounded local index when Redis is unavailable.
		}
	}
}

export const directionalActivityIndex = new DirectionalActivityIndex();

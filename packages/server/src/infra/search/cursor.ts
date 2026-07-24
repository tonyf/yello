import { createHmac, timingSafeEqual } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { DirectoryCursorContext, DirectoryCursorState } from "./types";

export const MAX_DIRECTORY_CURSOR_BYTES = 4096;
const MAX_CURSOR_PAYLOAD_BYTES = 32 * 1024;
const CURSOR_VERSION = 1;
const MAX_PROVIDER_IDS = 100;
const MAX_CURSOR_ID_LENGTH = 512;

type DirectoryCursorPayload = DirectoryCursorContext &
	DirectoryCursorState & {
		v: typeof CURSOR_VERSION;
	};

export class DirectoryCursorError extends Error {
	constructor() {
		super("Invalid directory cursor");
		this.name = "DirectoryCursorError";
	}
}

function cursorSecret() {
	const secret = process.env.BETTER_AUTH_SECRET;
	if (secret) return secret;
	if (process.env.NODE_ENV === "production") {
		throw new Error("BETTER_AUTH_SECRET is required for directory cursors");
	}
	return "yello-directory-cursor-development-secret";
}

function sign(encodedPayload: string) {
	return createHmac("sha256", cursorSecret()).update(encodedPayload).digest("base64url");
}

function safeEqual(left: string, right: string) {
	const leftBytes = Buffer.from(left);
	const rightBytes = Buffer.from(right);
	return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes);
}

function isCursorPosition(value: unknown): value is NonNullable<DirectoryCursorState["after"]> {
	if (!value || typeof value !== "object") return false;
	const position = value as Record<string, unknown>;
	return (
		typeof position.createdAt === "string" &&
		Number.isFinite(new Date(position.createdAt).getTime()) &&
		typeof position.userId === "string" &&
		position.userId.length > 0 &&
		position.userId.length <= MAX_CURSOR_ID_LENGTH
	);
}

function parsePayload(value: unknown): DirectoryCursorPayload {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new DirectoryCursorError();
	const payload = value as Record<string, unknown>;
	if (
		payload.v !== CURSOR_VERSION ||
		!(["browse", "database", "hybrid"] as unknown[]).includes(payload.strategy) ||
		typeof payload.sourceAgentUserId !== "string" ||
		typeof payload.viewer !== "string" ||
		!(payload.q === null || typeof payload.q === "string") ||
		!(payload.after === null || isCursorPosition(payload.after)) ||
		!Array.isArray(payload.providerIds) ||
		payload.providerIds.length > MAX_PROVIDER_IDS ||
		payload.providerIds.some((id) => typeof id !== "string" || id.length === 0 || id.length > MAX_CURSOR_ID_LENGTH) ||
		!Number.isInteger(payload.providerOffset) ||
		(payload.providerOffset as number) < 0 ||
		(payload.providerOffset as number) > payload.providerIds.length
	) {
		throw new DirectoryCursorError();
	}
	return payload as DirectoryCursorPayload;
}

export function encodeDirectoryCursor(state: DirectoryCursorState, context: DirectoryCursorContext) {
	const payload: DirectoryCursorPayload = { v: CURSOR_VERSION, ...context, ...state };
	const encodedPayload = deflateRawSync(Buffer.from(JSON.stringify(payload))).toString("base64url");
	const cursor = `v${CURSOR_VERSION}.${encodedPayload}.${sign(encodedPayload)}`;
	if (Buffer.byteLength(cursor, "utf8") > MAX_DIRECTORY_CURSOR_BYTES) {
		throw new DirectoryCursorError();
	}
	return cursor;
}

export function decodeDirectoryCursor(cursor: string | null | undefined, context: DirectoryCursorContext) {
	if (!cursor) return null;
	if (Buffer.byteLength(cursor, "utf8") > MAX_DIRECTORY_CURSOR_BYTES) throw new DirectoryCursorError();

	const [version, encodedPayload, signature, ...rest] = cursor.split(".");
	if (
		version !== `v${CURSOR_VERSION}` ||
		!encodedPayload ||
		!signature ||
		rest.length > 0 ||
		!/^[A-Za-z0-9_-]+$/.test(encodedPayload) ||
		!/^[A-Za-z0-9_-]+$/.test(signature) ||
		!safeEqual(signature, sign(encodedPayload))
	) {
		throw new DirectoryCursorError();
	}

	try {
		const compressed = Buffer.from(encodedPayload, "base64url");
		if (compressed.toString("base64url") !== encodedPayload) throw new DirectoryCursorError();
		const json = inflateRawSync(compressed, { maxOutputLength: MAX_CURSOR_PAYLOAD_BYTES }).toString("utf8");
		const payload = parsePayload(JSON.parse(json));
		if (
			payload.sourceAgentUserId !== context.sourceAgentUserId ||
			payload.viewer !== context.viewer ||
			payload.q !== context.q
		) {
			throw new DirectoryCursorError();
		}
		return {
			strategy: payload.strategy,
			after: payload.after,
			providerIds: payload.providerIds,
			providerOffset: payload.providerOffset,
		} satisfies DirectoryCursorState;
	} catch (error) {
		if (error instanceof DirectoryCursorError) throw error;
		throw new DirectoryCursorError();
	}
}

import { logger } from "@/lib/logger";

const CHAT_MESSAGE_SIGNING_VERSION = "yello.chat.message.v1";

/** JSON Web Key shape; mirrors CryptoJsonWebKey in @yellobook/core. */
export type JsonWebKey = {
	kty?: string;
	kid?: string;
	alg?: string;
	use?: string;
	key_ops?: string[];
	ext?: boolean;
	crv?: string;
	x?: string;
	y?: string;
	d?: string;
	[key: string]: unknown;
};

export type S2ChatAccessMode = "read" | "read-write";

export type S2ChatAccess = {
	basin: string;
	endpoint: string;
	stream: string;
	accessToken: string;
	expiresAt: string;
	mode: S2ChatAccessMode;
	verificationJwk: JsonWebKey;
};

export type ChatMessageSignatureInput = {
	organizationId: string;
	chatId: string;
	authorUserId: string;
	clientMessageId: string;
	contentSha256: string;
	createdAt?: Date;
};

export type ChatMessageSignature = {
	v: 1;
	chatId: string;
	organizationId: string;
	authorUserId: string;
	createdAt: string;
	kid: string;
	alg: "ES256";
	signature: string;
};

export type ChatMessageRecordV1 = {
	v: 1;
	id: string;
	chatId: string;
	organizationId: string;
	authorUserId: string;
	createdAt: string;
	content: string;
	contentSha256: string;
	signature: {
		kid: string;
		alg: "ES256";
		value: string;
	};
};

export const CHAT_CONTROL_EVENTS = [
	"rejection.recorded",
	"permission.request.created",
	"permission.request.decided",
	"permission.grant.revoked",
	"policy.updated",
] as const;

export type ChatControlEvent = (typeof CHAT_CONTROL_EVENTS)[number];

/**
 * Thin, unsigned control record appended to a chat's S2 stream when sender-scoped chat state changes
 * (rejections, permission requests/grants, policy). Mirrors ChatControlRecordV1 in @yellobook/core.
 * Carries ids only — never message content, previews, or PII — because the stream is readable by both
 * participants while the underlying state is sender-scoped. Clients treat it purely as an invalidation
 * signal and refetch the REST endpoints they are authorized to read.
 */
export type ChatControlRecordV1 = {
	v: 1;
	type: "chat.control";
	event: ChatControlEvent;
	chatId: string;
	organizationId: string;
	senderUserId: string;
	refId: string | null;
	createdAt: string;
};

export type S2AppendPosition = {
	seq_num: number;
	timestamp: number;
};

export type ChatMessageAppendResult = {
	stream: string;
	start: S2AppendPosition;
	end: S2AppendPosition;
	tail: S2AppendPosition;
};

type S2IssueTokenResponse = {
	access_token?: string;
};

type S2AppendResponse = {
	start?: S2AppendPosition;
	end?: S2AppendPosition;
	tail?: S2AppendPosition;
};

type EcSigningJwk = JsonWebKey & {
	crv?: string;
	d?: string;
	kid?: string;
	kty?: string;
	x?: string;
	y?: string;
};

type EcPublicJwk = JsonWebKey & {
	alg?: string;
	key_ops?: string[];
	kid?: string;
};

let cachedSigningMaterial:
	| {
			privateKey: CryptoKey;
			publicJwk: EcPublicJwk;
			kid: string;
	  }
	| undefined;

export function getS2ChatStreamName(organizationId: string, chatId: string) {
	return `orgs/${organizationId}/chats/${chatId}`;
}

export function getChatMessageSigningPayload(input: {
	organizationId: string;
	chatId: string;
	authorUserId: string;
	clientMessageId: string;
	createdAt: string;
	contentSha256: string;
}) {
	return [
		CHAT_MESSAGE_SIGNING_VERSION,
		input.organizationId,
		input.chatId,
		input.authorUserId,
		input.clientMessageId,
		input.createdAt,
		input.contentSha256,
	].join("\n");
}

export async function sha256Base64Url(content: string) {
	const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(content));
	return base64UrlEncode(digest);
}

export function buildS2AppendPayload(record: ChatMessageRecordV1) {
	const timestamp = Date.parse(record.createdAt);
	return {
		records: [
			{
				body: JSON.stringify(record),
				headers: [
					["type", "chat.message"],
					["schema-version", "1"],
					["chat-id", record.chatId],
					["organization-id", record.organizationId],
					["author-user-id", record.authorUserId],
				],
				timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
			},
		],
	};
}

export function buildChatControlAppendPayload(record: ChatControlRecordV1) {
	const timestamp = Date.parse(record.createdAt);
	return {
		records: [
			{
				body: JSON.stringify(record),
				headers: [
					["type", "chat.control"],
					["schema-version", "1"],
					["chat-id", record.chatId],
					["organization-id", record.organizationId],
					["sender-user-id", record.senderUserId],
				],
				timestamp: Number.isFinite(timestamp) ? timestamp : Date.now(),
			},
		],
	};
}

/**
 * Appends an advisory chat.control record to the chat's S2 stream. Never throws: control events are
 * cache-invalidation hints, and the API mutation they announce must never fail or slow down because
 * the hint could not be delivered — clients fall back to their safety-net poll.
 */
export async function appendChatControlEvent(opts: {
	organizationId: string;
	chatId: string;
	event: ChatControlEvent;
	senderUserId: string;
	refId?: string | null;
	fetchFn?: typeof fetch;
}): Promise<void> {
	try {
		const basin = requireEnv("S2_BASIN");
		const serviceToken = requireEnv("S2_ACCESS_TOKEN");
		const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
		const stream = getS2ChatStreamName(opts.organizationId, opts.chatId);
		const fetchImpl = opts.fetchFn ?? fetch;
		const record: ChatControlRecordV1 = {
			v: 1,
			type: "chat.control",
			event: opts.event,
			chatId: opts.chatId,
			organizationId: opts.organizationId,
			senderUserId: opts.senderUserId,
			refId: opts.refId ?? null,
			createdAt: new Date().toISOString(),
		};

		const response = await fetchImpl(`${basinEndpoint}/v1/streams/${encodeURIComponent(stream)}/records`, {
			method: "POST",
			headers: {
				Authorization: `Bearer ${serviceToken}`,
				"Content-Type": "application/json",
			},
			body: JSON.stringify(buildChatControlAppendPayload(record)),
		});

		if (!response.ok) {
			const message = await readErrorMessage(response);
			throw new Error(message);
		}
	} catch (error) {
		logger.error("[chat-control] Failed to append chat control event", {
			chatId: opts.chatId,
			event: opts.event,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

export async function issueS2ChatAccessToken(opts: {
	organizationId: string;
	chatId: string;
	mode: S2ChatAccessMode;
	now?: Date;
	fetchFn?: typeof fetch;
}) {
	const basin = requireEnv("S2_BASIN");
	const serviceToken = requireEnv("S2_ACCESS_TOKEN");
	const accountEndpoint = stripTrailingSlash(process.env.S2_ACCOUNT_ENDPOINT ?? "https://aws.s2.dev");
	const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
	const ttlSeconds = parsePositiveInt(process.env.S2_CHAT_TOKEN_TTL_SECONDS, 300);
	const now = opts.now ?? new Date();
	const expiresAt = new Date(now.getTime() + ttlSeconds * 1000).toISOString();
	const stream = getS2ChatStreamName(opts.organizationId, opts.chatId);
	const tokenId = `chat/${opts.chatId}/${opts.mode}/${crypto.randomUUID()}`;
	const fetchImpl = opts.fetchFn ?? fetch;

	const response = await fetchImpl(`${accountEndpoint}/v1/access-tokens`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${serviceToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			id: tokenId,
			expires_at: expiresAt,
			scope: {
				basins: { exact: basin },
				streams: { exact: stream },
				op_groups: {
					account: { read: false, write: false },
					basin: { read: false, write: false },
					stream: {
						read: true,
						write: opts.mode === "read-write",
					},
				},
			},
		}),
	});

	if (!response.ok) {
		const message = await readErrorMessage(response);
		throw new Error(`Failed to issue S2 chat token: ${message}`);
	}

	const data = (await response.json()) as S2IssueTokenResponse;
	if (!data.access_token) {
		throw new Error("S2 did not return an access token");
	}

	const verificationJwk = await getChatMessageVerificationJwk();

	return {
		basin,
		endpoint: basinEndpoint,
		stream,
		accessToken: data.access_token,
		expiresAt,
		mode: opts.mode,
		verificationJwk,
	} satisfies S2ChatAccess;
}

export async function appendChatMessage(opts: {
	record: ChatMessageRecordV1;
	fetchFn?: typeof fetch;
}): Promise<ChatMessageAppendResult> {
	const basin = requireEnv("S2_BASIN");
	const serviceToken = requireEnv("S2_ACCESS_TOKEN");
	const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
	const stream = getS2ChatStreamName(opts.record.organizationId, opts.record.chatId);
	const fetchImpl = opts.fetchFn ?? fetch;

	const response = await fetchImpl(`${basinEndpoint}/v1/streams/${encodeURIComponent(stream)}/records`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${serviceToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify(buildS2AppendPayload(opts.record)),
	});

	if (!response.ok) {
		const message = await readErrorMessage(response);
		throw new Error(`Failed to append S2 chat message: ${message}`);
	}

	const data = (await response.json()) as S2AppendResponse;
	if (!data.start || !data.end || !data.tail) {
		throw new Error("S2 did not return append acknowledgment metadata");
	}

	return {
		stream,
		start: data.start,
		end: data.end,
		tail: data.tail,
	};
}

export async function deleteS2ChatStream(opts: { organizationId: string; chatId: string; fetchFn?: typeof fetch }) {
	const basin = requireEnv("S2_BASIN");
	const serviceToken = requireEnv("S2_ACCESS_TOKEN");
	const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
	const stream = getS2ChatStreamName(opts.organizationId, opts.chatId);
	const fetchImpl = opts.fetchFn ?? fetch;

	const response = await fetchImpl(`${basinEndpoint}/v1/streams/${encodeURIComponent(stream)}`, {
		method: "DELETE",
		headers: {
			Authorization: `Bearer ${serviceToken}`,
		},
	});

	if (response.status === 202 || response.status === 404) {
		return {
			stream,
			deleted: response.status === 202,
		};
	}

	const message = await readErrorMessage(response);
	throw new Error(`Failed to delete S2 chat stream: ${message}`);
}

export async function signChatMessage(input: ChatMessageSignatureInput) {
	const createdAt = (input.createdAt ?? new Date()).toISOString();
	const material = await getSigningMaterial();
	const payload = getChatMessageSigningPayload({
		organizationId: input.organizationId,
		chatId: input.chatId,
		authorUserId: input.authorUserId,
		clientMessageId: input.clientMessageId,
		createdAt,
		contentSha256: input.contentSha256,
	});

	const signature = await crypto.subtle.sign(
		{ name: "ECDSA", hash: "SHA-256" },
		material.privateKey,
		new TextEncoder().encode(payload),
	);

	return {
		v: 1,
		chatId: input.chatId,
		organizationId: input.organizationId,
		authorUserId: input.authorUserId,
		createdAt,
		kid: material.kid,
		alg: "ES256",
		signature: base64UrlEncode(signature),
	} satisfies ChatMessageSignature;
}

export async function getChatMessageVerificationJwk() {
	const material = await getSigningMaterial();
	return { ...material.publicJwk };
}

function requireEnv(name: string) {
	const value = process.env[name];
	if (!value) {
		throw new Error(`${name} is not configured`);
	}
	return value;
}

function stripTrailingSlash(value: string) {
	return value.replace(/\/+$/, "");
}

function parsePositiveInt(value: string | undefined, fallback: number) {
	if (!value) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

async function readErrorMessage(response: Response) {
	const body = await response.text().catch(() => "");
	if (!body) return `${response.status} ${response.statusText}`;

	try {
		const parsed = JSON.parse(body) as { message?: string; error?: string; code?: string };
		return parsed.message ?? parsed.error ?? parsed.code ?? body;
	} catch {
		return body;
	}
}

async function getSigningMaterial() {
	if (cachedSigningMaterial) return cachedSigningMaterial;

	const rawJwk = requireEnv("CHAT_MESSAGE_SIGNING_PRIVATE_JWK");
	const jwk = JSON.parse(rawJwk) as EcSigningJwk;
	if (jwk.kty !== "EC" || jwk.crv !== "P-256" || !jwk.d || !jwk.x || !jwk.y) {
		throw new Error("CHAT_MESSAGE_SIGNING_PRIVATE_JWK must be an exportable P-256 private JWK");
	}

	const kid = jwk.kid ?? "chat-message-signing";
	const privateKey = await crypto.subtle.importKey(
		"jwk",
		{
			...jwk,
			alg: "ES256",
			key_ops: ["sign"],
			ext: true,
		},
		{ name: "ECDSA", namedCurve: "P-256" },
		false,
		["sign"],
	);

	const material = {
		privateKey,
		kid,
		publicJwk: {
			kty: "EC",
			crv: "P-256",
			x: jwk.x,
			y: jwk.y,
			kid,
			alg: "ES256",
			key_ops: ["verify"],
			ext: true,
		},
	};
	cachedSigningMaterial = material;

	return material;
}

function base64UrlEncode(value: ArrayBuffer) {
	return Buffer.from(value).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

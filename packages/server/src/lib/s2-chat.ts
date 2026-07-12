import { SeqNumMismatchError } from "@s2-dev/streamstore";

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
	chatId: string;
	authorUserId: string;
	clientMessageId: string;
	contentSha256: string;
	createdAt?: Date;
};

export type ChatMessageSignature = {
	v: 1;
	chatId: string;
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

export type S2ChatRecordAtPosition = {
	body: string;
	seqNum: number;
	timestamp: number;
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

type S2ReadResponse = {
	records?: Array<{ body?: string; seq_num?: number; timestamp?: number }>;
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

const localS2Records = new Map<string, Array<{ body: string; seqNum: number; timestamp: number }>>();

function isLocalS2Enabled() {
	return process.env.NODE_ENV !== "production" && process.env.YELLO_E2E_LOCAL_S2 === "1";
}

export function getS2ChatStreamName(chatId: string) {
	return `chats/${chatId}`;
}

export function getChatMessageSigningPayload(input: {
	chatId: string;
	authorUserId: string;
	clientMessageId: string;
	createdAt: string;
	contentSha256: string;
}) {
	return [
		CHAT_MESSAGE_SIGNING_VERSION,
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
		const stream = getS2ChatStreamName(opts.chatId);
		const fetchImpl = opts.fetchFn ?? fetch;
		const record: ChatControlRecordV1 = {
			v: 1,
			type: "chat.control",
			event: opts.event,
			chatId: opts.chatId,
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
		console.error("[chat-control] Failed to append chat control event", {
			chatId: opts.chatId,
			event: opts.event,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

export async function issueS2ChatAccessToken(opts: {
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
	const stream = getS2ChatStreamName(opts.chatId);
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
	expectedSeqNum?: number;
	fetchFn?: typeof fetch;
}): Promise<ChatMessageAppendResult> {
	if (isLocalS2Enabled()) {
		const stream = getS2ChatStreamName(opts.record.chatId);
		const records = localS2Records.get(stream) ?? [];
		if (opts.expectedSeqNum !== undefined && opts.expectedSeqNum !== records.length) {
			throw new SeqNumMismatchError({
				message: "Local S2 stream tail did not match the expected sequence",
				status: 412,
				expectedSeqNum: records.length,
			});
		}
		const timestamp = Date.parse(opts.record.createdAt);
		const position = { seq_num: records.length, timestamp: Number.isFinite(timestamp) ? timestamp : Date.now() };
		records.push({ body: JSON.stringify(opts.record), seqNum: position.seq_num, timestamp: position.timestamp });
		localS2Records.set(stream, records);
		return {
			stream,
			start: position,
			end: { seq_num: position.seq_num + 1, timestamp: position.timestamp },
			tail: { seq_num: position.seq_num + 1, timestamp: position.timestamp },
		};
	}
	const basin = requireEnv("S2_BASIN");
	const serviceToken = requireEnv("S2_ACCESS_TOKEN");
	const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
	const stream = getS2ChatStreamName(opts.record.chatId);
	const fetchImpl = opts.fetchFn ?? fetch;

	const response = await fetchImpl(`${basinEndpoint}/v1/streams/${encodeURIComponent(stream)}/records`, {
		method: "POST",
		headers: {
			Authorization: `Bearer ${serviceToken}`,
			"Content-Type": "application/json",
		},
		body: JSON.stringify({
			...buildS2AppendPayload(opts.record),
			...(opts.expectedSeqNum === undefined ? {} : { match_seq_num: opts.expectedSeqNum }),
		}),
	});

	if (!response.ok) {
		if (response.status === 412 && opts.expectedSeqNum !== undefined) {
			let expectedSeqNum = opts.expectedSeqNum;
			try {
				const data = (await response.json()) as { expected_seq_num?: number; expectedSeqNum?: number };
				expectedSeqNum = data.expected_seq_num ?? data.expectedSeqNum ?? expectedSeqNum;
			} catch {
				// The occupied sequence is still reconciled by an exact read below.
			}
			throw new SeqNumMismatchError({
				message: "S2 stream tail did not match the durable expected sequence",
				status: response.status,
				expectedSeqNum,
			});
		}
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

export async function getS2ChatTail(opts: { chatId: string; fetchFn?: typeof fetch }): Promise<S2AppendPosition> {
	if (isLocalS2Enabled()) {
		const records = localS2Records.get(getS2ChatStreamName(opts.chatId)) ?? [];
		return { seq_num: records.length, timestamp: records.at(-1)?.timestamp ?? Date.now() };
	}
	const basin = requireEnv("S2_BASIN");
	const serviceToken = requireEnv("S2_ACCESS_TOKEN");
	const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
	const stream = getS2ChatStreamName(opts.chatId);
	const response = await (opts.fetchFn ?? fetch)(
		`${basinEndpoint}/v1/streams/${encodeURIComponent(stream)}/records/tail`,
		{ headers: { Authorization: `Bearer ${serviceToken}` } },
	);
	if (!response.ok) throw new Error(`Failed to read S2 chat tail: ${await readErrorMessage(response)}`);
	const data = (await response.json()) as { tail?: S2AppendPosition };
	if (!data.tail) throw new Error("S2 did not return chat stream tail metadata");
	return data.tail;
}

export async function readS2ChatRecordAt(opts: {
	chatId: string;
	seqNum: number;
	fetchFn?: typeof fetch;
}): Promise<S2ChatRecordAtPosition | null> {
	if (isLocalS2Enabled()) {
		const records = localS2Records.get(getS2ChatStreamName(opts.chatId)) ?? [];
		const record = records[opts.seqNum];
		if (!record) return null;
		return {
			body: record.body,
			seqNum: record.seqNum,
			timestamp: record.timestamp,
			tail: { seq_num: records.length, timestamp: records.at(-1)?.timestamp ?? record.timestamp },
		};
	}
	const basin = requireEnv("S2_BASIN");
	const serviceToken = requireEnv("S2_ACCESS_TOKEN");
	const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
	const stream = getS2ChatStreamName(opts.chatId);
	const query = new URLSearchParams({ seq_num: String(opts.seqNum), count: "1" });
	const response = await (opts.fetchFn ?? fetch)(
		`${basinEndpoint}/v1/streams/${encodeURIComponent(stream)}/records?${query}`,
		{ headers: { Authorization: `Bearer ${serviceToken}` } },
	);
	if (!response.ok) throw new Error(`Failed to read S2 chat record: ${await readErrorMessage(response)}`);
	const data = (await response.json()) as S2ReadResponse;
	const record = data.records?.[0];
	if (!record) return null;
	if (record.seq_num === undefined || record.timestamp === undefined || record.body === undefined || !data.tail) {
		throw new Error("S2 returned incomplete record reconciliation metadata");
	}
	return { body: record.body, seqNum: record.seq_num, timestamp: record.timestamp, tail: data.tail };
}

export async function deleteS2ChatStream(opts: { chatId: string; fetchFn?: typeof fetch }) {
	if (isLocalS2Enabled()) {
		const stream = getS2ChatStreamName(opts.chatId);
		const deleted = localS2Records.delete(stream);
		return { stream, deleted };
	}
	const basin = requireEnv("S2_BASIN");
	const serviceToken = requireEnv("S2_ACCESS_TOKEN");
	const basinEndpoint = stripTrailingSlash(process.env.S2_BASIN_ENDPOINT ?? `https://${basin}.b.s2.dev`);
	const stream = getS2ChatStreamName(opts.chatId);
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

export function readLocalS2ChatMessages(chatId: string): ChatMessageRecordV1[] {
	if (!isLocalS2Enabled()) return [];
	return (localS2Records.get(getS2ChatStreamName(chatId)) ?? []).map(
		(record) => JSON.parse(record.body) as ChatMessageRecordV1,
	);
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
	if (isLocalS2Enabled() && !process.env.CHAT_MESSAGE_SIGNING_PRIVATE_JWK) {
		const keyPair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
			"sign",
			"verify",
		])) as CryptoKeyPair;
		const publicJwk = (await crypto.subtle.exportKey("jwk", keyPair.publicKey)) as EcPublicJwk;
		cachedSigningMaterial = {
			privateKey: keyPair.privateKey,
			kid: "e2e-local-chat-signing",
			publicJwk: { ...publicJwk, kid: "e2e-local-chat-signing", alg: "ES256", key_ops: ["verify"] },
		};
		return cachedSigningMaterial;
	}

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

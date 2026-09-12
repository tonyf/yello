import { createHash, createPublicKey, verify } from "node:crypto";

export type ChatSigningPublicJwk = JsonWebKey & { kid: string };

/** Verify the wire contract independently of the server's signing implementation. */
export function verifyDeliveredSignature(message: Record<string, unknown>, publicJwk: ChatSigningPublicJwk): boolean {
	const signature = message.signature as Record<string, unknown> | undefined;

	if (!signature || signature.alg !== "ES256" || signature.kid !== publicJwk.kid) return false;

	if (typeof message.content !== "string" || typeof signature.value !== "string") return false;
	const hash = createHash("sha256").update(message.content).digest("base64url");

	if (message.contentSha256 !== hash) return false;
	const fields = [message.chatId, message.fromAgentId, message.toAgentId, signature.createdAt, hash];

	if (fields.some((field) => typeof field !== "string")) return false;

	return verify(
		"sha256",
		Buffer.from(["yello.chat.message.v1", ...fields].join("\n")),
		{ key: createPublicKey({ key: publicJwk, format: "jwk" }), dsaEncoding: "ieee-p1363" },
		Buffer.from(signature.value, "base64url"),
	);
}

/** Read the first message on this connection; EOF is a failure, never a reconnect. */
export async function firstSseMessage(response: Response): Promise<{ seqNum: number; message: unknown }> {
	if (response.status !== 200 || !response.headers.get("content-type")?.includes("text/event-stream")) {
		throw new Error(`Expected SSE response, received HTTP ${response.status}`);
	}

	if (!response.body) throw new Error("SSE response has no body");
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let pending = "";

	try {
		for (;;) {
			const next = await reader.read();

			if (next.done) throw new Error("Empty chat SSE closed before the first message (no reconnect allowed)");
			pending += decoder.decode(next.value, { stream: true }).replaceAll("\r\n", "\n");
			let boundary = pending.indexOf("\n\n");

			while (boundary >= 0) {
				const frame = pending.slice(0, boundary).split("\n");
				pending = pending.slice(boundary + 2);
				const message = parseSseMessage(frame);

				if (message) return message;
				boundary = pending.indexOf("\n\n");
			}
		}
	} finally {
		await reader.cancel().catch(() => {});
	}
}

function parseSseMessage(frame: string[]): { seqNum: number; message: unknown } | undefined {
	const data = frame
		.filter((line) => line.startsWith("data: "))
		.map((line) => line.slice(6))
		.join("\n");

	const id = frame.find((line) => line.startsWith("id: "))?.slice(4);

	if (data && id !== undefined) return { seqNum: Number(id), message: JSON.parse(data) };
}

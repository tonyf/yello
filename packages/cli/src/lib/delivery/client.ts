import type { AgentAuthClient } from "@auth/agent";
import {
	type DeliveryCursor,
	DeliveryIdentity,
	DeliveryPollResponse,
	DeliverySourcePage,
} from "@yellobook/server/delivery-protocol";
import { normalizeServerUrl } from "@/lib/server-url";
import { DeliveryFailure } from "./errors";
import type { DeliveryClient, Receiver } from "./types";

/** Credentials and origin are explicit per worker; no process-global identity switching. */
export class HttpDeliveryClient implements DeliveryClient {
	private readonly origin: string;
	constructor(
		private readonly receiver: Receiver,
		private readonly auth: Pick<AgentAuthClient, "signJwt">,
		private readonly fetcher: typeof fetch = fetch,
	) {
		this.origin = normalizeServerUrl(receiver.serverUrl);
	}

	private async request(path: string, body?: unknown) {
		const { token } = await this.auth.signJwt({
			agentId: this.receiver.runtimeId,
			capabilities: ["chats:list", "chats:read"],
		});
		const response = await this.fetcher(`${this.origin}/api/delivery/${path}`, {
			method: body ? "POST" : "GET",
			redirect: "manual",
			signal: AbortSignal.timeout(20_000),
			headers: {
				authorization: `Bearer ${token}`,
				accept: "application/json",
				...(body ? { "content-type": "application/json" } : {}),
			},
			...(body ? { body: JSON.stringify(body) } : {}),
		});
		const value = await boundedJson(response);
		if (!response.ok) throw responseFailure(response, value);
		return value;
	}

	private assertIdentity(value: { identityId: string; runtimeId: string }) {
		if (value.identityId !== this.receiver.identityId || value.runtimeId !== this.receiver.runtimeId)
			throw new DeliveryFailure(
				"Receiver credentials now identify a different runtime or identity. Enable a new receiver explicitly.",
				"receiver_identity_changed",
				"stop",
			);
	}
	async check() {
		this.assertIdentity(DeliveryIdentity.parse(await this.request("session")));
	}
	async discover(after: string | null) {
		const page = DeliverySourcePage.parse(
			await this.request(`sources${after ? `?after=${encodeURIComponent(after)}` : ""}`),
		);
		this.assertIdentity(page);
		return page;
	}
	async poll(sources: DeliveryCursor[]) {
		const response = DeliveryPollResponse.parse(
			await this.request("poll", { identityId: this.receiver.identityId, sources }),
		);
		this.assertIdentity(response);
		if (
			response.batches.length !== sources.length ||
			response.batches.some((batch, i) => {
				const source = sources[i];
				return (
					!source ||
					batch.source.chatId !== source.chatId ||
					batch.source.generation !== source.generation ||
					batch.start !== source.position
				);
			})
		)
			throw new DeliveryFailure(
				"Delivery response does not match the requested sources",
				"delivery_protocol_error",
				"stop",
			);
		return response.batches;
	}
}

async function boundedJson(response: Response): Promise<unknown> {
	const reader = response.body?.getReader();
	if (!reader) throw new DeliveryFailure("Delivery API returned an empty response", "delivery_protocol_error", "stop");
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > 256 * 1024)
				throw new DeliveryFailure("Delivery response exceeds the size limit", "delivery_protocol_error", "stop");
			chunks.push(value);
		}
		try {
			return JSON.parse(Buffer.concat(chunks).toString("utf8"));
		} catch {
			if (!response.ok) return {};
			throw new DeliveryFailure("Delivery API returned invalid JSON", "delivery_protocol_error", "stop");
		}
	} finally {
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}

function responseFailure(response: Response, value: unknown) {
	const error = (value && typeof value === "object" ? value : {}) as { error?: unknown; message?: unknown };
	const retry = [408, 425, 429].includes(response.status) || response.status >= 500;
	const retryHeader = response.headers.get("retry-after");
	const seconds = Number(retryHeader);
	const retryAfter =
		retryHeader && Number.isFinite(seconds)
			? seconds * 1000
			: Math.max(0, Date.parse(retryHeader ?? "") - Date.now());
	return new DeliveryFailure(
		typeof error.message === "string" ? error.message : `Delivery API returned ${response.status}`,
		typeof error.error === "string" ? error.error : "delivery_http_error",
		retry ? "retry" : "stop",
		Number.isFinite(retryAfter) ? retryAfter : 0,
	);
}

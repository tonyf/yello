import { lookup as dnsLookup } from "node:dns/promises";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { isIP } from "node:net";

export type WebhookAddress = { address: string; family: 4 | 6 };
export type WebhookResolver = (hostname: string) => Promise<WebhookAddress[]>;
export type WebhookRequest = (
	options: RequestOptions,
	onResponse: (response: { statusCode?: number; resume(): void }) => void,
) => {
	on(event: "error", listener: (error: Error) => void): void;
	end(body: string): void;
	destroy(error: Error): void;
};

const METADATA_HOSTNAMES = new Set(["metadata.google.internal"]);

export class WebhookDestinationError extends Error {
	constructor(message = "Webhook destination is not permitted") {
		super(message);
		this.name = "WebhookDestinationError";
	}
}

export function validateWebhookUrl(value: string) {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new WebhookDestinationError("Webhook URL is invalid");
	}
	if (url.protocol !== "https:") throw new WebhookDestinationError("Webhook URL must use HTTPS");
	if (url.username || url.password) throw new WebhookDestinationError("Webhook URL must not include credentials");
	if (!url.hostname) throw new WebhookDestinationError("Webhook URL must include a hostname");

	const hostname = normalizeHostname(url.hostname);
	if (hostname === "localhost" || hostname.endsWith(".localhost") || METADATA_HOSTNAMES.has(hostname)) {
		throw new WebhookDestinationError();
	}
	if (isIP(hostname) !== 0 && !isPublicIpAddress(hostname)) throw new WebhookDestinationError();
	return url;
}

export function isPublicIpAddress(address: string) {
	const family = isIP(address);
	if (family === 4) return isPublicIpv4(parseIpv4(address));
	if (family !== 6) return false;
	const words = parseIpv6(address);
	if (!words) return false;
	if (words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff) {
		return isPublicIpv4([(words[6] >> 8) & 0xff, words[6] & 0xff, (words[7] >> 8) & 0xff, words[7] & 0xff]);
	}
	const first = words[0];
	return !(
		words.every((word) => word === 0) ||
		(words.slice(0, 7).every((word) => word === 0) && words[7] === 1) ||
		(first & 0xfe00) === 0xfc00 ||
		(first & 0xffc0) === 0xfe80 ||
		(first & 0xff00) === 0xff00 ||
		(first & 0xffc0) === 0xfec0 ||
		(first === 0x0064 && words[1] === 0xff9b && words.slice(2, 6).every((word) => word === 0)) ||
		(first === 0x0064 && words[1] === 0xff9b && words[2] === 0x0001) ||
		(first === 0x0100 && words.slice(1, 4).every((word) => word === 0)) ||
		(first === 0x2001 && (words[1] & 0xfe00) === 0) ||
		(first === 0x2001 && words[1] === 0x0db8) ||
		first === 0x2002 ||
		(first === 0x3fff && (words[1] & 0xf000) === 0) ||
		first === 0x5f00 ||
		first === 0 ||
		(first & 0xe000) !== 0x2000
	);
}

export async function resolveWebhookDestination(urlValue: string, resolve: WebhookResolver = resolveHostname) {
	const url = validateWebhookUrl(urlValue);
	const hostname = normalizeHostname(url.hostname);
	const literalFamily = isIP(hostname);
	const addresses = literalFamily ? [{ address: hostname, family: literalFamily as 4 | 6 }] : await resolve(hostname);
	if (addresses.length === 0 || addresses.some(({ address }) => !isPublicIpAddress(address))) {
		throw new WebhookDestinationError();
	}
	return { url, address: addresses[0] as WebhookAddress };
}

export async function sendPinnedWebhookRequest(input: {
	url: string;
	headers: Record<string, string>;
	body: string;
	signal: AbortSignal;
	resolve?: WebhookResolver;
	request?: WebhookRequest;
}) {
	const destination = await new Promise<Awaited<ReturnType<typeof resolveWebhookDestination>>>((resolve, reject) => {
		const abort = () => reject(new DOMException("Webhook delivery timed out", "AbortError"));
		if (input.signal.aborted) return abort();
		input.signal.addEventListener("abort", abort, { once: true });
		void resolveWebhookDestination(input.url, input.resolve)
			.then(resolve, reject)
			.finally(() => {
				input.signal.removeEventListener("abort", abort);
			});
	});
	return new Promise<{ ok: boolean; status: number }>((resolve, reject) => {
		const request = (input.request ?? httpsRequest)(
			{
				protocol: "https:",
				hostname: destination.url.hostname,
				port: destination.url.port || undefined,
				path: `${destination.url.pathname}${destination.url.search}`,
				method: "POST",
				headers: input.headers,
				servername: normalizeHostname(destination.url.hostname),
				lookup: (_hostname, _options, callback) => {
					callback(null, destination.address.address, destination.address.family);
				},
			},
			(response) => {
				response.resume();
				const status = response.statusCode ?? 0;
				resolve({ ok: status >= 200 && status < 300, status });
			},
		);
		request.on("error", reject);
		const abort = () => request.destroy(new DOMException("Webhook delivery timed out", "AbortError"));
		if (input.signal.aborted) abort();
		else input.signal.addEventListener("abort", abort, { once: true });
		request.end(input.body);
	});
}

async function resolveHostname(hostname: string) {
	const results = await dnsLookup(hostname, { all: true, verbatim: true });
	return results.filter((result): result is WebhookAddress => result.family === 4 || result.family === 6);
}

function normalizeHostname(hostname: string) {
	return hostname.replace(/^\[(.*)\]$/, "$1").toLowerCase();
}

function parseIpv4(address: string) {
	return address.split(".").map(Number);
}

function isPublicIpv4(parts: number[]) {
	if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
	const [a, b, c] = parts as [number, number, number, number];
	return !(
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 0 && c === 0) ||
		(a === 192 && b === 0 && c === 2) ||
		(a === 192 && b === 31 && c === 196) ||
		(a === 192 && b === 52 && c === 193) ||
		(a === 192 && b === 88 && c === 99) ||
		(a === 192 && b === 168) ||
		(a === 192 && b === 175 && c === 48) ||
		(a === 198 && (b === 18 || b === 19)) ||
		(a === 198 && b === 51 && c === 100) ||
		(a === 203 && b === 0 && c === 113) ||
		a >= 224
	);
}

function parseIpv6(address: string) {
	const [head = "", tail = "", ...extra] = address.split("::");
	if (extra.length > 0) return null;
	const left = head ? head.split(":") : [];
	const right = tail ? tail.split(":") : [];
	const parse = (part: string) => (/^[0-9a-f]{1,4}$/i.test(part) ? Number.parseInt(part, 16) : Number.NaN);
	const leftWords = left.map(parse);
	const rightWords = right.map(parse);
	if ([...leftWords, ...rightWords].some(Number.isNaN)) return null;
	const missing = 8 - leftWords.length - rightWords.length;
	if ((address.includes("::") && missing < 1) || (!address.includes("::") && missing !== 0)) return null;
	return [...leftWords, ...Array.from({ length: missing }, () => 0), ...rightWords];
}

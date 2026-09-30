import { lookup } from "node:dns/promises";
import type { ClientRequest, IncomingMessage } from "node:http";
import { request as httpsRequest, type RequestOptions } from "node:https";
import { BlockList, isIP } from "node:net";
import type { Duplex } from "node:stream";
import { checkServerIdentity } from "node:tls";
import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import { z } from "zod";

type Address = { address: string; family: number };

type TransportDependencies = {
	resolve: (hostname: string) => Promise<Address[]>;
	request: (options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
};

const limitsSchema = z.object({
	methods: z.array(z.enum(["GET", "HEAD", "POST"])).min(1),
	requestBytes: z.number().int().min(0).max(262_144),
	responseBytes: z.number().int().min(0).max(65_536),
	timeoutMs: z.number().int().min(1).max(10_000),
});

const specialAddresses = { ipv4: new BlockList(), ipv6: new BlockList() };

// IANA currently allocates global IPv6 unicast only within 2000::/3.
const globalIpv6 = new BlockList();

globalIpv6.addSubnet("2000::", 3, "ipv6");

// The pinned provider already rejects private/reserved ranges. These remaining
// IANA special-purpose assignments must also be refused at this network boundary.
for (const [address, prefix, family] of [
	["192.31.196.0", 24, "ipv4"],
	["192.52.193.0", 24, "ipv4"],
	["192.175.48.0", 24, "ipv4"],
	["2001::", 23, "ipv6"],
	["2002::", 16, "ipv6"],
	["2620:4f:8000::", 48, "ipv6"],
] as const)
	specialAddresses[family].addSubnet(address, prefix, family);

export function isPublicHttpsAddress(address: string): boolean {
	const family = isIP(address);

	return (
		family !== 0 &&
		(family === 4 || globalIpv6.check(address, "ipv6")) &&
		isPublicRoutableHost(address) &&
		!specialAddresses[family === 4 ? "ipv4" : "ipv6"].check(address, family === 4 ? "ipv4" : "ipv6")
	);
}

function headersFrom(response: IncomingMessage): Headers {
	const headers = new Headers();

	for (const [name, value] of Object.entries(response.headers)) {
		if (Array.isArray(value)) for (const entry of value) headers.append(name, entry);
		else if (value !== undefined) headers.append(name, value);
	}

	return headers;
}

async function waitForResolution(pending: Promise<Address[]>, signal: AbortSignal): Promise<Address[]> {
	signal.throwIfAborted();

	return new Promise((resolve, reject) => {
		const aborted = () => reject(signal.reason);
		signal.addEventListener("abort", aborted, { once: true });
		pending.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
	});
}

async function readRequestBody(input: Request, limit: number, signal: AbortSignal): Promise<Buffer | undefined> {
	if (!input.body) return undefined;

	const reader = input.body.getReader();
	const chunks: Buffer[] = [];
	let bytes = 0;
	// Cancellation cannot authorize progress: the primary abort/limit error still
	// rejects the operation even if a caller's stream rejects its cleanup callback.
	const cancel = () => void reader.cancel(signal.reason).catch(() => {});
	signal.addEventListener("abort", cancel, { once: true });

	try {
		signal.throwIfAborted();

		for (;;) {
			const chunk = await reader.read();
			signal.throwIfAborted();

			if (chunk.done) return Buffer.concat(chunks);

			bytes += chunk.value.byteLength;

			if (bytes > limit) {
				void reader.cancel("public_https_request_too_large").catch(() => {});
				throw new TypeError("public_https_request_too_large");
			}

			chunks.push(Buffer.from(chunk.value));
		}
	} finally {
		signal.removeEventListener("abort", cancel);
		reader.releaseLock();
	}
}

/** Trusted application wiring only; callers never supply DNS or TLS policy through tool arguments. */
export function createPublicHttpsTransport(dependencies?: Partial<TransportDependencies>) {
	const resolve = dependencies?.resolve ?? ((hostname: string) => lookup(hostname, { all: true, verbatim: true }));
	const request = dependencies?.request ?? httpsRequest;

	return async (
		input: Request,
		limits: { methods: readonly string[]; requestBytes: number; responseBytes: number; timeoutMs: number },
	) => {
		const url = new URL(input.url);
		const hostname = url.hostname.replace(/^\[|\]$/g, "");

		if (url.protocol !== "https:" || url.username || url.password || url.hash || !isPublicRoutableHost(hostname))
			throw new TypeError("public_https_target_required");

		const policy = limitsSchema.safeParse(limits);

		if (!policy.success) throw new TypeError("public_https_limits_invalid");

		const { methods, requestBytes, responseBytes, timeoutMs } = policy.data;

		if (!methods.some((method) => method === input.method)) throw new TypeError("public_https_method_not_allowed");

		const controller = new AbortController();
		const timeout = setTimeout(() => controller.abort(new Error("public_https_deadline_exceeded")), timeoutMs);
		const signal = AbortSignal.any([input.signal, controller.signal]);

		try {
			signal.throwIfAborted();
			const body = await readRequestBody(input, requestBytes, signal);

			const addresses = await waitForResolution(resolve(hostname), signal);
			const [pinned] = addresses;

			if (
				!pinned ||
				addresses.some((entry) => isIP(entry.address) !== entry.family || !isPublicHttpsAddress(entry.address))
			)
				throw new TypeError("public_https_dns_not_public");

			signal.throwIfAborted();
			const headers = Object.fromEntries(input.headers.entries());
			headers.host = url.host;
			headers.connection = "close";
			delete headers["transfer-encoding"];
			delete headers["content-length"];

			if (body) headers["content-length"] = String(body.length);

			const options: RequestOptions = {
				hostname: pinned.address,
				family: pinned.family,
				port: url.port || 443,
				path: `${url.pathname}${url.search}`,
				method: input.method,
				headers,
				agent: false,
				maxHeaderSize: 16_384,
				rejectUnauthorized: true,
				servername: isIP(hostname) === 0 ? hostname : undefined,
				checkServerIdentity: (_name, certificate) => checkServerIdentity(hostname, certificate),
				signal,
			};

			// The literal-IP hostname avoids a second DNS lookup on Bun as well as Node.
			// Do not replace this with a validated hostname passed to global fetch.
			return await new Promise<Response>((fulfilled, rejected) => {
				const outgoing = request(options, (response) => {
					const status = response.statusCode;

					if (status === undefined || !Number.isInteger(status) || status < 200 || status > 599) {
						response.destroy();
						rejected(new TypeError("public_https_invalid_status"));

						return;
					}

					if (status >= 300 && status < 400 && status !== 304) {
						response.destroy();
						rejected(new TypeError("public_https_redirect_forbidden"));

						return;
					}

					let bytes = 0;
					const chunks: Buffer[] = [];

					response.on("data", (chunk: Buffer) => {
						bytes += chunk.length;

						if (bytes > responseBytes) {
							rejected(new TypeError("public_https_response_too_large"));
							response.destroy();

							return;
						}

						chunks.push(chunk);
					});
					response.once("error", rejected);
					response.once("aborted", () => rejected(new Error("public_https_response_aborted")));
					response.once("end", () => {
						const forbiddenBody = input.method === "HEAD" || [204, 205, 304].includes(status);

						try {
							fulfilled(
								new Response(forbiddenBody ? null : Buffer.concat(chunks), {
									status,
									headers: headersFrom(response),
								}),
							);
						} catch (error) {
							rejected(error);
						}
					});
				});

				outgoing.once("error", rejected);
				outgoing.once("upgrade", (_response: IncomingMessage, socket: Duplex) => {
					socket.destroy();
					rejected(new TypeError("public_https_upgrade_forbidden"));
				});
				outgoing.end(body);
			});
		} finally {
			clearTimeout(timeout);
		}
	};
}

export const requestPublicHttps = createPublicHttpsTransport();

/** CIMD and metadata-owned JWKS use the same pinned, bounded HTTPS boundary. */
export function fetchHostedClientMetadata(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	return requestPublicHttps(new Request(input, init), {
		methods: ["GET", "HEAD"],
		requestBytes: 0,
		responseBytes: 65_536,
		timeoutMs: 5_000,
	});
}

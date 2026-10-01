import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { createPublicHttpsTransport, fetchHostedClientMetadata, isPublicHttpsAddress } from "./public-https";
import { probePublicHttpsRuntime } from "./public-https.fixture";

const limits = { methods: ["GET", "POST"], requestBytes: 16, responseBytes: 64, timeoutMs: 50 };

test.each([
	"0.0.0.0",
	"127.0.0.1",
	"10.0.0.1",
	"172.16.0.1",
	"192.168.0.1",
	"100.64.0.1",
	"169.254.169.254",
	"192.0.0.9",
	"192.0.2.1",
	"198.18.0.1",
	"198.51.100.1",
	"203.0.113.1",
	"224.0.0.1",
	"255.255.255.255",
	"192.31.196.1",
	"192.52.193.1",
	"192.175.48.1",
	"::",
	"::1",
	"::ffff:127.0.0.1",
	"::ffff:8.8.8.8",
	"fc00::1",
	"fe80::1",
	"ff02::1",
	"64:ff9b::808:808",
	"64:ff9b:1::1",
	"100::1",
	"100:0:0:1::1",
	"2001:20::1",
	"2001:db8::1",
	"2002:0808:0808::1",
	"2620:4f:8000::1",
	"3fff::1",
	"5f00::1",
	"4000::1",
	"8000::1",
	"fe00::1",
	"0100:0000:0000:0002::1",
	"not-an-ip",
])("refuses special-use address %s", (address) => {
	expect(isPublicHttpsAddress(address)).toBe(false);
});

test.each(["8.8.8.8", "1.1.1.1", "93.184.216.34", "2001:4860:4860::8888", "2606:4700:4700::1111"])(
	"permits public address %s",
	(address) => expect(isPublicHttpsAddress(address)).toBe(true),
);

test.each([
	"http://public.test/x",
	"https://localhost/x",
	"https://metadata.google.internal/x",
	"https://127.1/x",
	"https://[::1]/x",
	"https://public.test/x#fragment",
])("rejects %s before resolution or connection", async (url) => {
	const resolve = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);
	const connect = vi.fn();
	const transport = createPublicHttpsTransport({ resolve, request: connect });

	await expect(transport(new Request(url), limits)).rejects.toThrow("public_https_target_required");
	expect(resolve).not.toHaveBeenCalled();
	expect(connect).not.toHaveBeenCalled();
});

test.each([
	[],
	[
		{ address: "8.8.8.8", family: 4 },
		{ address: "127.0.0.1", family: 4 },
	],
	[
		{ address: "2001:4860:4860::8888", family: 6 },
		{ address: "fc00::1", family: 6 },
	],
	[
		{ address: "2001:4860:4860::8888", family: 6 },
		{ address: "4000::1", family: 6 },
	],
	[{ address: "8.8.8.8", family: 6 }],
	[{ address: "public.test", family: 0 }],
])("refuses the complete DNS answer set %j", async (...addresses) => {
	const connect = vi.fn();
	const transport = createPublicHttpsTransport({ resolve: async () => addresses, request: connect });

	await expect(transport(new Request("https://public.test/path"), limits)).rejects.toThrow(
		"public_https_dns_not_public",
	);
	expect(connect).not.toHaveBeenCalled();
});

test("an aborted or stalled DNS lookup cannot proceed to a connection", async () => {
	const connect = vi.fn();
	const resolve = vi.fn(() => new Promise<{ address: string; family: number }[]>(() => {}));
	const transport = createPublicHttpsTransport({ resolve, request: connect });

	await expect(transport(new Request("https://public.test/path"), limits)).rejects.toThrow(
		"public_https_deadline_exceeded",
	);
	expect(resolve).toHaveBeenCalledTimes(1);
	expect(connect).not.toHaveBeenCalled();
	const signal = AbortSignal.abort(new Error("caller_cancelled"));

	await expect(transport(new Request("https://public.test/path", { signal }), limits)).rejects.toThrow(
		"caller_cancelled",
	);
	expect(resolve).toHaveBeenCalledTimes(1);
});

test("request bodies are bounded before DNS and stalled bodies honor the total deadline", async () => {
	const resolve = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);
	const transport = createPublicHttpsTransport({ resolve, request: vi.fn() });

	await expect(
		transport(new Request("https://public.test/path", { method: "POST", body: "x".repeat(17) }), limits),
	).rejects.toThrow("public_https_request_too_large");
	const cancel = vi.fn();
	const body = new ReadableStream({ cancel });
	const input = new Request("https://public.test/path", { method: "POST", body, duplex: "half" } as RequestInit);

	await expect(transport(input, limits)).rejects.toThrow("public_https_deadline_exceeded");
	expect(cancel).toHaveBeenCalledTimes(1);
	expect(resolve).not.toHaveBeenCalled();
});

test("metadata-owned resources retain HTTPS and GET/HEAD policy", async () => {
	await expect(fetchHostedClientMetadata("https://public.test/client.json", { method: "POST" })).rejects.toThrow(
		"public_https_method_not_allowed",
	);
	await expect(fetchHostedClientMetadata("http://public.test/client.json")).rejects.toThrow(
		"public_https_target_required",
	);
});

test.each([
	{ requestBytes: NaN },
	{ requestBytes: 262_145 },
	{ responseBytes: Infinity },
	{ responseBytes: -1 },
	{ timeoutMs: 0 },
	{ timeoutMs: 10_001 },
	{ methods: ["CONNECT"] },
])("invalid transport limits %j fail before DNS", async (patch) => {
	const resolve = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);
	const transport = createPublicHttpsTransport({ resolve, request: vi.fn() });

	await expect(transport(new Request("https://public.test/path"), { ...limits, ...patch })).rejects.toThrow(
		"public_https_limits_invalid",
	);
	expect(resolve).not.toHaveBeenCalled();
});

test("late DNS completion after cancellation never opens a connection", async () => {
	let finish: ((addresses: { address: string; family: number }[]) => void) | undefined;

	const resolution = new Promise<{ address: string; family: number }[]>((resolve) => {
		finish = resolve;
	});

	const connect = vi.fn();
	const transport = createPublicHttpsTransport({ resolve: () => resolution, request: connect });

	await expect(transport(new Request("https://public.test/path"), limits)).rejects.toThrow(
		"public_https_deadline_exceeded",
	);

	finish?.([{ address: "8.8.8.8", family: 4 }]);
	await resolution;
	expect(connect).not.toHaveBeenCalled();
});

test("stream cleanup failure cannot turn an aborted body into a send", async () => {
	const resolve = vi.fn(async () => [{ address: "8.8.8.8", family: 4 }]);

	const body = new ReadableStream({
		cancel: () => {
			throw new Error("synthetic_cleanup_failure");
		},
	});

	const input = new Request("https://public.test/path", { method: "POST", body, duplex: "half" } as RequestInit);
	const transport = createPublicHttpsTransport({ resolve, request: vi.fn() });

	await expect(transport(input, limits)).rejects.toThrow("public_https_deadline_exceeded");

	expect(resolve).not.toHaveBeenCalled();
});

let directory: string;

let key: string;

let certificate: string;

beforeAll(async () => {
	directory = await mkdtemp(join(tmpdir(), "yello-transport-"));
	key = join(directory, "synthetic-key.pem");
	certificate = join(directory, "synthetic-cert.pem");
	execFileSync(
		"openssl",
		[
			"req",
			"-x509",
			"-newkey",
			"rsa:2048",
			"-nodes",
			"-keyout",
			key,
			"-out",
			certificate,
			"-subj",
			"/CN=transport.test",
			"-addext",
			"subjectAltName=DNS:transport.test",
			"-days",
			"1",
		],
		{ stdio: "ignore" },
	);
});

afterAll(async () => {
	await rm(directory, { recursive: true, force: true });
});

test("Node uses pinned IP, original TLS identity, exact bytes, bounded response, and no redirects", async () => {
	expect(await probePublicHttpsRuntime(key, certificate)).toEqual({
		exactBytes: true,
		dnsPinned: true,
		hostAndSni: true,
		wrongCertificateRejected: true,
		redirectRejected: true,
		responseBounded: true,
		headBodyAbsent: true,
		deadlineClosedConnection: true,
		upgradeRejected: true,
		cacheValidationPreserved: true,
		untrustedCertificateRejected: true,
		invalidPeerStatusRejected: true,
		dualStackFallback: true,
		stalledHandshakeFallback: true,
		postHandshakeNoRetry: true,
		fallbackDeadlineShared: true,
		fallbackCancellation: true,
	});
});

test("the production Bun runtime enforces the same real TLS boundary", () => {
	const fixture = fileURLToPath(new URL("./public-https.fixture.ts", import.meta.url));
	const output = execFileSync("bun", [fixture, key, certificate], { encoding: "utf8", timeout: 10_000 });

	expect(JSON.parse(output)).toEqual({
		exactBytes: true,
		dnsPinned: true,
		hostAndSni: true,
		wrongCertificateRejected: true,
		redirectRejected: true,
		responseBounded: true,
		headBodyAbsent: true,
		deadlineClosedConnection: true,
		upgradeRejected: true,
		cacheValidationPreserved: true,
		untrustedCertificateRejected: true,
		invalidPeerStatusRejected: true,
		dualStackFallback: true,
		stalledHandshakeFallback: true,
		postHandshakeNoRetry: true,
		fallbackDeadlineShared: true,
		fallbackCancellation: true,
	});
});

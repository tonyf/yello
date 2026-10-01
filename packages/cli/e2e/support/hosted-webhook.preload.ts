import { mock } from "bun:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { request as httpsRequest } from "node:https";
import { resolve } from "node:path";
import { createPublicHttpsTransport, isPublicHttpsAddress } from "../../../server/src/features/mcp/public-https";

// Loaded only by the disposable E2E child. Production routing and TLS policy are unchanged.
assert.equal(process.env.NODE_ENV, "e2e");

const port = Number(process.env.YELLO_E2E_HOSTED_CALLBACK_PORT);

assert(Number.isInteger(port) && port > 0 && port < 65536);

const certificatePath = process.env.YELLO_E2E_HOSTED_CALLBACK_CA;

assert(certificatePath);

const certificate = readFileSync(certificatePath);

const transport = createPublicHttpsTransport({
	resolve: async (hostname) => {
		assert.equal(hostname, "receiver.test");

		return [{ address: "93.184.216.34", family: 4 }];
	},
	request: (options, callback) => {
		assert.equal(options.hostname, "93.184.216.34");
		assert.equal(options.rejectUnauthorized, true);
		assert.equal(options.servername, "receiver.test");

		return httpsRequest({ ...options, hostname: "127.0.0.1", port, ca: certificate }, callback);
	},
});

mock.module(resolve(import.meta.dir, "../../../server/src/features/mcp/public-https.ts"), () => ({
	createPublicHttpsTransport,
	isPublicHttpsAddress,
	requestPublicHttps: transport,
}));

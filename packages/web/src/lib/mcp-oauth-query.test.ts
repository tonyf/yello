import { expect, test } from "vitest";
import { preserveMcpOAuthQuery } from "./mcp-oauth-query";
import { roundTripMcpOAuthQuery } from "./mcp-oauth-query.fixture";

test("router entry and SPA continuations retain repeated, numeric, and escaped signed parameters", async () => {
	const query =
		"ba_param=client_id&ba_param=nonce&nonce=00123&state=hello%2Bworld&scope=profile%3Aread+offline_access&sig=a%2Fb%3D";

	expect(await roundTripMcpOAuthQuery(query)).toEqual(Array(8).fill(query));
});

test("ordinary application search parameters keep the shared router behavior", () => {
	const url = new URL("https://web.test/chats?filter=00123&tag=a&tag=b");
	expect(preserveMcpOAuthQuery({ url }).href).toBe(url.href);
});

import { createAuthClient } from "better-auth/client";
import { deviceAuthorizationClient } from "better-auth/client/plugins";
import { z } from "zod";
import type { FileHumanCredentialStorage } from "@/lib/human-auth-storage";
import { CliError } from "@/lib/json-output";
import { requestScope } from "@/lib/request";
import { withYelloTracing } from "@/lib/telemetry";

export const HUMAN_DEVICE_CLIENT_ID = "yello-cli";

export const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

const humanAuthFailure = z.object({
	error: z.string().optional().catch(undefined),
	error_description: z.string().optional().catch(undefined),
	code: z.string().optional().catch(undefined),
	message: z.string().optional().catch(undefined),
	status: z.number().optional().catch(undefined),
});

export function humanAuthError(cause: unknown, fallback: string): CliError {
	const details = humanAuthFailure.safeParse(cause).data;
	const code = details?.error ?? details?.code ?? "human_auth_error";
	const message = details?.error_description ?? details?.message ?? fallback;

	return new CliError(message, code, details?.status, cause);
}

export function createHumanAuthClient(storage: FileHumanCredentialStorage, serverUrl: string, timeoutMs = 10_000) {
	return createAuthClient({
		baseURL: serverUrl,
		plugins: [deviceAuthorizationClient()],
		fetchOptions: {
			customFetchImpl: withYelloTracing(globalThis.fetch, serverUrl),
			timeout: timeoutMs,
			signal: requestScope.getStore(),
			auth: {
				type: "Bearer",
				token: () => storage.get(serverUrl)?.accessToken ?? "",
			},
			onSuccess: ({ response }) => {
				const rotatedToken = response.headers.get("set-auth-token");
				const current = storage.get(serverUrl);

				if (!rotatedToken || !current) return;
				storage.set(serverUrl, { ...current, accessToken: rotatedToken });
			},
		},
	});
}

export type HumanAuthClient = ReturnType<typeof createHumanAuthClient>;

type HumanToken = {
	access_token: string;
	token_type: string;
	expires_in: number;
};

type HumanTokenRequest = {
	grant_type: typeof DEVICE_GRANT_TYPE;
	device_code: string;
	client_id: typeof HUMAN_DEVICE_CLIENT_ID;
};

type HumanTokenPoller = (request: HumanTokenRequest) => Promise<{
	data?: HumanToken | null;
	error?: unknown;
}>;

type PollControls = {
	now?: () => number;
	sleep?: (milliseconds: number) => Promise<void>;
};

export async function pollForHumanToken(
	tokenRequest: HumanTokenPoller,
	deviceCode: string,
	initialIntervalSeconds: number,
	expiresAt: number,
	controls: PollControls = {},
): Promise<HumanToken> {
	const now = controls.now ?? Date.now;
	const sleep = controls.sleep ?? Bun.sleep;
	let intervalSeconds = initialIntervalSeconds;

	for (;;) {
		if (now() >= expiresAt) {
			throw new CliError("The device authorization request expired.", "expired_token");
		}

		await sleep(Math.max(0, intervalSeconds) * 1000);

		if (now() >= expiresAt) {
			throw new CliError("The device authorization request expired.", "expired_token");
		}

		let result: Awaited<ReturnType<HumanTokenPoller>>;

		try {
			result = await tokenRequest({
				grant_type: DEVICE_GRANT_TYPE,
				device_code: deviceCode,
				client_id: HUMAN_DEVICE_CLIENT_ID,
			});
		} catch (error) {
			throw humanAuthError(error, "Unable to poll for human authorization.");
		}

		if (result.data?.access_token) return result.data;
		const error = humanAuthFailure.safeParse(result.error).data;

		switch (error?.error) {
			case "authorization_pending":
				continue;
			case "slow_down":
				intervalSeconds += 5;
				continue;
			default:
				throw humanAuthError(result.error, "Human authorization failed.");
		}
	}
}

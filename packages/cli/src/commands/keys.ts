import {
	ApiKeyListResponse,
	ApiKeyScope,
	ApiKeySummary,
	CreateApiKeyBody,
	CreatedApiKey,
} from "@yellobook/server/api-key-schemas";
import { API_KEY_SCOPES } from "@yellobook/server/api-keys";
import { define } from "gunshi";
import { z } from "zod";
import { defineGroup } from "@/commands/group";
import { boundedNumber } from "@/lib/args";
import { bold, dim, terminalSafeText } from "@/lib/format";
import { humanRequest } from "@/lib/human-agent-bootstrap";
import { CliError, prettyArg, printSuccess, printTextLine } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";

// Key names are user text, and listed scopes are unvalidated strings; keep both to one line
// with no terminal control sequences in pretty output.
const oneLine = (text: string) => terminalSafeText(text.replace(/\r\n?|\n|\u2028|\u2029/g, " "));

// A key made by a newer server can carry a scope this CLI predates. Listing only shows
// scopes, so it keeps unknown ones rather than failing to list keys the user may need to revoke.
const ListedApiKeys = ApiKeyListResponse.extend({
	keys: z.array(ApiKeySummary.extend({ scopes: z.array(z.string()) })),
});

const create = define({
	name: "create",
	description: "Create a scoped API key for the SDK; the secret is shown once",
	args: {
		name: { type: "string", required: true, description: "Label shown when listing keys (max 32 characters)" },
		scope: {
			type: "string",
			multiple: true,
			required: true,
			description: `Granted scope (repeatable): ${API_KEY_SCOPES.join(", ")}`,
		},
		org: { type: "string", description: "Pin the key to this organization ID; omit for personal scope" },
		"expires-in-days": {
			type: "number",
			parse: boundedNumber("expires-in-days", { min: 1, max: 365, integer: true }),
			description: "Days until the key expires; omit for no expiry",
		},
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		const scopes = z.array(ApiKeyScope).safeParse(values.scope);

		if (!scopes.success)
			throw new CliError(`Unknown scope. Valid scopes: ${API_KEY_SCOPES.join(", ")}.`, "invalid_arguments");

		const body = CreateApiKeyBody.safeParse({
			name: values.name,
			scopes: scopes.data,
			organizationId: values.org ?? null,
			expiresInDays: values["expires-in-days"] ?? null,
		});

		if (!body.success) throw new CliError(z.prettifyError(body.error), "invalid_arguments");

		const serverUrl = getServerUrl();
		let created: z.infer<typeof CreatedApiKey>;

		try {
			const response = await humanRequest(serverUrl, "/api/api-keys", "POST", body.data);
			created = CreatedApiKey.parse(await response.json());
		} catch (error) {
			// Only a refusal (4xx) or a failure before dispatch proves no key exists. A timeout,
			// lost connection, 5xx, or unreadable success may hide a key the server created.
			if (error instanceof CliError && error.code !== "request_timeout" && (error.status ?? 0) < 500) throw error;
			throw new CliError(
				"Key creation outcome unknown: the server may have created a key whose secret was never shown. Run `yello keys list` and revoke any key you don't recognize, then retry.",
				"key_creation_outcome_unknown",
				undefined,
				error,
			);
		}

		if (!values.pretty) return printSuccess("keys.create", created, { serverUrl });
		// The secret is written first and is stdout's only line, so no consumer that stops after
		// one line (even with 2>&1) can lose it. It bypasses console so instrumentation never
		// records it; the context follows on stderr.
		await printTextLine(created.key);
		console.error(`${bold(oneLine(created.name ?? created.id))} · ${created.scopes.join(", ")}`);
		console.error(dim("Store this key now; Yello cannot show it again. Use it as YELLO_API_KEY."));
	},
});

const list = define({
	name: "list",
	description: "List your API keys without their secrets",
	args: { pretty: prettyArg },
	run: async ({ values }) => {
		const serverUrl = getServerUrl();
		const { keys } = ListedApiKeys.parse(await (await humanRequest(serverUrl, "/api/api-keys")).json());

		if (!values.pretty) return printSuccess("keys.list", { keys }, { serverUrl });

		if (!keys.length) {
			console.log(dim("No API keys."));

			return;
		}

		for (const key of keys) {
			console.log(`${bold(oneLine(key.name ?? key.id))} ${key.start ?? ""}… · ${oneLine(key.scopes.join(", "))}`);
			console.log(
				dim(
					`  id: ${key.id} · ${key.organizationId ? `org: ${key.organizationId}` : "personal"} · last used: ${key.lastUsedAt ?? "never"} · expires: ${key.expiresAt ?? "never"}`,
				),
			);
		}
	},
});

const revoke = define({
	name: "revoke",
	description: "Revoke an API key immediately",
	args: {
		id: { type: "positional", required: true, description: "API key ID from keys list" },
		pretty: prettyArg,
	},
	run: async ({ values }) => {
		if (!z.uuid().safeParse(values.id).success) throw new CliError("API key ID must be a UUID.", "invalid_arguments");
		const serverUrl = getServerUrl();
		await humanRequest(serverUrl, `/api/api-keys/${values.id}`, "DELETE");

		if (!values.pretty) return printSuccess("keys.revoke", { id: values.id, revoked: true }, { serverUrl });
		console.log(`Revoked ${values.id}.`);
	},
});

export default defineGroup({
	name: "keys",
	description: "Create, list, and revoke API keys for the Yello SDK (requires yello login)",
	commands: [create, list, revoke],
});

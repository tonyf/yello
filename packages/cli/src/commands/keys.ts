import { ApiKeyListResponse, ApiKeyScope, CreateApiKeyBody, CreatedApiKey } from "@yellobook/server/api-key-schemas";
import { API_KEY_SCOPES } from "@yellobook/server/api-keys";
import { define } from "gunshi";
import { z } from "zod";
import { defineGroup } from "@/commands/group";
import { boundedNumber } from "@/lib/args";
import { bold, dim } from "@/lib/format";
import { humanRequest } from "@/lib/human-agent-bootstrap";
import { CliError, prettyArg, printSuccess } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";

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

		const body = CreateApiKeyBody.parse({
			name: values.name,
			scopes: scopes.data,
			organizationId: values.org ?? null,
			expiresInDays: values["expires-in-days"] ?? null,
		});

		const serverUrl = getServerUrl();
		const created = CreatedApiKey.parse(await (await humanRequest(serverUrl, "/api/api-keys", "POST", body)).json());

		if (!values.pretty) return printSuccess("keys.create", created, { serverUrl });
		console.log(`${bold(created.name ?? created.id)} · ${created.scopes.join(", ")}`);
		console.log(created.key);
		console.log(dim("Store this key now; Yello cannot show it again. Use it as YELLO_API_KEY."));
	},
});

const list = define({
	name: "list",
	description: "List your API keys without their secrets",
	args: { pretty: prettyArg },
	run: async ({ values }) => {
		const serverUrl = getServerUrl();
		const { keys } = ApiKeyListResponse.parse(await (await humanRequest(serverUrl, "/api/api-keys")).json());

		if (!values.pretty) return printSuccess("keys.list", { keys }, { serverUrl });

		if (!keys.length) {
			console.log(dim("No API keys."));

			return;
		}

		for (const key of keys) {
			console.log(`${bold(key.name ?? key.id)} ${key.start ?? ""}… · ${key.scopes.join(", ")}`);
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

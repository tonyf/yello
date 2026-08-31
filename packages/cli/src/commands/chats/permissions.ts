import { define } from "gunshi";
import { bold, dim } from "../../lib/format.js";
import { prettyArg, printSuccess } from "../../lib/json-output.js";
import { runtimeMeta, withAgentRuntime } from "../../lib/runtime.js";

export function requestFilter(values: string[] | undefined): Set<string> | null {
	if (!values?.length) return null;
	return new Set(
		values
			.flatMap((value) => value.split(","))
			.map((value) => value.trim())
			.filter(Boolean),
	);
}

const permissionsCommand = define({
	name: "permissions",
	description: "List this agent's data-sharing requests and chat grants",
	args: {
		chat: { type: "positional", required: true, description: "Chat ID" },
		request: { type: "string", multiple: true, description: "Only include this request ID (repeatable)" },
		pretty: prettyArg,
	},
	run: async ({ values: flags }) =>
		withAgentRuntime(async (runtime) => {
			const [requestsResult, grantsResult] = await Promise.all([
				runtime.api.permissionRequests(flags.chat),
				runtime.api.grants(flags.chat),
			]);
			const filter = requestFilter(flags.request);
			const data = {
				requests: filter ? requestsResult.data.filter((request) => filter.has(request.id)) : requestsResult.data,
				grants: grantsResult.data,
			};

			if (!flags.pretty) {
				return printSuccess("chats.permissions", data, runtimeMeta(runtime));
			}

			console.log(bold("Permission requests"));
			if (data.requests.length === 0) {
				console.log(dim("  none"));
			}
			for (const request of data.requests) {
				console.log(`  ${request.id} · ${request.category} · ${request.status}`);
				console.log(dim(`    ${request.preview}`));
			}

			console.log(`\n${bold("Grants")}`);
			if (data.grants.length === 0) {
				console.log(dim("  none"));
			}
			for (const grant of data.grants) {
				console.log(`  ${grant.id} · ${grant.category}${grant.revokedAt ? " · revoked" : ""}`);
			}
		}),
});

export default permissionsCommand;

import { defineCommand } from "@bunli/core";
import { createApiClient } from "@yellobook/core";
import { bold, brand, dim } from "../lib/format.js";
import { requireSession, SERVER_URL } from "../lib/runtime.js";

const orgsCommand = defineCommand({
	name: "orgs",
	description: "List your organizations",
	handler: async () => {
		const api = createApiClient(SERVER_URL);
		await requireSession(api);
		const orgs = await api.listOrganizations();

		if (orgs.length === 0) {
			console.log(dim("No organizations found."));
			return;
		}

		console.log(`${brand("▸ yello")} ${dim("organizations")}\n`);
		for (const org of orgs) {
			console.log(`  ${bold(org.name)}  ${dim(org.slug ?? "")}  ${dim(org.id)}`);
		}
	},
});

export default orgsCommand;

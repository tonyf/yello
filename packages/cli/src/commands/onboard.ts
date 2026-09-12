import { define } from "gunshi";
import { CliError } from "@/lib/json-output";
import { getServerUrl } from "@/lib/runtime";

const onboardCommand = define({
	name: "onboard",
	description: "Fetch and print the onboarding guide as Markdown",
	examples: "$ yello onboard",
	run: async () => {
		const url = `${getServerUrl()}/onboarding.md`;
		let markdown: string;

		try {
			const response = await fetch(url, {
				redirect: "follow",
				signal: AbortSignal.timeout(30_000),
			});

			if (!response.ok) {
				throw new CliError(
					`Could not download the Yello onboarding guide (HTTP ${response.status}).`,
					"onboard_failed",
					response.status,
				);
			}

			markdown = await response.text();

			if (!markdown.trim()) {
				throw new CliError("The Yello onboarding guide is empty.", "onboard_failed");
			}
		} catch (error) {
			if (error instanceof CliError) throw error;
			throw new CliError(
				`Could not download the Yello onboarding guide: ${error instanceof Error ? error.message : String(error)}`,
				"onboard_failed",
			);
		}

		process.stdout.write(markdown);
	},
});

export default onboardCommand;

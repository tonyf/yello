import { CopyIcon } from "lucide-react";
import { toast } from "sonner";
import { docsHref } from "@/lib/app-href";
import { AGENT_ONBOARDING_URL, SETUP_GUIDE_URL } from "@/lib/setup-commands";

export function AgentSetupLink() {
	async function copy() {
		try {
			await navigator.clipboard.writeText(AGENT_ONBOARDING_URL);
			toast.success("Link copied");
		} catch {
			toast.error("Couldn't copy. Select the link and copy it manually.");
		}
	}

	return (
		<div className="landing-agent-setup">
			<p>Paste this link in your agent chat</p>
			<button type="button" onClick={() => void copy()} aria-label="Copy agent setup link">
				<span>{AGENT_ONBOARDING_URL}</span>
				<CopyIcon aria-hidden="true" />
			</button>
			<p>
				Your agent will handle setup. <a href={docsHref(SETUP_GUIDE_URL)}>Or, setup manually</a>
			</p>
		</div>
	);
}

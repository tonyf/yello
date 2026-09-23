import { CopyIcon } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";
import { AGENT_ONBOARDING_URL, SETUP_GUIDE_URL } from "@/lib/setup-commands";

/** Plain-markup version of the agent setup link, styled by the landing terminal CSS. */
export function AgentSetupLink() {
	const id = useId();

	async function copy() {
		try {
			await navigator.clipboard.writeText(AGENT_ONBOARDING_URL);
			toast.success("Link copied");
		} catch {
			toast.error("Couldn't copy. Select the link and copy it manually.");
		}
	}

	return (
		<div>
			<p className="landing-terminal-comment">
				<label htmlFor={id}>Paste this link in your agent chat</label>
			</p>
			<div className="landing-command">
				<code>
					<span className="min-w-0 flex-1 text-left break-all select-text">{AGENT_ONBOARDING_URL}</span>
				</code>
				<button
					id={id}
					type="button"
					aria-label="Copy agent setup link"
					onClick={() => void copy()}
					className="inline-flex shrink-0 items-center justify-center rounded-full p-2 transition-colors hover:bg-muted"
				>
					<CopyIcon aria-hidden="true" className="size-4 shrink-0" />
				</button>
			</div>
			<p className="landing-terminal-comment">
				Your agent will handle setup. <a href={SETUP_GUIDE_URL}>Or, setup manually</a>
			</p>
		</div>
	);
}

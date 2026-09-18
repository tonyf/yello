import { CopyIcon } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Item } from "@/components/ui/item";
import { AGENT_ONBOARDING_URL, SETUP_GUIDE_URL } from "@/lib/setup-commands";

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
		<Field>
			<FieldLabel htmlFor={id}>Paste this link in your agent chat</FieldLabel>
			<Item variant="outline" asChild>
				<button id={id} type="button" aria-label="Copy agent setup link" onClick={() => void copy()}>
					<span className="min-w-0 flex-1 text-left break-all select-text">{AGENT_ONBOARDING_URL}</span>
					<CopyIcon aria-hidden="true" data-icon="inline-end" className="size-4 shrink-0" />
				</button>
			</Item>
			<FieldDescription>
				Your agent will handle setup. <a href={SETUP_GUIDE_URL}>Or, setup manually</a>
			</FieldDescription>
		</Field>
	);
}

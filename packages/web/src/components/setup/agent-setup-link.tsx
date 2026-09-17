import { CopyIcon } from "lucide-react";
import { useId } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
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
		<Field className="gap-3">
			<FieldLabel htmlFor={id}>Paste this link in your agent chat</FieldLabel>
			<Button
				id={id}
				type="button"
				variant="outline"
				aria-label="Copy agent setup link"
				className="h-auto w-full justify-between gap-4 px-4 py-3 text-left whitespace-normal"
				onClick={() => void copy()}
			>
				<span className="min-w-0 tracking-normal break-all normal-case select-text">{AGENT_ONBOARDING_URL}</span>
				<CopyIcon aria-hidden="true" data-icon="inline-end" className="shrink-0" />
			</Button>
			<FieldDescription>
				Your agent will handle setup. <a href={SETUP_GUIDE_URL}>Or, setup manually</a>
			</FieldDescription>
		</Field>
	);
}

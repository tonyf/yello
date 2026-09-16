import { CopyIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { TokenSpan, useCodeTokens } from "@/components/ui/code-block";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";

export function SetupCommand({
	label,
	command,
	lang = "bash",
	description,
}: {
	label: string;
	command: string;
	lang?: "bash" | "powershell";
	description?: ReactNode;
}) {
	const id = useId();
	const tokens = useCodeTokens(command, lang);

	async function copy() {
		try {
			await navigator.clipboard.writeText(command);
			toast.success("Command copied");
		} catch {
			toast.error("Couldn't copy. Select the command and copy it manually.");
		}
	}

	return (
		<Field>
			<FieldLabel htmlFor={id}>{label}</FieldLabel>
			<Button
				id={id}
				type="button"
				variant="outline"
				aria-label={`Copy ${label.toLowerCase()}`}
				className="h-auto w-full justify-between gap-4 px-4 py-4 text-left whitespace-normal"
				onClick={() => void copy()}
			>
				<code className="shiki shiki-themes github-light github-dark min-w-0 tracking-normal whitespace-pre-wrap break-all font-mono normal-case select-text">
					{tokens
						? tokens.flatMap((line, index) => [
								index > 0 ? "\n" : null,
								...line.map((token) => <TokenSpan key={token.offset} token={token} />),
							])
						: command}
				</code>
				<CopyIcon aria-hidden="true" className="shrink-0" />
			</Button>
			{description && <FieldDescription>{description}</FieldDescription>}
		</Field>
	);
}

import { CopyIcon } from "lucide-react";
import { useId, type ReactNode } from "react";
import { toast } from "sonner";
import { TokenSpan, useCodeTokens } from "@/components/ui/code-block";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Item } from "@/components/ui/item";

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
			<Item variant="outline" asChild>
				<button id={id} type="button" aria-label={`Copy ${label.toLowerCase()}`} onClick={() => void copy()}>
					<code className="shiki shiki-themes github-light github-dark min-w-0 flex-1 text-left whitespace-pre-wrap break-all font-mono select-text">
						{tokens
							? tokens.flatMap((line, index) => [
									index > 0 ? "\n" : null,
									...line.map((token) => <TokenSpan key={token.offset} token={token} />),
								])
							: command}
					</code>
					<CopyIcon aria-hidden="true" className="size-4 shrink-0" />
				</button>
			</Item>
			{description && <FieldDescription>{description}</FieldDescription>}
		</Field>
	);
}

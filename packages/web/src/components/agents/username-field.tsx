import { DicesIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { fetchGeneratedUsername } from "./types";

export function UsernameField({
	id,
	label = "Username",
	value,
	onChange,
	disabled = false,
	ownerHandle,
}: {
	id: string;
	label?: string;
	value: string;
	onChange: (value: string) => void;
	disabled?: boolean;
	ownerHandle?: string | null;
}) {
	const [generating, setGenerating] = useState(false);

	async function handleGenerate() {
		setGenerating(true);
		try {
			const username = await fetchGeneratedUsername();
			onChange(username);
		} catch {
			toast.error("Failed to generate username");
		} finally {
			setGenerating(false);
		}
	}

	return (
		<div className="grid gap-2">
			<Label htmlFor={id}>{label}</Label>
			<div className="flex items-center gap-2">
				<div
					className={cn(
						"flex h-9 flex-1 items-center rounded-md border border-input bg-transparent px-3 text-base shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 md:text-sm",
						disabled && "cursor-not-allowed opacity-50",
					)}
				>
					{ownerHandle && (
						<span className="pointer-events-none shrink-0 font-mono text-sm text-muted-foreground/60">
							{ownerHandle}/
						</span>
					)}
					<Input
						id={id}
						className="h-auto flex-1 border-0 bg-transparent p-0 font-mono text-sm shadow-none outline-none focus-visible:border-0 focus-visible:ring-0 disabled:opacity-100"
						placeholder="bolt-42"
						value={value}
						disabled={disabled}
						onChange={(e) => onChange(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
					/>
				</div>
				{!disabled && (
					<Button type="button" variant="outline" size="icon" disabled={generating} onClick={handleGenerate}>
						{generating ? <LoaderIcon className="size-4 animate-spin" /> : <DicesIcon className="size-4" />}
					</Button>
				)}
			</div>
			{disabled && <p className="text-xs text-muted-foreground">Username cannot be changed once set.</p>}
		</div>
	);
}

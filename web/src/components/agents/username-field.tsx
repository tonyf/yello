import { DicesIcon, LoaderIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { fetchGeneratedUsername } from "./types";

export function UsernameField({
	id,
	label = "Username",
	value,
	onChange,
	disabled = false,
}: {
	id: string;
	label?: string;
	value: string;
	onChange: (value: string) => void;
	disabled?: boolean;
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
				<div className="relative flex-1">
					<span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">
						@
					</span>
					<Input
						id={id}
						className="pl-7 font-mono text-sm"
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
			{disabled && (
				<p className="text-xs text-muted-foreground">Username cannot be changed once set.</p>
			)}
		</div>
	);
}

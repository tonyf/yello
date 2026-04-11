import { PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Card,
	CardContent,
	CardDescription,
	CardHeader,
	CardTitle,
} from "@/components/ui/card";

export type SchemaEntry = {
	id: string;
	name: string;
	decoder: string;
};

const DECODERS = [
	{ value: "video", label: "Video" },
	{ value: "image", label: "Image" },
	{ value: "json", label: "JSON" },
	{ value: "text", label: "Text" },
	{ value: "numpy", label: "NumPy" },
] as const;

interface DatasetSchemaBuilderProps {
	title: string;
	description?: string;
	entries: SchemaEntry[];
	onChange: (entries: SchemaEntry[]) => void;
}

export function DatasetSchemaBuilder({
	title,
	description,
	entries,
	onChange,
}: DatasetSchemaBuilderProps) {
	function addEntry() {
		onChange([...entries, { id: crypto.randomUUID(), name: "", decoder: "video" }]);
	}

	function removeEntry(index: number) {
		onChange(entries.filter((_, i) => i !== index));
	}

	function updateEntry(index: number, field: keyof SchemaEntry, value: string) {
		const updated = entries.map((entry, i) =>
			i === index ? { ...entry, [field]: value } : entry,
		);
		onChange(updated);
	}

	return (
		<Card>
			<CardHeader>
				<CardTitle className="text-base">{title}</CardTitle>
				{description && <CardDescription>{description}</CardDescription>}
			</CardHeader>
			<CardContent className="flex flex-col gap-3">
				{entries.length > 0 && (
					<div className="flex items-center gap-3 text-xs font-medium text-muted-foreground">
						<span className="flex-1">Input Name</span>
						<span className="w-[160px]">Decoder</span>
						<span className="w-8" />
					</div>
				)}

				{entries.map((entry, index) => (
					<div key={entry.id} className="flex items-center gap-3">
						<Input
							className="flex-1"
							placeholder="e.g. rgb_left"
							value={entry.name}
							onChange={(e) => updateEntry(index, "name", e.target.value)}
						/>
						<Select
							value={entry.decoder}
							onValueChange={(v) => updateEntry(index, "decoder", v)}
						>
							<SelectTrigger className="w-[160px]">
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{DECODERS.map((d) => (
									<SelectItem key={d.value} value={d.value}>
										{d.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							onClick={() => removeEntry(index)}
						>
							<Trash2Icon />
							<span className="sr-only">Remove</span>
						</Button>
					</div>
				))}

				<Button
					type="button"
					variant="outline"
					size="sm"
					className="w-fit"
					onClick={addEntry}
				>
					<PlusIcon data-icon="inline-start" />
					Add Input
				</Button>
			</CardContent>
		</Card>
	);
}

import { useState } from "react";
import { useRouter } from "@tanstack/react-router";
import { PlusIcon, LoaderIcon, XIcon } from "lucide-react";
import { toast } from "sonner";
import { api } from "#/lib/api-client";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@/components/ui/field";

export type ProjectSummary = {
	id: string;
	name: string;
};

interface CreateProjectDialogProps {
	orgId: string;
	open?: boolean;
	onOpenChange?: (open: boolean) => void;
	onCreate?: (project: ProjectSummary) => void;
}

export function CreateProjectDialog({
	orgId,
	open: controlledOpen,
	onOpenChange: controlledOnOpenChange,
	onCreate,
}: CreateProjectDialogProps) {
	const router = useRouter();
	const [internalOpen, setInternalOpen] = useState(false);

	const isControlled = controlledOpen !== undefined;
	const open = isControlled ? controlledOpen : internalOpen;
	const setOpen = isControlled
		? (next: boolean) => controlledOnOpenChange?.(next)
		: setInternalOpen;
	const [pending, setPending] = useState(false);

	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [tagInput, setTagInput] = useState("");
	const [tags, setTags] = useState<string[]>([]);
	const [errors, setErrors] = useState<{ name?: string }>({});

	function reset() {
		setName("");
		setDescription("");
		setTagInput("");
		setTags([]);
		setErrors({});
	}

	function addTag(value: string) {
		const tag = value.trim().toLowerCase();
		if (tag && !tags.includes(tag)) {
			setTags((prev) => [...prev, tag]);
		}
		setTagInput("");
	}

	function removeTag(tag: string) {
		setTags((prev) => prev.filter((t) => t !== tag));
	}

	function handleTagKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
		if (e.key === "Enter" || e.key === ",") {
			e.preventDefault();
			addTag(tagInput);
		}
		if (e.key === "Backspace" && !tagInput && tags.length > 0) {
			setTags((prev) => prev.slice(0, -1));
		}
	}

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();

		if (!name.trim()) {
			setErrors({ name: "Project name is required" });
			return;
		}
		setErrors({});
		setPending(true);

		try {
			const res = await api.api.projects.$post({
				json: {
					name: name.trim(),
					description: description.trim() || undefined,
					orgId,
					tags: tags.length > 0 ? tags : undefined,
				},
			});

			if (!res.ok) {
				const body = await res.json();
				toast.error(
					(body as { error?: string }).error ?? "Failed to create project",
				);
				return;
			}

			const created = (await res.json()) as ProjectSummary;
			toast.success("Project created");
			setOpen(false);
			reset();
			onCreate?.(created);
			router.invalidate();
		} catch {
			toast.error("Something went wrong. Please try again.");
		} finally {
			setPending(false);
		}
	}

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (!next) reset();
			}}
		>
			{!isControlled && (
				<DialogTrigger asChild>
					<Button size="sm">
						<PlusIcon data-icon="inline-start" />
						New Project
					</Button>
				</DialogTrigger>
			)}

			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Create project</DialogTitle>
					<DialogDescription>
						Add a new project to your organization.
					</DialogDescription>
				</DialogHeader>

				<form id="create-project-form" onSubmit={handleSubmit}>
					<FieldGroup>
						<Field data-invalid={!!errors.name || undefined}>
							<FieldLabel htmlFor="project-name">Name</FieldLabel>
							<Input
								id="project-name"
								placeholder="My awesome project"
								value={name}
								onChange={(e) => {
									setName(e.target.value);
									if (errors.name) setErrors({});
								}}
								aria-invalid={!!errors.name || undefined}
								autoFocus
							/>
							{errors.name && <FieldError>{errors.name}</FieldError>}
						</Field>

						<Field>
							<FieldLabel htmlFor="project-description">
								Description
							</FieldLabel>
							<Textarea
								id="project-description"
								placeholder="What is this project about?"
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								className="max-h-32"
							/>
							<FieldDescription>Optional</FieldDescription>
						</Field>

						<Field>
							<FieldLabel htmlFor="project-tags">Tags</FieldLabel>
							<div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-input bg-transparent px-2.5 py-1.5 focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50 dark:bg-input/30">
								{tags.map((tag) => (
									<Badge
										key={tag}
										variant="secondary"
										className="gap-1 pr-1"
									>
										{tag}
										<button
											type="button"
											onClick={() => removeTag(tag)}
											className="rounded-sm opacity-70 hover:opacity-100"
										>
											<XIcon className="size-3" />
											<span className="sr-only">Remove {tag}</span>
										</button>
									</Badge>
								))}
								<Input
									id="project-tags"
									value={tagInput}
									onChange={(e) => setTagInput(e.target.value)}
									onKeyDown={handleTagKeyDown}
									onBlur={() => {
										if (tagInput.trim()) addTag(tagInput);
									}}
									placeholder={tags.length === 0 ? "Add tags…" : ""}
									className="h-6 min-w-[80px] flex-1 border-0 p-0 shadow-none focus-visible:border-0 focus-visible:ring-0"
								/>
							</div>
							<FieldDescription>
								Press Enter or comma to add a tag
							</FieldDescription>
						</Field>
					</FieldGroup>
				</form>

				<DialogFooter>
					<Button
						type="submit"
						form="create-project-form"
						disabled={pending}
					>
						{pending && <LoaderIcon className="animate-spin" data-icon="inline-start" />}
						Create Project
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

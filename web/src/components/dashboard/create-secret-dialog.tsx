import { useState } from "react";
import { LoaderIcon } from "lucide-react";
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
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import {
	Field,
	FieldDescription,
	FieldError,
	FieldGroup,
	FieldLabel,
} from "@/components/ui/field";

export type SecretSummary = {
	id: string;
	name: string;
	description: string | null;
	userId: string;
	organizationId: string | null;
	createdAt: string;
	updatedAt: string;
};

interface CreateSecretDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	orgId: string | null;
	orgName?: string;
	onCreate: (secret: SecretSummary) => void;
}

export function CreateSecretDialog({
	open,
	onOpenChange,
	orgId,
	orgName,
	onCreate,
}: CreateSecretDialogProps) {
	const [pending, setPending] = useState(false);
	const [name, setName] = useState("");
	const [value, setValue] = useState("");
	const [description, setDescription] = useState("");
	const [scope, setScope] = useState<"user" | "org">("user");
	const [errors, setErrors] = useState<{ name?: string; value?: string }>({});

	function reset() {
		setName("");
		setValue("");
		setDescription("");
		setScope("user");
		setErrors({});
	}

	async function handleSubmit(e: React.FormEvent) {
		e.preventDefault();
		e.stopPropagation();

		const newErrors: typeof errors = {};
		if (!name.trim()) newErrors.name = "Secret name is required";
		if (!value.trim()) newErrors.value = "Secret value is required";
		if (Object.keys(newErrors).length > 0) {
			setErrors(newErrors);
			return;
		}

		setErrors({});
		setPending(true);

		try {
			const res = await api.api.secrets.$post({
				json: {
					name: name.trim(),
					value: value.trim(),
					description: description.trim() || undefined,
					scope,
				},
			});

			if (!res.ok) {
				const body = await res.json();
				toast.error(
					(body as { error?: string }).error ?? "Failed to create secret",
				);
				return;
			}

			const created = (await res.json()) as SecretSummary;
			toast.success("Secret created");
			onCreate(created);
			onOpenChange(false);
			reset();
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
				onOpenChange(next);
				if (!next) reset();
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Create secret</DialogTitle>
					<DialogDescription>
						Add a new secret to use with your dataset connections.
					</DialogDescription>
				</DialogHeader>

				<form id="create-secret-form" onSubmit={handleSubmit}>
					<FieldGroup>
						<Field data-invalid={!!errors.name || undefined}>
							<FieldLabel htmlFor="secret-name">Name</FieldLabel>
							<Input
								id="secret-name"
								placeholder="e.g. AWS_ACCESS_KEY_ID"
								value={name}
								onChange={(e) => {
									setName(e.target.value);
									if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
								}}
								aria-invalid={!!errors.name || undefined}
								autoFocus
							/>
							{errors.name && <FieldError>{errors.name}</FieldError>}
						</Field>

						<Field data-invalid={!!errors.value || undefined}>
							<FieldLabel htmlFor="secret-value">Value</FieldLabel>
							<Input
								id="secret-value"
								type="password"
								placeholder="••••••••"
								value={value}
								onChange={(e) => {
									setValue(e.target.value);
									if (errors.value) setErrors((prev) => ({ ...prev, value: undefined }));
								}}
								aria-invalid={!!errors.value || undefined}
							/>
							<FieldDescription>
								This value will be stored securely and cannot be viewed later.
							</FieldDescription>
							{errors.value && <FieldError>{errors.value}</FieldError>}
						</Field>

						<Field>
							<FieldLabel htmlFor="secret-description">Description</FieldLabel>
							<Textarea
								id="secret-description"
								placeholder="What is this secret for?"
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								className="max-h-24"
							/>
							<FieldDescription>Optional</FieldDescription>
						</Field>

						<Field>
							<FieldLabel>Scope</FieldLabel>
							<Select
								value={scope}
								onValueChange={(v) => setScope(v as "user" | "org")}
							>
								<SelectTrigger className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									<SelectItem value="user">Personal</SelectItem>
									{orgId && (
										<SelectItem value="org">
											Organization{orgName ? ` — ${orgName}` : ""}
										</SelectItem>
									)}
								</SelectContent>
							</Select>
							<FieldDescription>
								{scope === "user"
									? "Only you can access this secret"
									: "All organization members can access this secret"}
							</FieldDescription>
						</Field>
					</FieldGroup>
				</form>

				<DialogFooter>
					<Button
						type="submit"
						form="create-secret-form"
						disabled={pending}
					>
						{pending && <LoaderIcon className="animate-spin" data-icon="inline-start" />}
						Create Secret
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

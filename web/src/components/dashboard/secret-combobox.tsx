import { useCallback, useEffect, useState } from "react";
import { ChevronsUpDownIcon, PlusIcon, KeyRoundIcon } from "lucide-react";
import { api } from "#/lib/api-client";
import { Button } from "@/components/ui/button";
import {
	Command,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandSeparator,
} from "@/components/ui/command";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@/components/ui/popover";
import {
	CreateSecretDialog,
	type SecretSummary,
} from "@/components/dashboard/create-secret-dialog";

interface SecretComboboxProps {
	orgId: string | null;
	value: string | null;
	onValueChange: (secretId: string | null) => void;
	placeholder?: string;
}

export function SecretCombobox({
	orgId,
	value,
	onValueChange,
	placeholder = "Select a secret…",
}: SecretComboboxProps) {
	const [open, setOpen] = useState(false);
	const [createOpen, setCreateOpen] = useState(false);
	const [secrets, setSecrets] = useState<SecretSummary[]>([]);
	const [loading, setLoading] = useState(false);

	const fetchSecrets = useCallback(async () => {
		if (!orgId) return;
		setLoading(true);
		try {
			const res = await api.api.secrets.$get({
				query: { orgId, pageSize: "100" },
			});
			if (res.ok) {
				const body = (await res.json()) as {
					data: SecretSummary[];
				};
				setSecrets(body.data);
			}
		} finally {
			setLoading(false);
		}
	}, [orgId]);

	useEffect(() => {
		fetchSecrets();
	}, [fetchSecrets]);

	const selectedSecret = secrets.find((s) => s.id === value);

	function handleSecretCreated(newSecret: SecretSummary) {
		setSecrets((prev) => [...prev, newSecret]);
		onValueChange(newSecret.id);
	}

	return (
		<>
			<Popover open={open} onOpenChange={setOpen}>
				<PopoverTrigger asChild>
					<Button
						variant="outline"
						className="w-full justify-between font-normal"
					>
						{selectedSecret ? (
							<span className="flex items-center gap-2 truncate">
								<KeyRoundIcon className="size-3.5 shrink-0 text-muted-foreground" />
								{selectedSecret.name}
							</span>
						) : (
							<span className="text-muted-foreground">{placeholder}</span>
						)}
						<ChevronsUpDownIcon className="size-4 shrink-0 opacity-50" />
					</Button>
				</PopoverTrigger>
				<PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
					<Command>
						<CommandInput placeholder="Search secrets…" />
						<CommandList>
							<CommandEmpty>
								{loading ? "Loading…" : "No secrets found."}
							</CommandEmpty>
							<CommandGroup>
								{secrets.map((s) => (
									<CommandItem
										key={s.id}
										value={s.name}
										data-checked={value === s.id || undefined}
										onSelect={() => {
											onValueChange(value === s.id ? null : s.id);
											setOpen(false);
										}}
									>
										<KeyRoundIcon className="text-muted-foreground" />
										<span className="truncate">{s.name}</span>
										{s.description && (
											<span className="ml-auto truncate text-xs text-muted-foreground">
												{s.description}
											</span>
										)}
									</CommandItem>
								))}
							</CommandGroup>
							<CommandSeparator />
							<CommandGroup>
								<CommandItem
									onSelect={() => {
										setOpen(false);
										setCreateOpen(true);
									}}
								>
									<PlusIcon className="text-muted-foreground" />
									Create new secret
								</CommandItem>
							</CommandGroup>
						</CommandList>
					</Command>
				</PopoverContent>
			</Popover>

			<CreateSecretDialog
				open={createOpen}
				onOpenChange={setCreateOpen}
				orgId={orgId}
				onCreate={handleSecretCreated}
			/>
		</>
	);
}

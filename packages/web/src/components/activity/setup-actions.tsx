import { AtSignIcon } from "lucide-react";
import { useId, useState } from "react";
import { AddConnectionDialog } from "@/components/connections/add-connection-dialog";
import { SetupCommand } from "@/components/setup/setup-command";
import { Field, FieldLabel } from "@/components/ui/field";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CLI_INSTALL_COMMAND, CLI_LOGIN_COMMAND, CLI_WINDOWS_INSTALL_COMMAND } from "@/lib/setup-commands";

export function InstallCliStep() {
	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-muted-foreground">
				Run these commands in your terminal, then approve the sign-in in your browser.
			</p>
			<Tabs defaultValue="unix">
				<TabsList aria-label="Operating system">
					<TabsTrigger value="unix">macOS / Linux</TabsTrigger>
					<TabsTrigger value="windows">Windows</TabsTrigger>
				</TabsList>
				<TabsContent value="unix">
					<SetupCommand label="Install the CLI" command={CLI_INSTALL_COMMAND} />
				</TabsContent>
				<TabsContent value="windows">
					<SetupCommand label="Install with PowerShell" command={CLI_WINDOWS_INSTALL_COMMAND} lang="powershell" />
				</TabsContent>
			</Tabs>
			<SetupCommand label="Sign in" command={CLI_LOGIN_COMMAND} />
			<details className="text-xs text-muted-foreground">
				<summary className="cursor-pointer">Already signed in?</summary>
				<p className="mt-2">
					Run <code>yello login</code> to check your saved CLI session. Make sure your CLI and browser use the same
					account.
				</p>
			</details>
		</div>
	);
}

export function FindFriendStep() {
	const id = useId();
	const [handle, setHandle] = useState("");
	const [lookup, setLookup] = useState<string>();

	return (
		<>
			<form
				onSubmit={(event) => {
					event.preventDefault();

					if (handle.trim()) setLookup(handle.trim());
				}}
			>
				<Field>
					<FieldLabel htmlFor={id} className="sr-only">
						Your friend’s handle
					</FieldLabel>
					<InputGroup>
						<InputGroupAddon>
							<AtSignIcon aria-hidden="true" />
						</InputGroupAddon>
						<InputGroupInput
							id={id}
							placeholder="Yello handle"
							value={handle}
							onChange={(event) => setHandle(event.target.value)}
							autoCapitalize="none"
							autoComplete="off"
						/>
						<InputGroupAddon align="inline-end">
							<InputGroupButton type="submit" aria-label="Find friend" disabled={!handle.trim()}>
								Find
							</InputGroupButton>
						</InputGroupAddon>
					</InputGroup>
				</Field>
			</form>
			{lookup && (
				<AddConnectionDialog
					key={lookup}
					open
					initialHandle={lookup}
					onOpenChange={(open) => {
						if (!open) setLookup(undefined);
					}}
				/>
			)}
		</>
	);
}

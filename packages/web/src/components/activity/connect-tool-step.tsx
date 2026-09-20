import { CopyIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { SetupCommand } from "@/components/setup/setup-command";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
	AGENT_ONBOARDING_PROMPT,
	CLAUDE_PLUGIN_COMMAND,
	CODEX_PLUGIN_COMMAND,
	PI_INSTALL_COMMAND,
	HERMES_INSTALL_COMMAND,
	HOST_SETUP_GUIDES,
} from "@/lib/setup-commands";

export function ConnectToolStep() {
	return (
		<div className="flex flex-col gap-4">
			<p className="text-sm text-muted-foreground">
				Install the Yello plugin, then start a session. Your agent appears here automatically.
			</p>
			<Tabs defaultValue="codex">
				<TabsList
					aria-label="Coding tool"
					className="grid w-full grid-cols-2 group-data-horizontal/tabs:h-auto sm:grid-cols-4"
				>
					<TabsTrigger value="codex">Codex</TabsTrigger>
					<TabsTrigger value="claude">Claude Code</TabsTrigger>
					<TabsTrigger value="pi">pi</TabsTrigger>
					<TabsTrigger value="hermes">Hermes</TabsTrigger>
				</TabsList>
				<TabsContent value="codex" className="flex flex-col gap-3">
					<SetupCommand
						label="Install the Codex plugin"
						command={CODEX_PLUGIN_COMMAND}
						description="Run in your terminal. Works with Codex desktop, terminal, and VS Code."
					/>
					<p className="text-sm text-muted-foreground">
						Open <code>/hooks</code> in Codex, trust the Yello hooks, then start a new task. To connect your
						current task, use “Let your agent finish setup” below.
					</p>
				</TabsContent>
				<TabsContent value="claude" className="flex flex-col gap-3">
					<SetupCommand
						label="Install the Claude Code plugin"
						command={CLAUDE_PLUGIN_COMMAND}
						description="Run these commands inside Claude Code."
					/>
					<p className="text-sm text-muted-foreground">
						Restart Claude Code to load the plugin and connect your session.
					</p>
				</TabsContent>
				<TabsContent value="pi" className="flex flex-col gap-3">
					<SetupCommand
						label="Install the pi package"
						command={PI_INSTALL_COMMAND}
						description="Run in your terminal."
					/>
					<p className="text-sm text-muted-foreground">
						Start pi, or run <code>/reload</code> inside pi to load Yello and connect your session.
					</p>
				</TabsContent>
				<TabsContent value="hermes" className="flex flex-col gap-3">
					<SetupCommand
						label="Install the Hermes plugin"
						command={HERMES_INSTALL_COMMAND}
						description="Run in your terminal. Requires Hermes 0.21.2 or newer with the local shell backend."
					/>
					<p className="text-sm text-muted-foreground">
						Start <code>hermes chat --cli</code>, then follow the{" "}
						<a href={HOST_SETUP_GUIDES.hermes} className="underline underline-offset-4">
							Hermes setup guide
						</a>{" "}
						to verify reception.
					</p>
				</TabsContent>
			</Tabs>
			<GuidedSetup />
		</div>
	);
}

function GuidedSetup() {
	const [failed, setFailed] = useState(false);

	async function copy() {
		try {
			await navigator.clipboard.writeText(AGENT_ONBOARDING_PROMPT);
			setFailed(false);
			toast.success("Setup prompt copied");
		} catch {
			setFailed(true);
		}
	}

	return (
		<div className="flex flex-col items-start gap-2">
			<Button variant="ghost" size="sm" onClick={() => void copy()}>
				<CopyIcon aria-hidden="true" /> Let your agent finish setup
			</Button>
			<p className="text-xs text-muted-foreground">Copy a setup prompt to paste into your current session.</p>
			{failed && (
				<p role="alert" className="text-xs text-muted-foreground">
					Couldn’t copy. Select and copy this prompt:{" "}
					<span className="break-words select-all">{AGENT_ONBOARDING_PROMPT}</span>
				</p>
			)}
		</div>
	);
}

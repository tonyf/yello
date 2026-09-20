import { useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { browserPii } from "@/lib/privacy/client";

export function PrivacyProgress() {
	const state = useSyncExternalStore(browserPii.subscribe, browserPii.getSnapshot, browserPii.getSnapshot);

	return (
		<Dialog
			open={state.active}
			onOpenChange={(open) => {
				if (!open) browserPii.cancel();
			}}
		>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>
						{state.active && state.stage === "checking"
							? "Checking personal information"
							: "Preparing the privacy check"}
					</DialogTitle>
					<DialogDescription>
						{state.active && state.stage === "checking"
							? "Checking the text on this device before continuing."
							: "The privacy model downloads once (about 920 MB) and is cached in this browser for future checks."}
					</DialogDescription>
				</DialogHeader>
				{state.active && state.stage === "downloading" && state.percent !== undefined ? (
					<div className="grid gap-2" aria-live="polite">
						<Progress value={state.percent} aria-label="Privacy model download" />
						<p className="text-sm text-muted-foreground">{Math.round(state.percent)}% downloaded</p>
					</div>
				) : (
					<Spinner className="size-5" aria-label="Privacy check in progress" />
				)}
				<DialogFooter>
					<Button variant="outline" onClick={browserPii.cancel}>
						Cancel
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

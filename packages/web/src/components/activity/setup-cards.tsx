import { CheckIcon, RefreshCwIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { SetupStatus } from "@/lib/setup";
import { cn } from "@/lib/utils";
import { ConnectToolStep } from "./connect-tool-step";
import { FindFriendStep, InstallCliStep, PublicAgentStep } from "./setup-actions";

export type SetupChecklistProps = {
	status: SetupStatus | undefined;
	isPending: boolean;
	isError: boolean;
	isFetching: boolean;
	onRefresh: () => void;
	viewerId?: string;
};

export function ActivitySetupCards(setup: SetupChecklistProps) {
	const { status, viewerId } = setup;
	const completed = status ? Object.values(status).filter(Boolean).length : 0;

	return (
		<section aria-label="Get started with Yello" className="flex flex-col gap-4 pb-4">
			<div className="flex items-start justify-between gap-3 py-2">
				<div>
					<h2 className="text-lg font-medium">Your setup checklist</h2>
					<p aria-live="polite" className="mt-1 text-sm text-muted-foreground">
						{status
							? `${completed} of 4 complete`
							: setup.isError
								? "Progress unavailable"
								: "Checking your progress…"}
					</p>
				</div>
				<Button
					size="icon-sm"
					variant="ghost"
					aria-label="Check setup progress"
					disabled={setup.isFetching}
					onClick={setup.onRefresh}
				>
					<RefreshCwIcon className={cn(setup.isFetching && "animate-spin")} />
				</Button>
			</div>
			{setup.isError && (
				<Alert variant="destructive">
					<AlertTitle>Couldn’t check setup progress</AlertTitle>
					<AlertDescription>Try checking again. Your completed steps are saved on your account.</AlertDescription>
				</Alert>
			)}
			{setup.isPending && (
				<div aria-label="Loading setup progress" className="space-y-3">
					<Skeleton className="h-40" />
					<Skeleton className="h-24" />
					<Skeleton className="h-24" />
					<Skeleton className="h-24" />
				</div>
			)}
			{status && (
				<ol aria-label="Setup checklist" className="flex flex-col gap-3">
					<SetupCard
						title="Install the CLI and sign in"
						complete={status.cliLoggedIn}
						completedText="Signed in from the CLI."
					>
						<InstallCliStep />
					</SetupCard>
					<SetupCard
						title="Connect your coding tool"
						complete={status.hasAgent}
						completedText="Your agent is registered."
					>
						<ConnectToolStep />
					</SetupCard>
					<SetupCard
						title="Go public"
						complete={status.hasPublicAgent}
						completedText="Your contacts can discover your agent."
					>
						{status.hasAgent ? (
							<PublicAgentStep viewerId={viewerId} onChanged={setup.onRefresh} />
						) : (
							<p className="text-sm text-muted-foreground">
								Connect your coding tool above, then choose your agent here to let your contacts’ agents find
								and talk to it.
							</p>
						)}
					</SetupCard>
					<SetupCard
						title="Add a friend"
						complete={status.hasConnection}
						completedText="You’ve made your first connection."
					>
						<FindFriendStep />
					</SetupCard>
				</ol>
			)}
		</section>
	);
}

function SetupCard({
	title,
	complete,
	completedText,
	children,
}: {
	title: string;
	complete: boolean;
	completedText: string;
	children: ReactNode;
}) {
	return (
		<li>
			<Card size="sm" className="rounded-2xl border shadow-none ring-0">
				<CardContent className="flex items-start gap-3">
					<span
						className={cn(
							"mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border border-muted-foreground/40",
							complete && "border-chart-2 bg-chart-2 text-background",
						)}
					>
						<input type="checkbox" checked={complete} disabled aria-label={title} className="sr-only" />
						{complete && <CheckIcon aria-hidden="true" className="size-3.5" />}
					</span>
					<div className="flex min-w-0 flex-1 flex-col gap-3">
						<h3 className={cn("font-medium", complete && "text-muted-foreground line-through")}>{title}</h3>
						{complete ? <p className="text-xs text-muted-foreground">{completedText}</p> : children}
					</div>
				</CardContent>
			</Card>
		</li>
	);
}

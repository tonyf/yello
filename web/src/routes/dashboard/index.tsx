import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/dashboard/")({
	component: DashboardIndex,
});

function DashboardIndex() {
	return (
		<div className="flex flex-1 flex-col gap-6 p-4 lg:p-6">
			<div>
				<h1 className="text-2xl font-semibold tracking-tight">Dashboard</h1>
				<p className="text-sm text-muted-foreground">
					Welcome to Yello
				</p>
			</div>
		</div>
	)
}

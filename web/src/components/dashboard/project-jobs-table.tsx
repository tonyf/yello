import { useEffect, useState } from "react";
import { api } from "#/lib/api-client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
	Table,
	TableBody,
	TableCell,
	TableHead,
	TableHeader,
	TableRow,
} from "@/components/ui/table";
import { InboxIcon } from "lucide-react";

type Job = {
	id: string;
	name: string;
	description: string | null;
	projectId: string | null;
	createdAt: string;
	updatedAt: string;
};

interface ProjectJobsTableProps {
	projectId: string;
}

export function ProjectJobsTable({ projectId }: ProjectJobsTableProps) {
	const [jobs, setJobs] = useState<Job[]>([]);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		let cancelled = false;

		async function fetchJobs() {
			setLoading(true);
			setError(null);

			try {
				const res = await api.api.jobs.$get({
					query: { projectId, pageSize: "100" },
				});

				if (!res.ok) {
					const body = await res.json();
					setError(
						(body as { error?: string }).error ?? "Failed to load jobs",
					);
					return;
				}

				const body = (await res.json()) as { data: Job[] };
				if (!cancelled) {
					setJobs(body.data);
				}
			} catch {
				if (!cancelled) {
					setError("Failed to load jobs");
				}
			} finally {
				if (!cancelled) {
					setLoading(false);
				}
			}
		}

		fetchJobs();
		return () => {
			cancelled = true;
		};
	}, [projectId]);

	if (loading) {
		return <LoadingSkeleton />;
	}

	if (error) {
		return (
			<div className="flex flex-col items-center gap-2 py-8 text-center">
				<p className="text-sm text-destructive">{error}</p>
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						setLoading(true);
						setError(null);
						api.api.jobs
							.$get({ query: { projectId, pageSize: "100" } })
							.then(async (res) => {
								if (!res.ok) {
									setError("Failed to load jobs");
									return;
								}
								const body = (await res.json()) as { data: Job[] };
								setJobs(body.data);
							})
							.catch(() => setError("Failed to load jobs"))
							.finally(() => setLoading(false));
					}}
				>
					Retry
				</Button>
			</div>
		);
	}

	if (jobs.length === 0) {
		return (
			<div className="flex flex-1 items-center justify-center rounded-xl border border-dashed">
				<div className="flex max-w-md flex-col items-center gap-2 p-8 text-center">
					<InboxIcon className="size-10 text-muted-foreground/50" />
					<h2 className="text-lg font-medium">No jobs yet</h2>
					<p className="text-sm text-muted-foreground">
						Jobs associated with this project will appear here.
					</p>
				</div>
			</div>
		);
	}

	return (
		<div className="rounded-lg border">
			<Table>
				<TableHeader>
					<TableRow>
						<TableHead>Name</TableHead>
						<TableHead className="hidden sm:table-cell">
							Description
						</TableHead>
						<TableHead>Status</TableHead>
						<TableHead>Created</TableHead>
						<TableHead>Last Updated</TableHead>
					</TableRow>
				</TableHeader>
				<TableBody>
					{jobs.map((job) => (
						<TableRow key={job.id}>
							<TableCell className="font-medium">
								{job.name}
							</TableCell>
							<TableCell className="hidden max-w-xs truncate text-muted-foreground sm:table-cell">
								{job.description ?? "\u2014"}
							</TableCell>
							<TableCell>
								<JobStatusBadge
									createdAt={job.createdAt}
									updatedAt={job.updatedAt}
								/>
							</TableCell>
							<TableCell className="text-muted-foreground">
								{formatDate(job.createdAt)}
							</TableCell>
							<TableCell className="text-muted-foreground">
								{formatDate(job.updatedAt)}
							</TableCell>
						</TableRow>
					))}
				</TableBody>
			</Table>
		</div>
	);
}

function JobStatusBadge({
	createdAt,
	updatedAt,
}: { createdAt: string; updatedAt: string }) {
	const created = new Date(createdAt).getTime();
	const updated = new Date(updatedAt).getTime();
	const isModified = updated - created > 1000;

	return (
		<Badge variant={isModified ? "secondary" : "outline"}>
			{isModified ? "Updated" : "New"}
		</Badge>
	);
}

function formatDate(iso: string) {
	return new Date(iso).toLocaleDateString(undefined, {
		month: "short",
		day: "numeric",
		year: "numeric",
		hour: "2-digit",
		minute: "2-digit",
	});
}

function LoadingSkeleton() {
	return (
		<div className="rounded-lg border p-4">
			<div className="space-y-3">
				{Array.from({ length: 5 }).map((_, i) => (
					<div
						key={`skeleton-${i.toString()}`}
						className="flex items-center gap-4"
					>
						<Skeleton className="h-4 w-20" />
						<Skeleton className="h-5 w-16" />
						<Skeleton className="h-4 w-32" />
						<Skeleton className="h-4 w-32" />
					</div>
				))}
			</div>
		</div>
	);
}

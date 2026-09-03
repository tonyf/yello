import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Page-level empty state shared by dashboard list pages so agents and connections
 * read as siblings. Fills the page like a list would; pass a className to cap it.
 */
export function PageEmpty({
	icon: Icon,
	title,
	description,
	children,
	className,
}: {
	icon: LucideIcon;
	title: string;
	description: string;
	children?: React.ReactNode;
	className?: string;
}) {
	return (
		<div className={cn("flex flex-1 items-center justify-center rounded-xl border border-dashed", className)}>
			<div className="flex max-w-md flex-col items-center gap-3 p-8 text-center">
				<div className="flex size-12 items-center justify-center rounded-full bg-muted">
					<Icon className="size-6 text-muted-foreground" />
				</div>
				<h2 className="text-lg font-medium">{title}</h2>
				<p className="text-sm text-muted-foreground">{description}</p>
				{children ? <div className="mt-1 flex flex-wrap items-center justify-center gap-2">{children}</div> : null}
			</div>
		</div>
	);
}

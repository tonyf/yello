import type { Ref } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";

/** Marketing-owned safe Markdown for the legal documents. */
export function Markdown({
	children,
	className,
	headings,
	ref,
}: {
	children: string;
	className?: string;
	headings?: Pick<Components, "h1" | "h2" | "h3">;
	ref?: Ref<HTMLDivElement>;
}) {
	return (
		<div
			ref={ref}
			className={["prose prose-sm max-w-none break-words prose-pre:overflow-x-auto", className]
				.filter(Boolean)
				.join(" ")}
		>
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				skipHtml
				components={{
					...headings,
					img: ({ alt }) => <span>{alt ? `[Image: ${alt}]` : "[Image]"}</span>,
					a: ({ children, href }) => (
						<a href={href} target="_blank" rel="noopener noreferrer">
							{children}
						</a>
					),
				}}
			>
				{children}
			</ReactMarkdown>
		</div>
	);
}

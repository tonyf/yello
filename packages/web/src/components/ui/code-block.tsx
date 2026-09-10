import { useEffect, useMemo, useRef, useState } from "react";
import { createHighlighter, type HighlighterCore, type ThemedToken } from "shiki";
import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { z } from "zod";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Singleton highlighter
// ---------------------------------------------------------------------------

let highlighterPromise: Promise<HighlighterCore> | null = null;

function getHighlighter(): Promise<HighlighterCore> {
	if (!highlighterPromise) {
		highlighterPromise = createHighlighter({
			// Production's CSP blocks WebAssembly compilation.
			engine: createJavaScriptRegexEngine(),
			themes: ["github-light", "github-dark"],
			langs: ["json", "python", "bash", "powershell", "typescript", "javascript"],
		});
	}

	return highlighterPromise;
}

export function useHighlighter() {
	const [hl, setHl] = useState<HighlighterCore | null>(null);

	useEffect(() => {
		let cancelled = false;
		getHighlighter()
			.then((h) => {
				if (!cancelled) setHl(h);
			})
			.catch(() => {
				// Keep readable plain text if highlighting cannot initialize.
			});

		return () => {
			cancelled = true;
		};
	}, []);

	return hl;
}

// ---------------------------------------------------------------------------
// CodeBlock — renders highlighted HTML via dangerouslySetInnerHTML
// ---------------------------------------------------------------------------

export function CodeBlock({ code, lang = "json", className }: { code: string; lang?: string; className?: string }) {
	const hl = useHighlighter();

	const html = useMemo(() => {
		if (!hl) return null;

		return hl.codeToHtml(code, {
			lang,
			themes: { light: "github-light", dark: "github-dark" },
			defaultColor: false,
		});
	}, [hl, code, lang]);

	if (!html) {
		return (
			<div className={className}>
				<pre className="overflow-x-auto p-4 text-xs leading-relaxed">
					<code>{code}</code>
				</pre>
			</div>
		);
	}

	return <div className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}

// ---------------------------------------------------------------------------
// useCodeTokens — returns flat Shiki tokens for custom rendering
// ---------------------------------------------------------------------------

export type TokenLine = ThemedToken[];

export function useCodeTokens(code: string, lang = "json"): TokenLine[] | null {
	const hl = useHighlighter();

	return useMemo(() => {
		if (!hl) return null;

		const result = hl.codeToTokens(code, {
			lang,
			themes: { light: "github-light", dark: "github-dark" },
			defaultColor: false,
		});

		return result.tokens;
	}, [hl, code, lang]);
}

// ---------------------------------------------------------------------------
// Token span — renders a single token with dual-theme CSS vars
// ---------------------------------------------------------------------------

export function TokenSpan({
	token,
	className,
	children,
}: {
	token: ThemedToken;
	className?: string;
	children?: React.ReactNode;
}) {
	const style = useMemo(() => {
		const s: Record<string, string> = {};
		const variants = token.htmlStyle;
		const text = z.string().safeParse(variants);

		const entries = text.success
			? text.data.split(";").map((part) => part.trim().split(/:(.*)/s))
			: Object.entries(z.record(z.string(), z.string()).catch({}).parse(variants));

		for (const [prop, value] of entries) {
			if (prop && value !== undefined) {
				s[prop.startsWith("--") ? prop : toCamelCase(prop)] = value.trim();
			}
		}

		return s;
	}, [token.htmlStyle]);

	return (
		<span style={style} className={className}>
			{children ?? token.content}
		</span>
	);
}

function toCamelCase(str: string): string {
	return str.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
}

// ---------------------------------------------------------------------------
// Line numbers gutter (optional helper)
// ---------------------------------------------------------------------------

export function LineNumbers({ count }: { count: number }) {
	return (
		<div className="select-none pr-4 text-right text-muted-foreground/40" aria-hidden>
			{Array.from({ length: count }, (_, i) => (
				<div key={`ln-${(i + 1).toString()}`}>{i + 1}</div>
			))}
		</div>
	);
}

// ---------------------------------------------------------------------------
// Scroll container with horizontal scroll
// ---------------------------------------------------------------------------

export function CodeScrollContainer({ children, className }: { children: React.ReactNode; className?: string }) {
	const ref = useRef<HTMLPreElement>(null);

	return (
		<pre ref={ref} className={cn("overflow-x-auto p-4 text-xs leading-relaxed", className)}>
			<code className="shiki shiki-themes github-light github-dark">{children}</code>
		</pre>
	);
}

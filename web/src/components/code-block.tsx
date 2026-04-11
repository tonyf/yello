import { useEffect, useState } from "react";
import { codeToHtml } from "shiki";

type CodeBlockProps = {
	code: string;
	lang: string;
};

export function CodeBlock({ code, lang }: CodeBlockProps) {
	const [html, setHtml] = useState<string>("");

	useEffect(() => {
		let cancelled = false;

		codeToHtml(code, {
			lang,
			themes: {
				light: "github-light",
				dark: "github-dark",
			},
		}).then((result) => {
			if (!cancelled) setHtml(result);
		});

		return () => {
			cancelled = true;
		};
	}, [code, lang]);

	if (!html) {
		return (
			<pre className="overflow-x-auto p-4 text-xs leading-relaxed">
				<code>{code}</code>
			</pre>
		);
	}

	return (
		<div
			className="shiki-wrapper [&_pre]:overflow-x-auto [&_pre]:p-4 [&_pre]:text-xs [&_pre]:leading-relaxed [&_pre]:!bg-transparent [&_code]:!bg-transparent"
			dangerouslySetInnerHTML={{ __html: html }}
		/>
	);
}

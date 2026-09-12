/** Match Bun's remapped source paths to the source artifacts uploaded by CI. */
export function sentrySourceFilename(filename: string): string {
	const normalized = filename.replaceAll("\\", "/");
	const workspaceSource = normalized.match(/(?:^|\/)(packages\/(?:cli|server)\/src\/.+)$/);

	if (workspaceSource) return `app:///${workspaceSource[1]}`;
	const cliSource = normalized.match(/^(?:\.\.\/)*(src\/.+)$/);

	return cliSource ? `app:///packages/cli/${cliSource[1]}` : filename;
}

import path from "node:path";
import ts from "typescript";

const sourceGlob = new Bun.Glob("src/**/*.{ts,tsx}");

const violations: Array<{ file: string; node: ts.Node }> = [];

function isDynamicString(node: ts.Node): boolean {
	if (ts.isTemplateExpression(node)) return true;

	if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) return true;

	return node.getChildren().some(isDynamicString);
}

function checkExpression(file: string, expression: ts.Expression) {
	if (isDynamicString(expression)) violations.push({ file, node: expression });
}

for await (const file of sourceGlob.scan({ cwd: import.meta.dir + "/..", absolute: true })) {
	const sourceText = await Bun.file(file).text();
	const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);

	function visit(node: ts.Node) {
		if (
			ts.isJsxAttribute(node) &&
			node.name.getText(sourceFile) === "className" &&
			node.initializer &&
			ts.isJsxExpression(node.initializer) &&
			node.initializer.expression
		) {
			checkExpression(file, node.initializer.expression);
		}

		if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "cn") {
			for (const argument of node.arguments) checkExpression(file, argument);
		}

		ts.forEachChild(node, visit);
	}

	visit(sourceFile);
}

if (violations.length > 0) {
	for (const { file, node } of violations) {
		const sourceFile = node.getSourceFile();
		const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
		console.error(
			`${path.relative(process.cwd(), file)}:${line + 1}:${character + 1} ` +
				"Tailwind class names must be complete static strings; use cn() with conditional arguments instead of interpolation or concatenation.",
		);
	}

	process.exit(1);
}

console.log("Tailwind class-name check passed.");

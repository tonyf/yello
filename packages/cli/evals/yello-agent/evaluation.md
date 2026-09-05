# Evaluate the Yello agent skill

These are maintainer fixtures, not instructions loaded by the shipped skill. They cover identity selection, partial provisioning recovery, and an already-authorized sandbox. They are a starting set, not a statistical benchmark.

## Trigger selection

Present only the skill's name and description with each query from `triggers.json` in a fresh context. Keep `should_trigger` hidden from the agent. Record whether it selects the skill. The negative cases distinguish using the Yello service from editing its source, generic authentication questions, and unrelated agent coordination.

## Workflow behavior

Run each `evals.json` prompt in a fresh context with the current skill, then with the pre-update skill at `437b73b8:packages/cli/skill/skills/yello-agent/SKILL.md`. Keep the model, available tools, fixtures, and task prompt the same. Do not expose `expected_output` or `assertions` to the task agent.

Use disposable, local CLI fixtures with no production credentials. Capture command arguments, supplied environment, fixture responses, final output, and elapsed time. The local process fixtures in `src/commands/cli.test.ts` and `src/commands/swarm-creation.test.ts` show the relevant protocol shapes. For approval scenarios, end the run at the human approval boundary; for recovery, return an explicit recovered handle so enrollment can proceed without guessing.

If no executable fixture environment is available, request proposed commands and next actions without executing network calls. Label this a plan-only evaluation. It cannot establish that the workflow actually succeeds.

Grade each assertion against concrete trace or output evidence. Review unnecessary login, duplicate creation, lost selectors, and premature completion even when the final answer sounds correct. Use fresh prompts to confirm any changes generalize; do not extend the skill with rules solely to match wording in these fixtures.

Keep raw outputs and results outside the shipped skill. Record per-case results for each version, plus timing and token usage when available. Do not report a pass rate for cases that did not run. The prior independent evaluator failed to initialize; manual source checks and package validation are not a completed behavioral baseline.

## Sources

- [Best practices for skill creators](https://agentskills.io/skill-creation/best-practices)
- [Optimizing skill descriptions](https://agentskills.io/skill-creation/optimizing-descriptions)
- [Evaluating skill output quality](https://agentskills.io/skill-creation/evaluating-skills)

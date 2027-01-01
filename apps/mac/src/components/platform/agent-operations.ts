export type Provider = "codex" | "claude";
export const providerNames = { codex: "Codex", claude: "Claude Code" };
export const operations = {
  investigate: "Investigation",
  implement: "Implementation",
  test: "Testing",
  review: "Review",
  correct: "Corrections",
};
export type Operation = keyof typeof operations;

const capabilities: { label: string; operations: Operation[] }[] = [
  { label: "Inspect project files", operations: ["investigate", "review"] },
  { label: "Edit project files", operations: ["implement", "correct"] },
  { label: "Run project checks", operations: ["test"] },
];

export function agentPermissions(
  available: Operation[],
  generalWorkVersion?: number,
  labels = operations,
) {
  if (generalWorkVersion !== 2)
    return available.map((op) => ({ label: labels[op], operations: [op] }));
  return capabilities
    .map((capability) => ({
      ...capability,
      operations: capability.operations.filter((op) => available.includes(op)),
    }))
    .filter((capability) => capability.operations.length);
}

export function toggleAgentPermission(
  selected: Operation[],
  group: Operation[],
) {
  return selected.some((op) => group.includes(op))
    ? selected.filter((op) => !group.includes(op))
    : [...selected, ...group];
}

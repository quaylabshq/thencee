import type { ProjectResource } from "../../types.js";

export function sessionTree(resources: ProjectResource[]) {
  const parentId = (resource: ProjectResource) =>
    resource.fork?.parentId ?? resource.nativeForkParentId ?? "";
  const byId = new Map(
    resources.map((resource) => [resource.resourceId, resource]),
  );
  const parentOf = (resource: ProjectResource) => {
    const parent = byId.get(parentId(resource));
    return resource.kind === "session" &&
      parent?.kind === "session" &&
      parent.projectId === resource.projectId &&
      parent.sourceId === resource.sourceId
      ? parent
      : undefined;
  };
  const parents = new Map<string, string>();
  const children = new Map<string, ProjectResource[]>();
  for (const resource of resources) {
    const parent = parentOf(resource);
    if (!parent) continue;
    const seen = new Set([resource.resourceId]);
    let ancestor: ProjectResource | undefined = parent;
    while (ancestor && !seen.has(ancestor.resourceId)) {
      seen.add(ancestor.resourceId);
      ancestor = parentOf(ancestor);
    }
    if (ancestor) continue;
    parents.set(resource.resourceId, parent.resourceId);
    const siblings = children.get(parent.resourceId) ?? [];
    siblings.push(resource);
    children.set(parent.resourceId, siblings);
  }
  return { parents, children };
}

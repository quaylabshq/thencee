import type { Project } from "../../types.js";

const homeFolder = /^\/Users\/[^/]+(?=\/|$)/;

export const homeRelativePath = (path: string) => path.replace(homeFolder, "~");

type SourceIdentity = { id: string; mergedIntoSourceId?: string | null };
type ProjectSource = NonNullable<Project["sources"]>[number];

export function activeSources<
  T extends { removedAt?: string | null; mergedIntoSourceId?: string | null },
>(sources: T[] | undefined) {
  return (sources ?? []).filter(
    (source) => !source.removedAt && !source.mergedIntoSourceId,
  );
}

export function repositorySourceId(
  sources: SourceIdentity[] | undefined,
  id?: string | null,
) {
  return (
    sources?.find((source) => source.id === id)?.mergedIntoSourceId ??
    id ??
    undefined
  );
}

export function sourceMergeTarget(
  sources: ProjectSource[],
  source: ProjectSource,
) {
  const matches = sources.filter((target) => {
    if (target.id === source.id || !target.repository?.id) return false;
    return source.repository?.id
      ? source.repository.id === target.repository.id
      : Boolean(
          source.remoteKey &&
          // A repository renamed on GitHub keeps its old remote in this checkout.
          [
            target.remoteKey,
            target.verifiedRepositoryCheckout?.remoteKey,
          ].includes(source.remoteKey),
        );
  });
  return matches.length === 1 ? matches[0] : undefined;
}

export function sourcePath(project: Project, sourceId?: string | null) {
  if (!project.sources) return project.path;
  if (sourceId)
    return project.sources.find(
      (source) => source.id === sourceId && !source.removedAt,
    )?.path;
  const sources = activeSources(project.sources);
  return sources.length === 1 ? sources[0].path : undefined;
}

export function hasConnectedSource(project: Project) {
  return project.sources
    ? activeSources(project.sources).some((source) => source.path)
    : Boolean(project.path);
}

export function repositoryLabel(
  sources: (SourceIdentity & { name: string })[],
  id?: string,
) {
  const canonicalId = repositorySourceId(sources, id);
  const source = sources.find((source) => source.id === canonicalId);
  if (!source) return undefined;
  return source.name + repositoryLabelSuffix(sources, source);
}

export function repositoryLabelSuffix(
  sources: (SourceIdentity & { name: string })[],
  source: { id: string; name: string },
) {
  return sources.filter(
    (item) => !item.mergedIntoSourceId && item.name === source.name,
  ).length > 1
    ? ` · ${source.id.slice(0, 6)}`
    : "";
}

export function agentFolders(projects: Project[]) {
  return projects.flatMap((project) => {
    if (
      project.archivedAt ||
      project.deletedAt ||
      project.revoked ||
      project.detachedAt ||
      project.hidden
    )
      return [];
    const sources = project.sources
      ? activeSources(project.sources)
      : [
          {
            id: undefined,
            path: project.path,
            folderState: project.folderState,
          },
        ];
    return sources.flatMap((source) =>
      source.path && (!source.folderState || source.folderState === "connected")
        ? [
            {
              projectId: project.id,
              projectName: project.name,
              sourceId: source.id,
              path: source.path,
              key: JSON.stringify([project.id, source.id, source.path]),
            },
          ]
        : [],
    );
  });
}

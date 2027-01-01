import {
  CircleCheckIcon,
  CircleDashedIcon,
  CopyIcon,
  ExternalLinkIcon,
  FolderIcon,
  FolderSearchIcon,
  GitMergeIcon,
  Link2OffIcon,
  PlusIcon,
  RefreshCwIcon,
  TrashIcon,
  TriangleAlertIcon,
  UnplugIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { invoke } from "../platform/product-command.js";
import { fileManagerAction } from "../platform/file-manager.js";
import type { Project, Snapshot } from "../../types.js";
import { Button } from "../ui/button.js";
import { SourceSyncButton } from "./source-sync-button.js";
import { IconButton } from "../ui/icon-button.js";
import { Modal } from "../ui/modal.js";
import {
  ItemContextMenu,
  ItemMenuButton,
  type ItemMenuAction,
} from "../ui/item-menu.js";
import { useConnectProject } from "./use-project-setup.js";
import {
  RepositoryPicker,
  type RepositorySource,
} from "./repository-picker.js";
import { RepositoryRecovery } from "./repository-recovery.js";
import { FolderRequests } from "./folder-requests.js";
import { RepositoryFolders } from "./repository-folders.js";
import { useRepositories } from "./use-repositories.js";
import { LoadingRegion } from "../ui/loading-region.js";
import { activeSources, sourceMergeTarget } from "./project-sources.js";
import { useToastNotice } from "../ui/toasts.js";

type RecoveryDialog = {
  kind: "recover";
  source: RepositorySource;
};
type ConnectionDialog =
  | { kind: "connect"; source?: RepositorySource }
  | RecoveryDialog
  | { kind: "folders" }
  | null;
export function RepositoryConnections({
  project,
  state,
  refresh,
  renderLocalFolders,
  onLocalFolder,
  onDisconnectSource,
  onRemoveSource,
  onMergeSource,
  onResetSourceRemote,
  folderBusy = false,
  queued = 0,
  initiallyOpen = false,
  initialSource,
  initialPaths,
  dialogOnly = false,
  onClose,
  onConnecting,
}: {
  project: Project;
  state: Snapshot;
  refresh: () => Promise<unknown>;
  renderLocalFolders?: (
    enabled: boolean,
    onLink: (source: RepositorySource) => void,
    onRecover?: (source: RepositorySource) => void,
  ) => ReactNode;
  onLocalFolder?: () => Promise<unknown>;
  onDisconnectSource?: (sourceId: string) => void;
  onRemoveSource?: (sourceId: string) => void;
  onMergeSource?: (sourceId: string, targetSourceId: string) => void;
  onResetSourceRemote?: (sourceId: string) => void;
  folderBusy?: boolean;
  queued?: number;
  initiallyOpen?: boolean;
  initialSource?: RepositorySource;
  initialPaths?: string[];
  dialogOnly?: boolean;
  onClose?: () => void;
  onConnecting?: () => void;
}) {
  const connectProject = useConnectProject();
  const controller = useRepositories(project, state, refresh);
  const {
    call,
    enabled,
    recovery,
    status,
    statusPending,
    busy,
    access,
    jobs,
    run,
    error,
  } = controller;
  const multipleSources =
    activeSources(project.sources).filter(
      (source) =>
        source.repository &&
        (!source.path || source.folderState === "reconnect"),
    ).length > 1;
  const [dialog, setDialog] = useState<ConnectionDialog>(
    initialPaths
      ? { kind: "folders" }
      : initiallyOpen && !multipleSources
        ? { kind: "connect", source: initialSource }
        : null,
  );
  const recoveryKey = (sourceId?: string) =>
    "pending-folders:" +
    JSON.stringify([
      state.profile,
      state.user,
      state.config?.apiUrl,
      project.id,
      sourceId,
    ]);
  const notify = useToastNotice();
  const close = () => {
    setDialog(null);
    onClose?.();
  };
  const openPicker = (source?: RepositorySource) => {
    setDialog({ kind: "connect", source });
  };
  const recover = (source: RepositorySource) => {
    setDialog({
      kind: "recover",
      source,
    });
  };
  if (!enabled && !(dialogOnly && initialPaths))
    return <>{renderLocalFolders?.(false, openPicker)}</>;
  const disabled = busy || folderBusy;
  const sources = activeSources(project.sources).filter(
    (source) => source.repository,
  );
  const reconnectSource = sources.find((source) =>
    ["not_connected", "reconnect"].includes(access[source.id]?.state),
  );
  const needsAccountConnection =
    status !== null && (!status.connected || Boolean(reconnectSource));
  const statusUnavailable = !status && !statusPending;
  const checkingConnection =
    statusPending ||
    (status?.connected &&
      !reconnectSource &&
      sources.some((source) => !access[source.id]));
  const mergeTarget =
    dialog?.kind === "recover" || dialog?.kind === "connect"
      ? dialog.source &&
        onMergeSource &&
        sourceMergeTarget(activeSources(project.sources), dialog.source)
      : undefined;
  const mergeSource =
    onMergeSource && mergeTarget && dialog && "source" in dialog
      ? {
          targetId: mergeTarget.id,
          onMerge: () => {
            const sourceId = dialog.source!.id;
            close();
            onMergeSource(sourceId, mergeTarget.id);
          },
        }
      : undefined;
  const dialogUi =
    dialog?.kind === "recover" ? (
      <RepositoryRecovery
        key={recoveryKey(dialog.source.id)}
        source={
          project.sources?.find((source) => source.id === dialog.source.id) ??
          dialog.source
        }
        projectId={project.id}
        owner={project.role === "owner"}
        controller={controller}
        storageKey={recoveryKey(dialog.source.id)}
        merge={mergeSource}
        onClose={close}
        onConnected={() => {
          close();
          void run(refresh);
          onConnecting?.();
        }}
      />
    ) : dialog?.kind === "folders" ? (
      <RepositoryFolders
        key={recoveryKey()}
        project={project}
        storageKey={recoveryKey()}
        initialPaths={initialPaths}
        onClose={close}
        controller={controller}
      />
    ) : dialog?.kind === "connect" ? (
      <RepositoryPicker
        project={project}
        source={
          dialog.source
            ? (project.sources?.find(
                (source) => source.id === dialog.source?.id,
              ) ?? dialog.source)
            : undefined
        }
        controller={controller}
        merge={mergeSource}
        onClose={close}
        onUseExistingFolder={recovery ? recover : undefined}
        onLocalFolder={
          recovery && (project.role === "owner" || controller.identity)
            ? async () => {
                setDialog({ kind: "folders" });
                return false;
              }
            : (onLocalFolder ??
              (async () => {
                const connected = await connectProject(project.id);
                if (connected) await refresh();
                return connected;
              }))
        }
        onConnected={() => {
          close();
          onConnecting?.();
        }}
      />
    ) : null;
  const content = (
    <section
      aria-label="Project repositories"
      className="repository-connections"
    >
      {controller.identity && project.role === "owner" && !dialogOnly && (
        <FolderRequests project={project} controller={controller} />
      )}
      <div className="settings-group settings-source-list">
        {renderLocalFolders?.(true, openPicker, recovery ? recover : undefined)}
        {sources.map((source) => {
          const value = access[source.id];
          const job = jobs.find(
            (job) => job.sourceId === source.id && job.state !== "connected",
          );
          const active =
            job && ["queued", "cloning", "connecting"].includes(job.state);
          const ready = value?.state === "ready";
          const needsGithub =
            value && ["not_connected", "reconnect"].includes(value.state);
          const denied = value?.state === "access_unavailable";
          const failed = value?.state === "unavailable";
          const conflict = source.folderState === "repository-conflict";
          const connected = Boolean(
            source.path && source.folderState !== "reconnect" && !conflict,
          );
          const locate = () => {
            if (recovery) recover(source);
            else
              void run(async () => {
                await connectProject(
                  project.id,
                  source.id,
                  source.path ?? undefined,
                );
                await refresh();
              });
          };
          const label = !value
            ? "Checking GitHub access"
            : ready
              ? "GitHub access verified"
              : denied
                ? "GitHub access required"
                : needsGithub
                  ? "Connect GitHub to verify access"
                  : "Could not check GitHub access";
          const StatusIcon = ready
            ? CircleCheckIcon
            : value
              ? TriangleAlertIcon
              : CircleDashedIcon;
          const actions: ItemMenuAction[] = [];
          if (active && job.state !== "connecting")
            actions.push({
              id: "cancel",
              label: "Cancel clone",
              icon: XIcon,
              onSelect: () =>
                void run(async () => {
                  await call("cancel-clone", { id: job.id });
                }),
            });
          if (!active) {
            if (connected) {
              const input = {
                accountId: state.user,
                serviceOrigin: state.config?.apiUrl,
                projectId: project.id,
                sourceId: source.id,
              };
              actions.push(
                {
                  id: "reveal",
                  label: fileManagerAction(state.platform),
                  icon: FolderIcon,
                  disabled,
                  onSelect: () =>
                    void run(async () => {
                      await invoke("resource_command", {
                        action: "reveal",
                        input,
                      });
                    }),
                },
                {
                  id: "copy-path",
                  label: "Copy folder path",
                  icon: CopyIcon,
                  disabled,
                  onSelect: () =>
                    void run(async () => {
                      const result = await invoke<{ paths: string[] }>(
                        "resource_command",
                        { action: "paths", input },
                      );
                      await navigator.clipboard.writeText(
                        result.paths.join("\n"),
                      );
                      notify("Folder path copied");
                    }),
                },
              );
            } else
              actions.push({
                id: "locate",
                label: "Use existing folder",
                icon: FolderSearchIcon,
                disabled,
                onSelect: locate,
              });
            actions.push({
              id: "github",
              label: "Open repository on GitHub",
              icon: ExternalLinkIcon,
              disabled,
              onSelect: () =>
                void run(async () => {
                  await call("open-github", {
                    url: `https://github.com/${source.repository!.fullName}`,
                  });
                }),
            });
            if (value && !ready)
              actions.push({
                id: "refresh",
                label: "Refresh access",
                icon: RefreshCwIcon,
                disabled,
                onSelect: () => void run(() => controller.recheck(source.id)),
              });
            if (source.path && onDisconnectSource)
              actions.push({
                id: "disconnect",
                label: "Disconnect folder on this Mac",
                icon: UnplugIcon,
                separator: true,
                disabled: disabled || (source.queuedChanges ?? queued) > 0,
                reason:
                  (source.queuedChanges ?? queued) > 0
                    ? "Let this folder's changes sync before disconnecting"
                    : undefined,
                onSelect: () => onDisconnectSource(source.id),
              });
            if (project.role === "owner")
              actions.push({
                id: "unlink",
                label: "Remove GitHub link",
                icon: Link2OffIcon,
                disabled,
                danger: true,
                separator: true,
                onSelect: () =>
                  void run(async () => {
                    await call("unlink", {
                      projectId: project.id,
                      sourceId: source.id,
                      expectedRevision:
                        source.repositoryRevision ??
                        source.repository!.revision,
                    });
                    await refresh();
                  }),
              });
            if (
              project.role === "owner" &&
              source.remoteKey &&
              onResetSourceRemote &&
              !recovery
            )
              actions.push({
                id: "reset-repository",
                label: "Reset Git repository",
                icon: RefreshCwIcon,
                disabled,
                onSelect: () => onResetSourceRemote(source.id),
              });
            const mergeTarget =
              onMergeSource && sourceMergeTarget(sources, source);
            if (onMergeSource && mergeTarget)
              actions.push({
                id: "merge",
                label: "Merge source…",
                icon: GitMergeIcon,
                restoreFocus: false,
                disabled,
                onSelect: () => onMergeSource(source.id, mergeTarget.id),
              });
            if (project.role === "owner" && onRemoveSource)
              actions.push({
                id: "remove",
                label: "Remove source folder",
                icon: TrashIcon,
                danger: true,
                disabled: disabled || queued > 0,
                reason:
                  queued > 0
                    ? "Sync queued changes before removing a source"
                    : undefined,
                onSelect: () => onRemoveSource(source.id),
              });
          }
          return (
            <ItemContextMenu
              key={source.id}
              actions={actions}
              label={`Options for ${source.name}`}
            >
              <div className="repository-card-row" data-source-id={source.id}>
                <div className="repository-card-main">
                  <FolderIcon size={18} aria-hidden="true" />
                  <div className="repository-card-identity">
                    <strong>{source.repository!.fullName}</strong>
                    <span className="repository-card-meta">
                      {active
                        ? job.message
                        : conflict
                          ? "Sync paused · Git repository mismatch"
                          : connected
                            ? "Connected on this Mac"
                            : source.folderState === "reconnect"
                              ? "Folder needs reconnecting"
                              : "Not connected on this Mac"}
                    </span>
                  </div>
                  <span
                    className="repository-access-icon"
                    data-state={
                      ready ? "ready" : value ? "warning" : "checking"
                    }
                    role="img"
                    aria-label={label}
                    title={`${label}${value?.checkedAt ? ` · ${new Date(value.checkedAt).toLocaleString()}` : ""}`}
                  >
                    <StatusIcon size={16} />
                  </span>
                  <div className="repository-card-actions">
                    {!active && connected && source.syncStartsAt && (
                      <SourceSyncButton
                        name={source.name}
                        startsAt={source.syncStartsAt}
                        disabled={disabled}
                        onStart={() =>
                          void run(async () => {
                            await invoke("start_source_sync", {
                              id: project.id,
                              sourceId: source.id,
                            });
                            await refresh();
                          })
                        }
                      />
                    )}
                    {active ? (
                      job.state !== "connecting" && (
                        <IconButton
                          icon={XIcon}
                          size="sm"
                          variant="tertiary"
                          aria-label={`Cancel clone for ${source.name}`}
                          title="Cancel clone"
                          onClick={() =>
                            void run(async () => {
                              await call("cancel-clone", { id: job.id });
                            })
                          }
                        />
                      )
                    ) : conflict ? (
                      <Button size="sm" disabled={disabled} onClick={locate}>
                        {recovery ? "Connect folder" : "Use existing folder"}
                      </Button>
                    ) : job?.folderIdentity && ready ? (
                      <Button
                        size="sm"
                        disabled={disabled}
                        onClick={() =>
                          void run(async () => {
                            await call("retry-connect", { id: job.id });
                            await refresh();
                          })
                        }
                      >
                        Finish connecting
                      </Button>
                    ) : needsGithub && !connected ? (
                      <Button size="sm" disabled={disabled} onClick={locate}>
                        Use existing folder
                      </Button>
                    ) : needsGithub ? null : denied ? (
                      status && (
                        <Button
                          size="sm"
                          disabled={disabled}
                          onClick={() =>
                            void run(() =>
                              controller.openGitHub(status.installationUrl),
                            )
                          }
                        >
                          Manage GitHub access
                        </Button>
                      )
                    ) : failed ? (
                      <IconButton
                        icon={RefreshCwIcon}
                        size="sm"
                        variant="tertiary"
                        aria-label={`Retry access check for ${source.name}`}
                        title="Retry access check"
                        disabled={disabled}
                        onClick={() =>
                          void run(() => controller.recheck(source.id))
                        }
                      />
                    ) : (
                      !connected &&
                      !conflict && (
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={disabled || !ready}
                          onClick={() =>
                            source.path ? locate() : openPicker(source)
                          }
                        >
                          {source.path ? "Reconnect" : "Connect"}
                        </Button>
                      )
                    )}
                    <ItemMenuButton
                      actions={actions}
                      label={`Options for ${source.name}`}
                      disabled={disabled}
                    />
                  </div>
                </div>
                {job && !active && (
                  <p className="repository-job-feedback" role="status">
                    {job.message}
                  </p>
                )}
              </div>
            </ItemContextMenu>
          );
        })}
        {(checkingConnection ||
          statusUnavailable ||
          needsAccountConnection ||
          project.role === "owner" ||
          controller.identity) && (
          <div className="settings-add-folder-row">
            {recovery && (project.role === "owner" || controller.identity) && (
              <Button
                variant="tertiary"
                className="settings-add-folder"
                disabled={disabled}
                onClick={() => setDialog({ kind: "folders" })}
              >
                Add local folders
              </Button>
            )}
            {checkingConnection ? (
              <LoadingRegion
                id="repository-connection-action"
                label="Checking GitHub connection…"
                loading
              >
                <Button className="settings-add-folder" variant="tertiary">
                  Connect repository
                </Button>
              </LoadingRegion>
            ) : statusUnavailable ? (
              <Button
                disabled={disabled}
                onClick={() => void run(controller.reloadStatus)}
              >
                Retry GitHub status
              </Button>
            ) : needsAccountConnection || project.role === "owner" ? (
              <Button
                variant={needsAccountConnection ? "primary" : "tertiary"}
                className={
                  needsAccountConnection ? undefined : "settings-add-folder"
                }
                disabled={disabled}
                onClick={() =>
                  openPicker(
                    needsAccountConnection
                      ? (reconnectSource ?? sources[0])
                      : undefined,
                  )
                }
              >
                {!needsAccountConnection && (
                  <PlusIcon size={16} aria-hidden="true" />
                )}
                {needsAccountConnection
                  ? "Connect GitHub"
                  : "Connect repository"}
              </Button>
            ) : null}
          </div>
        )}
      </div>
      {error && !dialog && <p role="alert">{error}</p>}
      {dialogUi}
    </section>
  );
  if (dialogOnly && multipleSources && !initialPaths)
    return (
      <Modal
        title="Connect project repositories"
        heading="Connect repositories"
        className="repository-dialog"
        closeLabel="Close project repository setup"
        onClose={close}
      >
        {content}
      </Modal>
    );
  return dialogOnly ? dialogUi : content;
}

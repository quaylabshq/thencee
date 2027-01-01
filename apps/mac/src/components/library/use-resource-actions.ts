import { productAction } from "../platform/desktop-usage.js";
import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "../platform/product-command.js";
import { save } from "@tauri-apps/plugin-dialog";
import type {
  SessionSnapshotSelection,
  WorkspaceResource as Resource,
} from "../../types.js";

export type ActionFeedback = {
  errorTitle?: string;
  successTitle?: string;
  kind?: "success" | "queued";
  retryable?: boolean;
};
export type Run = (
  action: () => Promise<unknown>,
  feedback?: ActionFeedback,
) => Promise<void>;
export type SessionActionName = "copy" | "delete" | "keep" | "override";
export type SessionVersion = "current" | "candidate";
export type SessionTool =
  "claude" | "codex" | "pi" | "opencode" | "antigravity";
export type SessionDestination = "desktop" | "terminal" | "warp" | "iterm2";
export interface ReviewedAttachment {
  id: string;
  version: string;
}
export interface HandoffContextCandidate extends ReviewedAttachment {
  title: string;
  preselected: boolean;
  sourceLabel?: string;
}
export interface HandoffContextCandidates {
  memories: HandoffContextCandidate[];
  skills: HandoffContextCandidate[];
  sessionRevision: number;
  sessionHash: string;
}
export interface HandoffContextSelection {
  memories: ReviewedAttachment[];
  skills: ReviewedAttachment[];
  sessionRevision: number;
  sessionHash: string;
}

export interface SessionLaunchOption {
  tool: SessionTool;
  destination: SessionDestination;
  label: string;
  available: boolean;
  reason: string | null;
  icon?: string | null;
  isDefault: boolean;
  mode: "resume" | "fork" | "handoff";
  forkAvailable?: boolean;
  forkReason?: string | null;
  forkHandoff?: boolean;
}

export const sessionTool = (
  source: Resource["source"],
): SessionTool | undefined =>
  source === "claude" ||
  source === "codex" ||
  source === "pi" ||
  source === "opencode" ||
  source === "antigravity"
    ? source
    : undefined;
export type ResourceActionHandlers = ReturnType<typeof useResourceActions>;

export function useResourceActions({
  act,
  resource,
  user,
  onNotice,
  scope,
  sessionSelection,
}: {
  act: Run;
  resource: Resource;
  user: string | null;
  onNotice: (message: string) => void;
  scope: string;
  sessionSelection?: SessionSnapshotSelection | null;
}) {
  const { resourceId: id, owner, title, kind } = resource;
  const commandKey = JSON.stringify([
    scope,
    id,
    resource.revision,
    resource.hash,
    sessionSelection === undefined ? "live" : sessionSelection,
  ]);
  const activeKey = useRef<string | null>(commandKey);
  activeKey.current = commandKey;
  const launching = useRef(false);
  useEffect(() => {
    activeKey.current = commandKey;
    return () => {
      activeKey.current = null;
    };
  }, [commandKey]);
  const [manualResume, setManualCommand] = useState<{
    key: string;
    command: string;
    label: string;
  } | null>(null);
  const [launchFailure, setLaunchFailure] = useState<{
    key: string;
    message: string;
  } | null>(null);
  const [pendingHandoffState, setPendingHandoff] = useState<{
    key: string;
    from: SessionTool;
    to: SessionTool;
  } | null>(null);
  const manualCommand =
    manualResume?.key === commandKey ? manualResume.command : null;
  const launchError =
    launchFailure?.key === commandKey ? launchFailure.message : null;
  return useMemo(
    () => ({
      manualCommand,
      manualDestination:
        manualResume?.key === commandKey ? manualResume.label : null,
      launchError,
      pendingHandoff:
        pendingHandoffState?.key === commandKey
          ? { from: pendingHandoffState.from, to: pendingHandoffState.to }
          : null,
      dismissManualCommand: () => setManualCommand(null),
      notifyPromptCopied: () => onNotice("Session prompt copied"),
      openEditor: (file: string) =>
        act(() => invoke("open_editor", { id, file }), {
          errorTitle: "Couldn’t open editor",
          retryable: true,
        }),
      contextCandidates: async (copy: boolean) => {
        const candidates = await invoke<HandoffContextCandidates>(
          "session_handoff_context",
          {
            id,
            ...(copy &&
              sessionSelection && { sessionSnapshot: sessionSelection }),
          },
        );
        if (activeKey.current !== commandKey)
          throw new Error(
            "The session changed. Open it again to review its context.",
          );
        return candidates;
      },
      sessionPrompt: async (contextSelection?: HandoffContextSelection) => {
        if (sessionSelection === null)
          throw new Error("This session version was removed.");
        const result = await invoke<{ text: string; revision: number }>(
          contextSelection
            ? "session_handoff_reviewed_prompt"
            : "session_handoff_prompt",
          {
            id,
            ...(contextSelection && { contextSelection }),
            ...(sessionSelection && { sessionSnapshot: sessionSelection }),
          },
        ).catch((error: unknown) => {
          if (error === "session_snapshot_changed")
            throw new Error(
              "The session changed. Open it again before copying its prompt.",
              { cause: error },
            );
          throw error;
        });
        if (
          activeKey.current !== commandKey ||
          (!sessionSelection && result.revision !== resource.revision)
        )
          throw new Error(
            "The session changed. Open it again before copying its prompt.",
          );
        return result.text;
      },
      resume: (
        target: Pick<SessionLaunchOption, "tool" | "destination">,
        fork = false,
        contextSelection?: HandoffContextSelection,
      ) => {
        if (launching.current) {
          return contextSelection
            ? Promise.reject(
                new Error("Another session launch is in progress."),
              )
            : Promise.resolve();
        }
        if (contextSelection && activeKey.current !== commandKey)
          return Promise.reject(
            new Error("The session changed. Review its context again."),
          );
        launching.current = true;
        let completed = false;
        let failure: unknown;
        const record = productAction();
        record(fork ? "session_fork_started" : "session_resume_started");
        const sourceTool = sessionTool(resource.source);
        return act(
          async () => {
            setLaunchFailure(null);
            if (!fork && sourceTool && target.tool !== sourceTool) {
              setPendingHandoff({
                key: commandKey,
                from: sourceTool,
                to: target.tool,
              });
            }
            const r = await invoke<{
              instruction?: string;
              opened?: boolean;
              forked?: boolean;
              handoff?: string;
              manualCommand?: string;
              destinationLabel?: string;
            }>("resume_session", {
              id,
              tool: target.tool,
              destination: target.destination,
              ...(fork ? { fork: true } : {}),
              ...(contextSelection && { contextSelection }),
            }).catch((error: unknown) => {
              record("session_launch_failed");
              failure = error;
              if (activeKey.current !== commandKey) return null;
              setLaunchFailure({ key: commandKey, message: String(error) });
              throw error;
            });
            if (!r) return;
            completed = true;
            if (r.handoff) record("session_handoff_prepared");
            const resumed =
              r.opened === true &&
              !r.manualCommand &&
              !r.handoff &&
              target.destination !== "iterm2";
            if (fork ? r.forked === true : resumed)
              record(
                fork ? "session_forked" : "session_resumed",
                target.tool,
                target.destination,
              );
            if (activeKey.current !== commandKey) return;
            if (r.manualCommand) {
              setManualCommand({
                key: commandKey,
                command: r.manualCommand,
                label: r.destinationLabel ?? "Warp",
              });
              return;
            }
            onNotice(
              r.instruction ??
                (owner === user
                  ? "Session launch requested."
                  : "Session launch requested. Your continuation will be saved as a copy."),
            );
          },
          { errorTitle: "Couldn’t open session" },
        )
          .then(() => {
            if (contextSelection && !completed)
              throw (
                failure ??
                new Error(
                  "Another operation is in progress. Try again shortly.",
                )
              );
          })
          .finally(() => {
            launching.current = false;
            setPendingHandoff((current) =>
              current?.key === commandKey ? null : current,
            );
          });
      },
      exportZip: (
        sessionSnapshot?: SessionSnapshotSelection,
        onSnapshotChanged?: () => void,
      ) =>
        act(
          async () => {
            const path = await save({
              defaultPath: `${title.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 60)}.zip`,
              filters: [{ name: "ZIP", extensions: ["zip"] }],
            });
            if (path) {
              if (sessionSnapshot && activeKey.current !== commandKey) return;
              try {
                await invoke("export_bundle", {
                  id,
                  path,
                  ...(sessionSnapshot && { sessionSnapshot }),
                });
              } catch (error) {
                if (sessionSnapshot && error === "session_snapshot_changed") {
                  if (!onSnapshotChanged)
                    throw new Error(
                      "Session changed. Review it again before downloading.",
                      { cause: error },
                    );
                  onSnapshotChanged();
                  return;
                }
                throw error;
              }
              onNotice(kind === "session" ? "Download saved" : "Export saved");
            }
          },
          { errorTitle: "Couldn’t export ZIP", retryable: true },
        ),
      sessionAction: (
        action: SessionActionName,
        conflictId: string | null = null,
        selected: SessionVersion | null = null,
        recovery = false,
      ) => {
        const record = productAction();
        return act(
          async () => {
            if (recovery && conflictId) {
              await invoke("resolve_session_recovery", {
                projectId: resource.projectId,
                id,
                conflictId,
                expectedRevision: resource.revision,
                choice:
                  action === "copy"
                    ? "copy"
                    : selected === "current"
                      ? "keep"
                      : "restore",
                singleCandidate: false,
              });
            } else
              await invoke("session_action", {
                id,
                action,
                conflictId,
                selected,
              });
            if (conflictId && action !== "delete")
              record("conflict_resolved", kind, action);
            onNotice(
              action === "copy"
                ? "Session copy queued"
                : action === "delete"
                  ? "Session removal queued"
                  : "Conflict choice queued",
            );
          },
          {
            errorTitle:
              action === "copy"
                ? "Couldn’t queue session copy"
                : action === "delete"
                  ? "Couldn’t queue session removal"
                  : "Couldn’t queue conflict choice",
          },
        );
      },
    }),
    [
      act,
      id,
      owner,
      title,
      kind,
      user,
      onNotice,
      manualCommand,
      commandKey,
      launchError,
      manualResume,
      pendingHandoffState,
      resource.source,
      resource.revision,
      resource.projectId,
      sessionSelection,
    ],
  );
}

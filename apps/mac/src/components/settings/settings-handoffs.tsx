import { useEffect, useRef, useState } from "react";
import type { Snapshot } from "../../types.js";
import { ActivityIndicator } from "../ui/activity-indicator.js";
import { LinkIcon, TriangleAlertIcon } from "lucide-react";
import { formatHandoffDate } from "../sharing/browser-handoff-dialog.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { LoadingRegion } from "../ui/loading-region.js";
import { Modal } from "../ui/modal.js";
import { invoke } from "../platform/product-command.js";
import { SettingsHeading } from "./settings-shared.js";
import { useWorkspaceQuery } from "../platform/use-workspace-query.js";

export interface ActiveHandoff {
  id: string;
  title?: string;
  source?: string;
  createdAt?: string;
  expiresAt?: string;
  includeToolCalls?: boolean;
  messageCount?: number;
  toolCallCount?: number;
  memoryCount?: number;
  url: string | null;
}

export interface ListHandoffsResponse {
  supported: boolean;
  handoffs: ActiveHandoff[];
}

interface ScopedHandoffs {
  scope: string;
  response: ListHandoffsResponse;
}

function HandoffsSkeleton() {
  return (
    <div
      className="settings-group settings-handoff-skeleton"
      aria-hidden="true"
    >
      {Array.from({ length: 3 }, (_, index) => (
        <div key={index}>
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

function LoadFailure({
  message,
  detail,
  onRetry,
}: {
  message: string;
  detail: string;
  onRetry: () => void;
}) {
  return (
    <div
      className="settings-group settings-handoff-failure"
      role="alert"
      title={detail || undefined}
    >
      <Icon icon={TriangleAlertIcon} size="sm" />
      <span>{message}</span>
      {detail && <span className="sr-only">{detail}</span>}
      <Button size="sm" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}

function countLabel(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`;
}

function formatSettingsError(raw: string) {
  return raw.replace(/^Error:\s*/i, "").trim();
}

function handoffTitle(handoff: ActiveHandoff) {
  return handoff.title?.trim() || "Untitled session";
}

function handoffContents(handoff: ActiveHandoff) {
  const parts: string[] = [];
  if (typeof handoff.messageCount === "number")
    parts.push(countLabel(handoff.messageCount, "message", "messages"));
  if (handoff.memoryCount)
    parts.push(countLabel(handoff.memoryCount, "memory", "memories"));
  if (handoff.includeToolCalls)
    parts.push(
      handoff.toolCallCount
        ? countLabel(handoff.toolCallCount, "tool call", "tool calls")
        : "Tool calls",
    );
  return parts.join(" · ");
}

function HandoffRows({
  handoffs,
  revokingId,
  onRevoke,
}: {
  handoffs: ActiveHandoff[];
  revokingId?: string;
  onRevoke: (handoff: ActiveHandoff) => void;
}) {
  return (
    <div className="settings-group">
      <table className="settings-handoff-table" aria-label="Handoff links">
        <thead>
          <tr>
            <th>Session</th>
            <th>Contents</th>
            <th>Created</th>
            <th>Expires</th>
            <th>
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {handoffs.map((handoff) => {
            const title = handoffTitle(handoff);
            const contents = handoffContents(handoff);
            return (
              <tr key={handoff.id}>
                <td title={title}>{title}</td>
                <td title={contents}>{contents}</td>
                <td>{formatHandoffDate(handoff.createdAt)}</td>
                <td>{formatHandoffDate(handoff.expiresAt)}</td>
                <td>
                  <Button
                    size="sm"
                    disabled={revokingId === handoff.id}
                    onClick={() => onRevoke(handoff)}
                  >
                    Revoke
                  </Button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function SettingsHandoffs({ state }: { state: Snapshot }) {
  const user = state.user;
  const service = state.config?.apiUrl;
  const signedIn = Boolean(user && service);
  const scopeKey = `${user ?? ""}\0${service ?? ""}`;

  const [confirmTarget, setConfirmTarget] = useState<ActiveHandoff | null>(
    null,
  );
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState("");
  const [notice, setNotice] = useState("");

  const activeRef = useRef(true);
  const scopeRef = useRef(scopeKey);
  scopeRef.current = scopeKey;
  const revokedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  useEffect(() => {
    setConfirmTarget(null);
    setRevoking(false);
    setRevokeError("");
    setNotice("");
  }, [scopeKey]);

  const load = async (): Promise<ScopedHandoffs> => {
    if (!user || !service) {
      return { scope: scopeKey, response: { supported: true, handoffs: [] } };
    }
    const response = await invoke<ListHandoffsResponse>("list_handoffs", {
      accountId: user,
      serviceOrigin: service,
    });
    if (
      !response ||
      typeof response !== "object" ||
      typeof response.supported !== "boolean" ||
      !Array.isArray(response.handoffs)
    ) {
      throw new Error("The service returned an invalid handoff list.");
    }
    return { scope: scopeKey, response };
  };

  const query = useWorkspaceQuery(["handoffs"], load, null, scopeKey);
  const scoped = query.data?.scope === scopeKey ? query.data.response : null;

  const closeConfirm = () => {
    if (revoking) return;
    revokedRef.current = false;
    setConfirmTarget(null);
    setRevokeError("");
  };

  const confirmRevoke = async () => {
    if (!confirmTarget || revoking || !user || !service || !scoped) return;
    const startedScope = scopeKey;
    const target = confirmTarget;
    const snapshot = scoped;
    setRevoking(true);
    setRevokeError("");
    try {
      await invoke<{ id: string; revoked: true }>("revoke_handoff", {
        id: target.id,
        accountId: user,
        serviceOrigin: service,
      });
      if (!activeRef.current || scopeRef.current !== startedScope) return;
      query.confirm({
        scope: startedScope,
        response: {
          ...snapshot,
          handoffs: snapshot.handoffs.filter((item) => item.id !== target.id),
        },
      });
      revokedRef.current = true;
      setConfirmTarget(null);
      setRevokeError("");
      setNotice("Handoff link revoked.");
    } catch (failure: unknown) {
      if (!activeRef.current || scopeRef.current !== startedScope) return;
      const refreshed = await query.refresh();
      if (!activeRef.current || scopeRef.current !== startedScope) return;
      if (
        refreshed?.response.supported &&
        !refreshed.response.handoffs.some((item) => item.id === target.id)
      ) {
        revokedRef.current = true;
        setConfirmTarget(null);
        setNotice("Handoff link is no longer active.");
      } else {
        setRevokeError(
          failure instanceof Error ? failure.message : String(failure),
        );
      }
    } finally {
      if (activeRef.current && scopeRef.current === startedScope)
        setRevoking(false);
    }
  };

  const heading = <SettingsHeading title="Handoff links" />;

  const queryErrorDetail = query.error ? formatSettingsError(query.error) : "";

  if (!signedIn) {
    return (
      <div className="settings-handoffs" ref={containerRef}>
        {heading}
        <p>Sign in to view and manage your active handoff links.</p>
      </div>
    );
  }

  return (
    <div className="settings-handoffs" ref={containerRef}>
      {heading}
      <LoadingRegion
        id="settings-handoffs"
        label="Loading handoff links…"
        loading={!scoped && !query.error}
        skeleton={<HandoffsSkeleton />}
        empty={Boolean(
          scoped && (!scoped.supported || scoped.handoffs.length === 0),
        )}
        emptyMessage={
          scoped && !scoped.supported ? (
            <p>
              This Thencee service doesn’t support browser handoffs yet. Update
              the service to create and manage handoff links.
            </p>
          ) : (
            <p className="settings-group settings-handoff-empty">
              No active links
            </p>
          )
        }
        error={
          !scoped && query.error ? (
            <LoadFailure
              message="Couldn’t load your links."
              detail={queryErrorDetail}
              onRetry={() => void query.refresh()}
            />
          ) : undefined
        }
      >
        {scoped ? (
          <HandoffRows
            handoffs={scoped.handoffs}
            revokingId={revoking ? confirmTarget?.id : undefined}
            onRevoke={(handoff) => {
              revokedRef.current = false;
              setRevokeError("");
              setNotice("");
              setConfirmTarget(handoff);
            }}
          />
        ) : null}
      </LoadingRegion>
      {query.error && scoped && (
        <LoadFailure
          message="Couldn’t refresh your links."
          detail={queryErrorDetail}
          onRetry={() => void query.refresh()}
        />
      )}
      {query.extended && (
        <p>
          Still checking your handoff links. You can use the other settings.
        </p>
      )}
      <p className="settings-handoff-status" role="status">
        {notice}
      </p>
      {confirmTarget && (
        <Modal
          title="Revoke link?"
          size="compact"
          className="settings-confirm"
          closeDisabled={revoking}
          onClose={closeConfirm}
          onEscapeKeyDown={(event) => {
            if (revoking) event.preventDefault();
          }}
          onCloseAutoFocus={(event) => {
            if (!revokedRef.current) return;
            revokedRef.current = false;
            event.preventDefault();
            const nextButton =
              containerRef.current?.querySelector<HTMLButtonElement>(
                ".settings-handoff-table button:not(:disabled)",
              );
            if (nextButton) nextButton.focus();
            else
              containerRef.current
                ?.querySelector<HTMLElement>(".settings-heading h2")
                ?.focus();
          }}
          footer={
            <>
              <Button
                size="sm"
                variant="tertiary"
                disabled={revoking}
                onClick={closeConfirm}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={revoking}
                onClick={() => void confirmRevoke()}
              >
                {revoking && <ActivityIndicator />}
                {revoking ? "Revoking…" : "Revoke"}
              </Button>
            </>
          }
        >
          <div className="settings-handoff-target">
            <Icon icon={LinkIcon} size="sm" variant="secondary" />
            <strong title={handoffTitle(confirmTarget)}>
              {handoffTitle(confirmTarget)}
            </strong>
            {confirmTarget.expiresAt && (
              <span>Expires {formatHandoffDate(confirmTarget.expiresAt)}</span>
            )}
          </div>
          {revokeError && <p role="alert">{revokeError}</p>}
        </Modal>
      )}
    </div>
  );
}

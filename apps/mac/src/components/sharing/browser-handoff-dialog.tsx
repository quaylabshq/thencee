import { createRequestId } from "../../lib/request-id.js";
import {
  ArrowUpRightIcon,
  GlobeIcon,
  LinkIcon,
  TriangleAlertIcon,
  UnlinkIcon,
  UsersIcon,
} from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";
import type {
  HandoffSessionSelection,
  LocalHandoffSelection,
  Project,
  ProjectResource,
  SessionSnapshotDownload,
} from "../../types.js";
import { ActivityIndicator } from "../ui/activity-indicator.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { Modal } from "../ui/modal.js";
import { SegmentedControl } from "../ui/segmented-control.js";
import { invoke } from "../platform/product-command.js";
import {
  consumerHandoffNotice,
  isConsumer,
} from "../access/knowledge-roles.js";
import { Switch } from "../ui/switch.js";
import "./browser-handoff-dialog.css";

const ATTACHMENT_LIMIT = 50;
const SNAPSHOT_CHANGED =
  "The session or a selected memory changed. Reopen the handoff to review it again.";
const SKILL_SNAPSHOT_CHANGED =
  "The session or a selected memory or skill changed. Reopen the handoff to review it again.";
const SECRET_PREFIX = "HANDOFF_SECRET:";

export interface HandoffCandidateMemory {
  version: string;
  id: string;
  slug: string;
  title: string;
  scope: "local" | "shared";
  preselected: boolean;
  byteSize: number;
  redactionCount: number;
  sourceLabel?: string;
}

export interface HandoffCandidateSkill {
  id: string;
  version: string;
  title: string;
  scope: "local" | "shared";
  sourceLabel?: string;
}

export interface HandoffCandidates {
  sessionSnapshot: (SessionSnapshotDownload | LocalHandoffSelection) & {
    title: string;
  };
  session: {
    id: string;
    title: string;
    source: string;
    messageCount: number;
    toolCallCount: number;
  };
  memories: HandoffCandidateMemory[];
  skills?: HandoffCandidateSkill[];
}

export interface CreateHandoffReceipt {
  id: string;
  url: string;
  createdAt: string;
  expiresAt: string;
  requestId: string;
  redactionCount: number;
  messageCount: number;
  toolCallCount: number;
  memoryCount: number;
  skillCount?: number;
}

export function formatHandoffDate(iso?: string | null) {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "numeric",
  }).format(new Date(parsed));
}

function countLabel(count: number, singular: string, plural: string) {
  return `${count} ${count === 1 ? singular : plural}`;
}

interface HandoffAttachment {
  id: string;
  title: string;
  sourceLabel?: string;
  redactionCount?: number;
}

function RedactionTag({ count }: { count: number }) {
  return (
    <span
      className="browser-handoff-redactions"
      title={`${countLabel(count, "secret", "secrets")} redacted`}
    >
      {count} redacted
    </span>
  );
}

function HandoffAttachments({
  label,
  options,
  selected,
  disabled,
  emptyLabel,
  onToggle,
}: {
  label: string;
  options: HandoffAttachment[];
  selected: ReadonlySet<string>;
  disabled: boolean;
  emptyLabel: string;
  onToggle: (id: string) => void;
}) {
  if (options.length === 0)
    return <p className="browser-handoff-empty">{emptyLabel}</p>;
  const selectionFull = selected.size >= ATTACHMENT_LIMIT;
  return (
    <div className="browser-handoff-list" role="group" aria-label={label}>
      {options.map(({ id, title, sourceLabel, redactionCount = 0 }) => {
        const checked = selected.has(id);
        const rowDisabled = disabled || (!checked && selectionFull);
        return (
          <label
            key={id}
            className="browser-handoff-option"
            data-disabled={(!checked && selectionFull) || undefined}
          >
            <input
              type="checkbox"
              checked={checked}
              disabled={rowDisabled}
              aria-label={[
                title,
                redactionCount > 0 && `${redactionCount} redacted`,
                sourceLabel,
              ]
                .filter(Boolean)
                .join(", ")}
              onChange={() => onToggle(id)}
            />
            <span className="browser-handoff-option-title" title={title}>
              {title}
            </span>
            {redactionCount > 0 && <RedactionTag count={redactionCount} />}
            {sourceLabel && (
              <span className="browser-handoff-source" title={sourceLabel}>
                {sourceLabel}
              </span>
            )}
          </label>
        );
      })}
    </div>
  );
}

function HandoffMessage({
  label,
  detail,
  alert = true,
  id,
  messageRef,
}: {
  label: string;
  detail?: string;
  alert?: boolean;
  id?: string;
  messageRef?: React.Ref<HTMLParagraphElement>;
}) {
  return (
    <p
      id={id}
      ref={messageRef}
      className="browser-handoff-message"
      role={alert ? "alert" : undefined}
      tabIndex={-1}
      title={detail}
    >
      <Icon icon={TriangleAlertIcon} size="sm" />
      <span>{label}</span>
      {detail && <span className="sr-only">. {detail}</span>}
    </p>
  );
}

function HandoffBlocked({
  title,
  action,
  detail,
}: {
  title: string;
  action?: string;
  detail?: string;
}) {
  return (
    <div
      className="browser-handoff-card browser-handoff-blocked"
      role="alert"
      title={detail}
    >
      <Icon icon={TriangleAlertIcon} size="sm" />
      <p>{title}</p>
      {action && <p>{action}</p>}
      {detail && <span className="sr-only">{detail}</span>}
    </div>
  );
}

function HandoffLoading() {
  return (
    <>
      <span className="sr-only" role="status">
        Loading handoff options…
      </span>
      <div className="browser-handoff-card" aria-hidden="true">
        <div className="browser-handoff-row browser-handoff-row--control">
          <span className="browser-handoff-bar" />
          <span className="browser-handoff-bar" />
        </div>
        <div className="browser-handoff-row">
          <span className="browser-handoff-bar" />
          <span className="browser-handoff-bar" />
        </div>
      </div>
      <div
        className="browser-handoff-card browser-handoff-card--fill"
        aria-hidden="true"
      >
        {Array.from({ length: 5 }, (_, index) => (
          <div className="browser-handoff-row" key={index}>
            <span className="browser-handoff-bar" />
            <span className="browser-handoff-bar" />
          </div>
        ))}
      </div>
    </>
  );
}

function AttachmentTab({
  label,
  count,
  full,
}: {
  label: string;
  count: number;
  full: boolean;
}) {
  return (
    <>
      {label}{" "}
      {count > 0 && (
        <span className="browser-handoff-count">
          {full ? `${count}/${ATTACHMENT_LIMIT}` : count}
        </span>
      )}
    </>
  );
}

function AccessLabel({ team }: { team: boolean }) {
  return (
    <>
      <Icon icon={team ? UsersIcon : GlobeIcon} size="sm" />
      {team ? "Team" : "Everyone"}
    </>
  );
}

const LINK_LIMIT_REACHED = "Link limit reached";
const failureLabels: [RegExp, string][] = [
  [/didn[’']t confirm|unexpected handoff/, "Link not confirmed"],
  [/Couldn[’']t reach/, "No connection"],
  [/too large|payload size limit/, "Too large"],
  [/active handoffs/, LINK_LIMIT_REACHED],
  [/hourly limit/, "Hourly limit reached"],
  [/doesn[’']t support browser handoffs/, "Update your service"],
  [/can[’']t go in the ZIP/, "Skill can’t be shared"],
  [/project is no longer available/, "Project unavailable"],
  [/no longer available|Session not found/, "Session unavailable"],
];

function failureLabel(kind: "secret" | "general", message: string) {
  if (kind === "secret") return "Secret found";
  return (
    failureLabels.find(([pattern]) => pattern.test(message))?.[1] ??
    "Couldn’t create the link"
  );
}

async function copyWhenReady(link: Promise<string>) {
  if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write)
    return navigator.clipboard.writeText(await link);
  return navigator.clipboard.write([
    new ClipboardItem({
      "text/plain": link.then(
        (text) => new Blob([text], { type: "text/plain" }),
      ),
    }),
  ]);
}

function validateReceiptUrl(
  raw: unknown,
  linkOrigin: string | null,
  projectHandoffId: string | null,
): string {
  const invalid = "The Thencee service returned an unexpected handoff link.";
  if (typeof raw !== "string" || !raw || !linkOrigin) throw new Error(invalid);
  let url: URL;
  let expected: URL;
  try {
    url = new URL(raw);
    expected = new URL(linkOrigin);
  } catch {
    throw new Error(invalid);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:")
    throw new Error(invalid);
  const validPath =
    projectHandoffId === null
      ? /^\/handoff\/[a-f0-9]{64}$/.test(url.pathname)
      : /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(
          projectHandoffId,
        ) && url.pathname === `/handoff/${projectHandoffId}`;
  if (
    url.origin !== expected.origin ||
    !validPath ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(invalid);
  return url.href;
}

const DEFAULT_SECRET_MESSAGE =
  "Thencee found a secret it couldn’t remove from this handoff, so nothing was sent.";

function parseHandoffFailure(failure: unknown): {
  kind: "secret" | "general";
  message: string;
  preserveRequestId: boolean;
} {
  const objectFailure =
    failure && typeof failure === "object"
      ? (failure as {
          message?: unknown;
          kind?: unknown;
          preserveRequestId?: unknown;
        })
      : null;
  const raw = (
    typeof objectFailure?.message === "string"
      ? objectFailure.message
      : failure instanceof Error
        ? failure.message
        : String(failure)
  ).trim();
  const isSecret =
    objectFailure?.kind === "secret" || raw.startsWith(SECRET_PREFIX);
  const cleanMessage = raw.startsWith(SECRET_PREFIX)
    ? raw.slice(SECRET_PREFIX.length).trim()
    : raw;
  if (isSecret) {
    return {
      kind: "secret",
      message: cleanMessage || DEFAULT_SECRET_MESSAGE,
      preserveRequestId: false,
    };
  }
  if (typeof objectFailure?.preserveRequestId === "boolean") {
    return {
      kind: "general",
      message: cleanMessage || "Couldn’t create the link.",
      preserveRequestId: objectFailure.preserveRequestId,
    };
  }
  const terminal =
    /^(400|404|409|413|422):/.test(raw) ||
    /^Invalid\b/.test(raw) ||
    raw.includes("This request ID was already used") ||
    raw.includes("Use a new request ID") ||
    raw.includes("doesn’t support browser handoffs") ||
    raw.includes("doesn't support browser handoffs") ||
    raw.includes("Handoff unavailable") ||
    /too large for your (?:Thencee|Orka) service/.test(raw) ||
    raw.includes("too large to send") ||
    raw.includes("exceeds payload size limit") ||
    raw.includes("no longer available") ||
    raw.includes("Account or service changed") ||
    raw.includes("Session not found") ||
    raw.includes("no readable conversation") ||
    raw.includes("Choose a session to hand off") ||
    raw.includes("Browser handoffs support Claude Code") ||
    raw.includes("rejected this handoff") ||
    raw.includes("Nothing was shared");
  return {
    kind: "general",
    message: cleanMessage || "Couldn’t create the link.",
    preserveRequestId: !terminal,
  };
}

export function BrowserHandoffDialog({
  resource,
  sessionSelection,
  accountId,
  serviceOrigin,
  linkOrigin,
  supportsSkills = false,
  project,
  stale,
  onConversationStale,
  onOpenHandoffs,
  onClose,
  onCloseAutoFocus,
}: {
  resource: ProjectResource;
  sessionSelection?: HandoffSessionSelection;
  accountId: string | null;
  serviceOrigin?: string;
  linkOrigin: string | null;
  supportsSkills?: boolean;
  project?: Pick<Project, "id" | "name" | "knowledgeRole">;
  stale: boolean;
  onConversationStale?: (resourceId: string) => void;
  onOpenHandoffs?: () => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  const [initialScope] = useState(() => ({ accountId, serviceOrigin }));
  const scopeChanged =
    !accountId ||
    !serviceOrigin ||
    accountId !== initialScope.accountId ||
    serviceOrigin !== initialScope.serviceOrigin;

  const [candidates, setCandidates] = useState<HandoffCandidates | null>(null);
  const [loading, setLoading] = useState(!(stale || scopeChanged));
  const [snapshotChanged, setSnapshotChanged] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loadAttempt, setLoadAttempt] = useState(0);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [tab, setTab] = useState<"memories" | "skills">("memories");
  const [includeToolCalls, setIncludeToolCalls] = useState(false);
  const [audience, setAudience] = useState<
    "unlisted" | { projectId: string } | null
  >(null);
  const [refusedProject, setRefusedProject] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<{
    kind: "secret" | "general";
    message: string;
  } | null>(null);
  const [receipt, setReceipt] = useState<
    (CreateHandoffReceipt & { team: boolean; memoryRedactions: number }) | null
  >(null);
  const [copied, setCopied] = useState(false);
  const [receiptError, setReceiptError] = useState<{
    label: string;
    detail?: string;
  } | null>(null);
  const [revocation, setRevocation] = useState<"none" | "pending" | "done">(
    "none",
  );

  const showReceipt = Boolean(receipt && !scopeChanged);
  const showStale =
    !showReceipt &&
    (scopeChanged || Boolean(snapshotChanged) || (stale && !submitting));

  const activeRef = useRef(true);
  const scopeRef = useRef({ accountId, serviceOrigin });
  scopeRef.current = { accountId, serviceOrigin };
  const pendingRequestRef = useRef<{
    signature: string;
    requestId: string;
  } | null>(null);
  const copyButtonRef = useRef<HTMLButtonElement>(null);
  const doneButtonRef = useRef<HTMLButtonElement>(null);
  const projectAlertRef = useRef<HTMLParagraphElement>(null);
  const openingHandoffsRef = useRef(false);
  const projectRef = useRef(project);
  projectRef.current = project;
  const toolsSwitchId = useId();

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
    };
  }, []);

  React.useLayoutEffect(() => {
    if (receipt && !scopeChanged) copyButtonRef.current?.focus();
  }, [receipt, scopeChanged]);

  React.useLayoutEffect(() => {
    if (revocation === "done") doneButtonRef.current?.focus();
  }, [revocation]);

  useEffect(() => {
    if (showStale || !accountId || !serviceOrigin) {
      setLoading(false);
      return;
    }
    let canceled = false;
    setLoading(true);
    setLoadError("");
    setSubmitError(null);
    pendingRequestRef.current = null;
    void invoke<HandoffCandidates>("handoff_candidates", {
      sessionId: resource.resourceId,
      sessionSnapshot: sessionSelection,
      accountId,
      serviceOrigin,
      ...(supportsSkills && { includeSkills: true }),
    })
      .then((result) => {
        if (canceled || !activeRef.current) return;
        setCandidates(result);
        setSelectedIds([]);
        setSelectedSkillIds([]);
        setIncludeToolCalls(false);
        const team = projectRef.current;
        setAudience(team && !isConsumer(team) ? { projectId: team.id } : null);
        setTab("memories");
        pendingRequestRef.current = null;
      })
      .catch((failure: unknown) => {
        if (canceled || !activeRef.current) return;
        setCandidates(null);
        const { message } = parseHandoffFailure(failure);
        if (
          message === SNAPSHOT_CHANGED ||
          message === SKILL_SNAPSHOT_CHANGED
        ) {
          if (message === SNAPSHOT_CHANGED && !sessionSelection?.conflictId)
            onConversationStale?.(resource.resourceId);
          setSnapshotChanged(message);
        } else setLoadError(message);
      })
      .finally(() => {
        if (!canceled && activeRef.current) setLoading(false);
      });
    return () => {
      canceled = true;
    };
  }, [
    loadAttempt,
    resource.resourceId,
    sessionSelection,
    accountId,
    serviceOrigin,
    showStale,
    supportsSkills,
    onConversationStale,
  ]);

  const memories = candidates?.memories ?? [];
  const selectedSet = new Set(selectedIds);
  const selectedMemories = memories.filter((memory) =>
    selectedSet.has(memory.id),
  );
  const orderedMemoryIds = selectedMemories.map((memory) => memory.id);
  const skills = supportsSkills ? (candidates?.skills ?? []) : [];
  const selectedSkillSet = new Set(selectedSkillIds);
  const selectedSkills = skills.filter((skill) =>
    selectedSkillSet.has(skill.id),
  );
  const hasMessages = (candidates?.session.messageCount ?? 0) > 0;
  const hasTools = (candidates?.session.toolCallCount ?? 0) > 0;
  const effectiveIncludeTools = hasTools && includeToolCalls;
  const projectChosen = audience !== null && audience !== "unlisted";
  const projectChanged = projectChosen && audience.projectId !== project?.id;
  const projectNotice = projectChanged
    ? "This project is no longer available. Reopen the handoff to review access."
    : isConsumer(project) || refusedProject
      ? consumerHandoffNotice
      : null;
  const canCreate =
    !submitting &&
    !loading &&
    !showStale &&
    hasMessages &&
    (audience === "unlisted" || (projectChosen && !projectNotice));
  const selectionSignature = JSON.stringify([
    resource.resourceId,
    orderedMemoryIds,
    effectiveIncludeTools,
    selectedSkills.map(({ id, version }) => [id, version]),
    audience,
  ]);

  useEffect(() => {
    if (!submitting && projectChosen && projectNotice)
      projectAlertRef.current?.focus();
  }, [submitting, projectChosen, projectNotice]);

  const attachments =
    tab === "skills"
      ? {
          region: "Project skills",
          empty: "No skills",
          options: skills,
          selected: selectedSkillSet,
          setSelected: setSelectedSkillIds,
        }
      : {
          region: "Project memories",
          empty: "No memories",
          options: memories,
          selected: selectedSet,
          setSelected: setSelectedIds,
        };

  const toggleAttachment = (id: string) => {
    setSubmitError(null);
    attachments.setSelected((current) => {
      if (current.includes(id)) return current.filter((item) => item !== id);
      return current.length < ATTACHMENT_LIMIT ? [...current, id] : current;
    });
  };

  const toggleAllAttachments = () => {
    setSubmitError(null);
    attachments.setSelected(
      attachments.selected.size > 0
        ? []
        : attachments.options.slice(0, ATTACHMENT_LIMIT).map(({ id }) => id),
    );
  };

  const submit = async () => {
    if (!canCreate || !candidates || !accountId || !serviceOrigin) return;
    const requestId =
      pendingRequestRef.current?.signature === selectionSignature
        ? pendingRequestRef.current.requestId
        : createRequestId();
    pendingRequestRef.current = { signature: selectionSignature, requestId };
    const startedAccount = accountId;
    const startedService = serviceOrigin;
    setSubmitting(true);
    setSubmitError(null);
    let linkReady: (url: string) => void = () => {};
    let linkFailed: () => void = () => {};
    const link = new Promise<string>((resolve, reject) => {
      linkReady = resolve;
      linkFailed = () => reject(new Error("No link was created."));
    });
    const copying = copyWhenReady(link).then(
      () => true,
      () => false,
    );
    try {
      const result = await invoke<CreateHandoffReceipt>("create_handoff", {
        input: {
          sessionId: resource.resourceId,
          sessionSnapshot: candidates.sessionSnapshot,
          memoryIds: orderedMemoryIds,
          memoryVersions: Object.fromEntries(
            selectedMemories.map((memory) => [memory.id, memory.version]),
          ),
          handoffNote: null,
          includeToolCalls: effectiveIncludeTools,
          ...(projectChosen && { projectId: audience.projectId }),
          ...(selectedSkills.length > 0 && {
            skillVersions: Object.fromEntries(
              selectedSkills.map((skill) => [skill.id, skill.version]),
            ),
          }),
          requestId,
          accountId: startedAccount,
          serviceOrigin: startedService,
        },
      });
      if (
        !activeRef.current ||
        scopeRef.current.accountId !== startedAccount ||
        scopeRef.current.serviceOrigin !== startedService
      )
        return;
      let validatedUrl: string;
      try {
        validatedUrl = validateReceiptUrl(
          result?.url,
          linkOrigin,
          projectChosen ? (result?.id ?? "") : null,
        );
      } catch (error) {
        throw {
          kind: "general",
          message:
            error instanceof Error
              ? error.message
              : "The Thencee service returned an unexpected handoff link.",
          preserveRequestId: true,
        };
      }
      pendingRequestRef.current = null;
      setReceipt({
        ...result,
        url: validatedUrl,
        team: projectChosen,
        memoryRedactions: selectedMemories.reduce(
          (total, memory) => total + memory.redactionCount,
          0,
        ),
      });
      setCopied(false);
      setReceiptError(null);
      linkReady(validatedUrl);
      void copying.then((written) => {
        if (!activeRef.current) return;
        setCopied(written);
        if (!written) setReceiptError({ label: "Couldn’t copy the link." });
      });
    } catch (failure: unknown) {
      if (
        !activeRef.current ||
        scopeRef.current.accountId !== startedAccount ||
        scopeRef.current.serviceOrigin !== startedService
      )
        return;
      const parsed = parseHandoffFailure(failure);
      if (
        parsed.message === SNAPSHOT_CHANGED ||
        parsed.message === SKILL_SNAPSHOT_CHANGED
      ) {
        pendingRequestRef.current = null;
        if (
          parsed.message === SNAPSHOT_CHANGED &&
          !candidates.sessionSnapshot.conflictId
        )
          onConversationStale?.(resource.resourceId);
        setSnapshotChanged(parsed.message);
        return;
      }
      if (!parsed.preserveRequestId) {
        pendingRequestRef.current = null;
      }
      if (projectChosen && parsed.message === consumerHandoffNotice) {
        setRefusedProject(true);
        return;
      }
      setSubmitError({ kind: parsed.kind, message: parsed.message });
    } finally {
      linkFailed();
      if (activeRef.current) setSubmitting(false);
    }
  };

  const copyLink = async () => {
    if (!receipt || scopeChanged) return;
    setReceiptError(null);
    try {
      await navigator.clipboard.writeText(receipt.url);
      if (activeRef.current) setCopied(true);
    } catch {
      if (!activeRef.current) return;
      setCopied(false);
      setReceiptError({ label: "Couldn’t copy the link." });
    }
  };

  const revokeLink = async () => {
    if (!receipt || scopeChanged || revocation !== "none") return;
    setRevocation("pending");
    setReceiptError(null);
    try {
      await invoke("revoke_handoff", {
        id: receipt.id,
        accountId,
        serviceOrigin,
      });
      if (activeRef.current) setRevocation("done");
    } catch (failure: unknown) {
      if (!activeRef.current) return;
      const { message: detail } = parseHandoffFailure(failure);
      if (/Handoff unavailable/.test(detail)) {
        setRevocation("done");
        return;
      }
      setRevocation("none");
      setReceiptError({ label: "Couldn’t revoke the link.", detail });
    }
  };

  const revoked = revocation === "done";
  const busy = submitting || revocation === "pending";
  const blocked =
    showStale || Boolean(loadError) || Boolean(candidates && !hasMessages);
  const failure =
    submitError && failureLabel(submitError.kind, submitError.message);
  const access = projectNotice && projectChosen ? null : audience;

  const message = showReceipt ? (
    receiptError ? (
      <HandoffMessage {...receiptError} />
    ) : receipt && !receipt.team && !revoked ? (
      <HandoffMessage
        label="Save this link. You won’t see it again."
        alert={false}
      />
    ) : null
  ) : blocked ? null : submitError && failure ? (
    <HandoffMessage label={failure} detail={submitError.message} />
  ) : projectNotice && audience !== "unlisted" ? (
    <HandoffMessage
      messageRef={projectAlertRef}
      label={projectChanged ? "Project unavailable" : "View-only role"}
      detail={projectNotice}
      alert={projectChosen}
    />
  ) : (
    <span className="browser-handoff-expiry">Expires 7 days</span>
  );

  const actions = showReceipt ? (
    <>
      {!revoked && (
        <Button
          size="sm"
          variant="tertiary"
          disabled={busy}
          onClick={() => void revokeLink()}
        >
          {revocation === "pending" ? "Revoking…" : "Revoke"}
        </Button>
      )}
      <Button
        ref={doneButtonRef}
        size="sm"
        variant="primary"
        disabled={busy}
        onClick={onClose}
      >
        Done
      </Button>
    </>
  ) : showStale || (candidates && !hasMessages) ? (
    <Button size="sm" onClick={onClose}>
      Close
    </Button>
  ) : loadError ? (
    <Button
      size="sm"
      variant="primary"
      onClick={() => setLoadAttempt((value) => value + 1)}
    >
      Try again
    </Button>
  ) : failure === LINK_LIMIT_REACHED && onOpenHandoffs ? (
    <Button
      size="sm"
      variant="primary"
      onClick={() => {
        openingHandoffsRef.current = true;
        onClose();
        onOpenHandoffs();
      }}
    >
      Manage links
    </Button>
  ) : (
    <Button
      size="sm"
      variant="primary"
      disabled={!canCreate}
      onClick={() => void submit()}
    >
      {submitting && <ActivityIndicator />}
      {submitting
        ? "Creating link…"
        : submitError
          ? "Try again"
          : "Create link"}
    </Button>
  );

  return (
    <Modal
      title={showReceipt ? "Handoff link ready" : "Share handoff link"}
      heading={candidates?.session.title || resource.title}
      headingMeta={
        candidates && !showReceipt
          ? countLabel(candidates.session.messageCount, "message", "messages")
          : undefined
      }
      className="browser-handoff-dialog"
      closeDisabled={busy}
      footer={
        <>
          <div className="browser-handoff-note">{message}</div>
          {actions}
        </>
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      onEscapeKeyDown={(event) => {
        if (busy) event.preventDefault();
      }}
      onCloseAutoFocus={(event) => {
        if (openingHandoffsRef.current) {
          openingHandoffsRef.current = false;
          event.preventDefault();
          return;
        }
        onCloseAutoFocus?.(event);
      }}
    >
      {showReceipt && receipt ? (
        <>
          <span className="sr-only" role="status">
            {revoked ? "Link revoked." : copied ? "Link copied." : ""}
          </span>
          <div className="browser-handoff-card">
            <div className="browser-handoff-row browser-handoff-row--control">
              <Icon
                icon={revoked ? UnlinkIcon : LinkIcon}
                size="sm"
                variant="secondary"
              />
              {revoked ? (
                <span className="browser-handoff-revoked">Link revoked</span>
              ) : (
                <>
                  <input
                    className="browser-handoff-url"
                    aria-label="Handoff link"
                    value={receipt.url}
                    readOnly
                    spellCheck={false}
                    onFocus={(event) => event.currentTarget.select()}
                  />
                  <Button
                    size="sm"
                    aria-label="Preview in browser"
                    disabled={busy}
                    onClick={() => {
                      setReceiptError(null);
                      void invoke("open_web_link", { url: receipt.url }).catch(
                        () =>
                          setReceiptError({
                            label: "Couldn’t open your browser.",
                          }),
                      );
                    }}
                  >
                    Preview
                    <Icon icon={ArrowUpRightIcon} size="sm" />
                  </Button>
                  <Button
                    ref={copyButtonRef}
                    size="sm"
                    className="browser-handoff-copy"
                    disabled={busy}
                    onClick={() => void copyLink()}
                  >
                    {copied ? "Copied" : "Copy link"}
                  </Button>
                </>
              )}
            </div>
            <div
              className="browser-handoff-row"
              data-revoked={revoked || undefined}
            >
              <span>Access</span>
              <span className="browser-handoff-value">
                <AccessLabel team={receipt.team} />
              </span>
            </div>
          </div>
          <dl
            className="browser-handoff-card browser-handoff-card--fill"
            aria-label="Handoff contents"
            data-revoked={revoked || undefined}
          >
            <div className="browser-handoff-row">
              <dt>Messages</dt>
              <dd className="browser-handoff-value">{receipt.messageCount}</dd>
            </div>
            <div className="browser-handoff-row">
              <dt>Memories</dt>
              <dd className="browser-handoff-value">
                {receipt.memoryRedactions > 0 && (
                  <RedactionTag count={receipt.memoryRedactions} />
                )}
                {receipt.memoryCount || "None"}
              </dd>
            </div>
            {supportsSkills && receipt.skillCount !== undefined && (
              <div className="browser-handoff-row">
                <dt>Skills</dt>
                <dd className="browser-handoff-value">
                  {receipt.skillCount || "None"}
                </dd>
              </div>
            )}
            <div className="browser-handoff-row">
              <dt>Tool calls</dt>
              <dd className="browser-handoff-value">
                {receipt.toolCallCount || (hasTools ? "Off" : "None")}
              </dd>
            </div>
            <div className="browser-handoff-row">
              <dt>Expires</dt>
              <dd className="browser-handoff-value">
                {formatHandoffDate(receipt.expiresAt) ?? "In 7 days"}
              </dd>
            </div>
          </dl>
        </>
      ) : showStale ? (
        scopeChanged ? (
          <HandoffBlocked
            title="Account or service changed"
            action="Open the handoff again"
          />
        ) : snapshotChanged ? (
          sessionSelection && snapshotChanged === SNAPSHOT_CHANGED ? (
            <HandoffBlocked
              title="This session changed"
              action="Reopen the session to review it"
            />
          ) : (
            <HandoffBlocked
              title="This session changed"
              action="Reopen to review it"
              detail={snapshotChanged}
            />
          )
        ) : (
          <HandoffBlocked title="This session is no longer available" />
        )
      ) : loading ? (
        <HandoffLoading />
      ) : loadError ? (
        <HandoffBlocked title="Couldn’t load this session" detail={loadError} />
      ) : candidates && !hasMessages ? (
        <HandoffBlocked title="No messages to share" />
      ) : candidates ? (
        <div
          className="browser-handoff-form"
          data-busy={submitting || undefined}
        >
          <div className="browser-handoff-card">
            <div className="browser-handoff-row browser-handoff-row--control">
              <span>Access</span>
              <SegmentedControl<"team" | "everyone" | "">
                label="Access"
                className="browser-handoff-access"
                value={
                  access === "unlisted" ? "everyone" : access ? "team" : ""
                }
                disabled={submitting}
                options={[
                  ...(project || projectChosen
                    ? [
                        {
                          value: "team" as const,
                          label: <AccessLabel team />,
                          disabled: Boolean(projectNotice),
                          title:
                            projectNotice ??
                            `Members of ${project?.name}, after they sign in`,
                        },
                      ]
                    : []),
                  {
                    value: "everyone",
                    label: <AccessLabel team={false} />,
                    title: "Anyone with the link, without signing in",
                  },
                ]}
                onChange={(value) => {
                  if (value === "team" && !project) return;
                  setSubmitError(null);
                  setAudience(
                    value === "team" ? { projectId: project!.id } : "unlisted",
                  );
                }}
              />
            </div>
            {hasTools && (
              <div className="browser-handoff-row">
                <label htmlFor={toolsSwitchId}>Include tool calls</label>
                <span className="browser-handoff-value">
                  {candidates.session.toolCallCount}
                </span>
                <Switch
                  id={toolsSwitchId}
                  checked={includeToolCalls}
                  disabled={submitting}
                  onChange={(event) => {
                    setSubmitError(null);
                    setIncludeToolCalls(event.currentTarget.checked);
                  }}
                />
              </div>
            )}
          </div>
          <section
            className="browser-handoff-card browser-handoff-card--fill"
            aria-label={attachments.region}
          >
            <div className="browser-handoff-row browser-handoff-row--tabs">
              <SegmentedControl
                label="Attachments"
                className="browser-handoff-tabs"
                value={tab}
                disabled={submitting}
                options={[
                  {
                    value: "memories",
                    label: (
                      <AttachmentTab
                        label="Memories"
                        count={selectedMemories.length}
                        full={
                          selectedMemories.length === ATTACHMENT_LIMIT &&
                          memories.length > ATTACHMENT_LIMIT
                        }
                      />
                    ),
                  },
                  ...(supportsSkills
                    ? [
                        {
                          value: "skills" as const,
                          label: (
                            <AttachmentTab
                              label="Skills"
                              count={selectedSkills.length}
                              full={
                                selectedSkills.length === ATTACHMENT_LIMIT &&
                                skills.length > ATTACHMENT_LIMIT
                              }
                            />
                          ),
                        },
                      ]
                    : []),
                ]}
                onChange={setTab}
              />
              {attachments.options.length > 0 && (
                <Button
                  size="sm"
                  disabled={submitting}
                  onClick={toggleAllAttachments}
                >
                  {attachments.selected.size > 0
                    ? "Clear all"
                    : attachments.options.length > ATTACHMENT_LIMIT
                      ? `Select up to ${ATTACHMENT_LIMIT}`
                      : "Select all"}
                </Button>
              )}
            </div>
            <HandoffAttachments
              key={tab}
              label={`${attachments.region} to attach`}
              options={attachments.options}
              selected={attachments.selected}
              disabled={submitting}
              emptyLabel={attachments.empty}
              onToggle={toggleAttachment}
            />
          </section>
        </div>
      ) : null}
    </Modal>
  );
}

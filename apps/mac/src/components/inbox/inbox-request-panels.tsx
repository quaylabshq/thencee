import { useId, useState, type ReactNode } from "react";
import { BoxIcon, HistoryIcon } from "lucide-react";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import { Modal } from "../ui/modal.js";
import { Textarea } from "../ui/textarea.js";
import { TextField } from "../ui/text-field.js";
import { AssignmentDetails, useAssignment } from "./inbox-agents.js";
import {
  availableAgents,
  executionLimit,
  stepAttribution,
} from "./inbox-routing.js";
import type { InboxDetail, InboxMessage } from "./use-inbox.js";
import {
  statusLabels,
  type Brief,
  type Decision,
  type Workers,
  type Work,
} from "./inbox-work.js";

const defaultSteps = ["Review the request", "Report findings"];
export type Panel =
  | "Agents"
  | "Progress"
  | "Decisions"
  | "Test evidence"
  | "Activity"
  | "Request brief"
  | "Edit brief"
  | "Assign agent"
  | "Source threads"
  | "Agent payload"
  | "Issue link"
  | "Issue draft"
  | "Cancel work"
  | { choice?: string; replace?: Decision };
export type Change =
  | {
      action: "reviewWork";
      reviewId: string;
      verdict: "approved" | "changes";
      detail: string;
    }
  | { action: "cancel" | "retry" }
  | { action: "resumeWorker"; assignmentId: string }
  | { action: "start"; workerId: string; goal: string }
  | { action: "answer"; answer: string; detail?: string; hold?: string }
  | {
      action: "edit";
      note?: string;
      verifyStep?: string;
      linkMessageId?: string;
      answer?: string;
      detail?: string;
      supersedes?: string;
    };

function newestFirst<T>(entries: T[] = []) {
  return entries.map((_, index) => entries[entries.length - 1 - index]);
}

export function requestTime(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (!Number.isFinite(date.valueOf())) return "";
  return (
    date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: "UTC",
    }) +
    " · " +
    date.toISOString().slice(11, 16) +
    " UTC"
  );
}

function Activity({ brief }: { brief: Brief }) {
  const events = newestFirst(brief.activity);
  if (!events.length) return <p>No activity yet.</p>;
  return (
    <>
      {events.map((item) => (
        <div className="request-event" key={item.id}>
          <span
            className="request-avatar"
            data-agent={item.actor !== "You" && item.actor !== "Thencee"}
          >
            {item.actor === "You" ? (
              "Y"
            ) : (
              <Icon icon={item.actor === "Thencee" ? HistoryIcon : BoxIcon} />
            )}
          </span>
          <div>
            <b>{item.actor}</b>
            <small>{requestTime(item.createdAt)}</small>
            <p>{item.text}</p>
          </div>
        </div>
      ))}
    </>
  );
}

export function Fact({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return children ? (
    <div className="request-fact">
      <span>{label}</span>
      <div>{children}</div>
    </div>
  ) : null;
}

interface Props {
  panel: Panel;
  state: Workers;
  message: InboxDetail;
  messages: InboxMessage[];
  busy: boolean;
  writable: boolean;
  agent: boolean;
  error?: string;
  staleEditor: boolean;
  refreshFailed: boolean;
  refresh: () => void;
  open: (panel: Panel) => void;
  close: () => void;
  send: (change: Change) => void;
  source: (id: string) => void;
}

function AssignAgent({
  state,
  message,
  send,
  busy,
  staleEditor,
  refreshFailed,
  refresh,
  close,
  error,
}: Props) {
  const route = useAssignment(availableAgents(state, message.projectId));
  const [instructions, setInstructions] = useState(message.body.slice(0, 4000));
  const disabledClose = busy && !refreshFailed && !staleEditor;
  return (
    <Modal
      title="Assign work"
      description={
        <>
          Choose an agent for <strong>{message.title}</strong>.
        </>
      }
      closeDisabled={disabledClose}
      onClose={close}
      error={error}
      fullWidthError
      footer={
        <>
          <Button disabled={disabledClose} onClick={close}>
            Cancel
          </Button>
          {refreshFailed ? (
            <Button onClick={refresh}>Try again</Button>
          ) : (
            <Button
              variant="primary"
              disabled={busy || !route.ready || !instructions.trim()}
              onClick={() => {
                if (route.workerId && route.ready && instructions.trim()) {
                  send({
                    action: "start",
                    workerId: route.workerId,
                    ...route.details,
                    goal: instructions.trim(),
                  });
                }
              }}
            >
              Assign
            </Button>
          )}
        </>
      }
    >
      <div className="request-panel">
        {route.fields(busy)}
        <Textarea
          label="Instructions"
          placeholder="Describe the work to delegate"
          rows={5}
          value={instructions}
          onChange={(event) => setInstructions(event.target.value)}
          disabled={busy && !staleEditor}
          readOnly={staleEditor}
          maxLength={4000}
        />
      </div>
    </Modal>
  );
}

function BriefEditor({ state, send, busy, staleEditor }: Props) {
  const brief = state.work?.brief;
  const [checklist, setChecklist] = useState(
    brief?.steps?.map((step) => step.label).join("\n") ?? "",
  );
  const initial = {
    target: brief?.target ?? "",
    revision: brief?.revision ?? "",
    deliverable: brief?.deliverable ?? "",
    limits: brief?.limits ?? "",
    hold: brief?.hold ?? "",
  };
  const [fields, setFields] = useState(initial);
  const labels = checklist
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const invalid =
    labels.length === 0 ||
    labels.length > 24 ||
    labels.some((label) => label.length > 200) ||
    new Set(labels).size !== labels.length;
  const changedLabels =
    labels.join("\n") !==
    (brief?.steps?.map((step) => step.label).join("\n") ?? "");
  const changes = {
    ...Object.fromEntries(
      Object.entries(fields).filter(
        ([key, value]) => value !== initial[key as keyof typeof initial],
      ),
    ),
    ...(changedLabels ? { checklist: labels } : {}),
  };
  return (
    <>
      {(["target", "revision", "deliverable", "limits", "hold"] as const).map(
        (key) => (
          <TextField
            key={key}
            label={
              {
                target: "Target",
                revision: "Revision",
                deliverable: "Deliverable",
                limits: "Limits",
                hold: "Keep on hold",
              }[key]
            }
            value={fields[key]}
            onChange={(event) =>
              setFields({ ...fields, [key]: event.target.value })
            }
            disabled={busy && !staleEditor}
            readOnly={staleEditor}
            maxLength={key === "target" ? 300 : key === "revision" ? 200 : 2000}
          />
        ),
      )}
      <Textarea
        label="Checklist"
        rows={4}
        value={checklist}
        placeholder={defaultSteps.join("\n")}
        disabled={busy && !staleEditor}
        readOnly={staleEditor}
        onChange={(event) => setChecklist(event.target.value)}
        error={
          invalid
            ? "Enter 1–24 distinct steps, up to 200 characters each."
            : undefined
        }
        hint="One step per line. Renaming a step clears its proof."
      />
      <p>
        Saving changes interrupts any active run. The agent will use the updated
        brief on its next pickup.
      </p>
      <Button
        variant="primary"
        onClick={() => {
          if (!invalid) send({ action: "edit", ...changes });
        }}
        disabled={busy || invalid || !Object.keys(changes).length}
      >
        Save brief
      </Button>
    </>
  );
}

function validIssueLink(answer: string) {
  try {
    const url = new URL(answer);
    return (
      answer.startsWith("https://") &&
      !/[\s\\]/.test(answer) &&
      !url.username &&
      !url.password
    );
  } catch {
    return false;
  }
}

function Answer({
  work,
  panel,
  busy,
  staleEditor,
  send,
}: {
  work: Work;
  panel: Extract<Panel, object>;
  busy: boolean;
  staleEditor: boolean;
  send: Props["send"];
}) {
  const { replace, choice } = panel;
  const prompt = replace ? replace.prompt : work.brief?.prompt;
  const [answer, setAnswer] = useState(choice ?? "");
  const [detail, setDetail] = useState("");
  const [hold, setHold] = useState(work.brief?.hold ?? "");
  const url = prompt?.kind === "url";
  const question = replace?.question ?? work.question;
  const draft = replace ? replace.draft : work.brief?.draft;
  const validLink = !url || validIssueLink(answer);
  const options = !choice && !replace ? [...new Set(prompt?.options)] : [];
  const optionId = useId();
  const previous =
    replace ??
    work.brief?.decisions?.find((item) => item.id === prompt?.supersedes);
  return (
    <>
      <b>{prompt?.title ?? question}</b>
      {question && prompt?.title && question !== prompt.title && (
        <p>{question}</p>
      )}
      {previous && <Fact label="Replaces">{previous.answer}</Fact>}
      {!replace && prompt?.detail && <p>{prompt.detail}</p>}
      {!replace && prompt?.recommended && (
        <Fact label="Suggested">{prompt.recommended}</Fact>
      )}
      {!replace && prompt?.reason && prompt.reason !== prompt.detail && (
        <details className="request-options">
          <summary>Why this is needed</summary>
          <p>{prompt.reason}</p>
        </details>
      )}
      {draft && <pre>{draft}</pre>}
      {options.length > 0 && (
        <fieldset className="request-options" disabled={busy}>
          <legend>Choose an option</legend>
          {options.map((option) => (
            <label className="request-permission" key={option}>
              <input
                type="radio"
                name={optionId}
                checked={answer === option}
                onChange={() => setAnswer(option)}
              />
              {option}
            </label>
          ))}
        </fieldset>
      )}
      <Textarea
        label={url ? "Issue link" : undefined}
        aria-label={url ? undefined : "Private answer"}
        rows={2}
        maxLength={4000}
        value={answer}
        onChange={(event) => setAnswer(event.target.value)}
        disabled={busy && !staleEditor}
        readOnly={staleEditor}
        error={
          answer && !validLink
            ? "Use an HTTPS link without credentials."
            : undefined
        }
      />
      <details
        className="request-options"
        open={Boolean(work.brief?.hold) && !replace}
      >
        <summary>Details and limits</summary>
        <Textarea
          label="Details and limits"
          rows={2}
          maxLength={2000}
          value={detail}
          onChange={(event) => setDetail(event.target.value)}
          disabled={busy && !staleEditor}
          readOnly={staleEditor}
        />
        {!replace && (
          <TextField
            label="Keep on hold"
            maxLength={2000}
            value={hold}
            onChange={(event) => setHold(event.target.value)}
            disabled={busy && !staleEditor}
            readOnly={staleEditor}
          />
        )}
      </details>
      <small>
        Your answer stays in this private request.{" "}
        {work.routing
          ? "It does not change access or authorize external actions."
          : "The agent has read-only access."}
      </small>
      <Button
        variant="primary"
        className="request-send"
        disabled={busy || !answer.trim() || !validLink}
        onClick={() =>
          send(
            replace
              ? {
                  action: "edit",
                  supersedes: replace.id,
                  answer: answer.trim(),
                  detail: detail.trim(),
                }
              : {
                  action: "answer",
                  answer: answer.trim(),
                  detail: detail.trim(),
                  hold: hold.trim(),
                },
          )
        }
      >
        {replace ? "Replace decision" : "Send answer"}
      </Button>
    </>
  );
}

function SourceThreads({
  message,
  messages,
  state,
  source,
  busy,
  staleEditor,
  send,
  writable,
}: Props) {
  const linked = state.work?.brief?.linked ?? [];
  const [link, setLink] = useState("");
  const candidates = messages.filter(
    (item) =>
      item.projectId === message.projectId &&
      item.id !== message.id &&
      !linked.some((other) => other.messageId === item.id),
  );
  const list = useId();
  return (
    <>
      <p>Replies in the source thread follow its original sharing settings.</p>
      <Button onClick={() => source(message.id)}>Open source thread</Button>
      <Fact label="Message ID">
        <code>{message.id}</code>
      </Fact>
      {linked.map((item) => (
        <Button key={item.messageId} onClick={() => source(item.messageId)}>
          {item.title}
        </Button>
      ))}
      {writable && (
        <>
          <TextField
            label="Related message ID"
            list={list}
            value={link}
            onChange={(event) => setLink(event.target.value)}
            disabled={busy && !staleEditor}
            readOnly={staleEditor}
            hint="Link a message from the same Inbox. The agent receives its reference only."
          />
          <datalist id={list}>
            {candidates.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </datalist>
          <Button
            disabled={
              busy ||
              !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(
                link.trim(),
              ) ||
              link.trim() === message.id
            }
            onClick={() => send({ action: "edit", linkMessageId: link.trim() })}
          >
            Link thread
          </Button>
        </>
      )}
    </>
  );
}

function RecordDetails({ work }: { work: Work }) {
  const brief = work.brief;
  return (
    <>
      <Fact label="Goal">{work.goal}</Fact>
      <Fact label="Target">{brief?.target}</Fact>
      <Fact label="Revision">{brief?.revision}</Fact>
      <Fact label="Deliverable">{brief?.deliverable}</Fact>
      <Fact label="Limits">{brief?.limits}</Fact>
      <Fact label="On hold">{brief?.hold}</Fact>
      <Fact label="Last update">{work.summary}</Fact>
      <Fact label="Result">{work.result}</Fact>
      <Fact label="Evidence">{work.evidence}</Fact>
    </>
  );
}

export function RequestPanel(props: Props) {
  const { panel, open, close, state, agent, writable, busy, send, message } =
    props;
  const { work } = state;
  const brief = work?.brief ?? {};
  const finished = work?.status === "finished";
  const editable = writable && !agent;
  const canChangeBrief =
    editable && !finished && work?.routing !== "local" && !brief.inboxThread;
  const trackedSteps = brief.inboxThread ? undefined : brief.steps;
  if (panel === "Assign agent") return <AssignAgent {...props} />;
  const body = () => {
    switch (panel) {
      case "Edit brief":
        return <BriefEditor {...props} />;
      case "Agents":
        return (
          work && (
            <AssignmentDetails
              work={work}
              projectId={message.projectId}
              directory={state}
            />
          )
        );
      case "Test evidence":
      case "Progress":
        return (
          <>
            {panel === "Test evidence" && work?.routing && (
              <AssignmentDetails work={work} projectId={message.projectId} />
            )}
            {work?.evidence && <Fact label="Evidence">{work.evidence}</Fact>}
            {brief.proof && <Fact label="Proof">{brief.proof}</Fact>}
            {!brief.steps?.length && !work?.evidence && !brief.proof && (
              <p>No evidence yet.</p>
            )}
            {trackedSteps?.map((step) => (
              <div className="request-record" key={step.id}>
                <b>{step.label}</b>
                <small>
                  {stepAttribution(work, step) || step.status}
                  {step.verified && " · Verified by you"}
                  {!step.verified &&
                    step.status === "done" &&
                    " · Reported complete"}
                  {step.revision && " · " + step.revision}
                </small>
                <p>{step.evidence || "No evidence yet."}</p>
                {editable &&
                  !work?.brief?.ownerReview &&
                  step.status === "done" &&
                  !step.verified &&
                  step.evidence && (
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        send({ action: "edit", verifyStep: step.id })
                      }
                    >
                      Verify step
                    </Button>
                  )}
              </div>
            ))}
            {canChangeBrief && (
              <Button onClick={() => open("Edit brief")}>Edit checklist</Button>
            )}
          </>
        );
      case "Decisions":
        return (
          <>
            {!brief.decisions?.length && <p>Decisions will appear here.</p>}
            {newestFirst(brief.decisions).map((item) => (
              <div key={item.id} className="request-record">
                <small>
                  {requestTime(item.createdAt)} ·{" "}
                  {item.outdated
                    ? "Earlier scope"
                    : item.replacedBy
                      ? "Replaced"
                      : item.supersedes
                        ? "Replacement"
                        : "Active"}
                </small>
                {item.target && (
                  <small>
                    {[item.target, item.revision].filter(Boolean).join(" · ")}
                  </small>
                )}
                <p>{item.question}</p>
                <b>
                  {item.replacedBy || item.outdated ? (
                    <s>{item.answer}</s>
                  ) : (
                    item.answer
                  )}
                </b>
                {item.detail && <p>{item.detail}</p>}
                {item.draft && (
                  <details>
                    <summary>Reviewed draft</summary>
                    <pre>{item.draft}</pre>
                  </details>
                )}
                {canChangeBrief && !item.replacedBy && !item.outdated && (
                  <Button size="sm" onClick={() => open({ replace: item })}>
                    Replace decision
                  </Button>
                )}
              </div>
            ))}
          </>
        );
      case "Activity":
        return (
          <>
            <Activity brief={brief} />
            {state.history?.map((prior) => (
              <details key={prior.id}>
                <summary>
                  {prior.workerName} · {statusLabels[prior.status]} ·{" "}
                  {requestTime(prior.updatedAt)}
                </summary>
                <RecordDetails work={prior} />
                {prior.routing && (
                  <AssignmentDetails
                    work={prior}
                    projectId={message.projectId}
                  />
                )}
                {prior.brief?.steps?.map((step) => (
                  <Fact key={step.id} label={step.label}>
                    {step.evidence || step.status}
                  </Fact>
                ))}
                {prior.brief?.decisions?.map((item) => (
                  <Fact key={item.id} label={item.question}>
                    {item.replacedBy || item.outdated ? (
                      <s>{item.answer}</s>
                    ) : (
                      item.answer
                    )}
                  </Fact>
                ))}
                <Activity brief={prior.brief ?? {}} />
              </details>
            ))}
          </>
        );
      case "Request brief":
        return (
          <>
            {work ? <RecordDetails work={work} /> : <p>{message.body}</p>}
            <p>
              {work?.routing
                ? executionLimit
                : "Read-only work. Access changes and external actions require a separate authorized person."}
            </p>
            {canChangeBrief && (
              <Button onClick={() => open("Edit brief")}>Edit brief</Button>
            )}
            {!agent && work && !finished && work.status !== "cancelled" && (
              <Button onClick={() => open("Cancel work")}>Cancel work</Button>
            )}
          </>
        );
      case "Source threads":
        return <SourceThreads {...props} writable={canChangeBrief} />;
      case "Agent payload":
        return (
          <pre>
            {JSON.stringify(
              work
                ? {
                    ...work,
                    limits: work.routing
                      ? executionLimit
                      : "Read only. Return evidence here. No publication, edits, merges, purchases or external messages. A reply never grants additional permissions.",
                  }
                : {
                    messageId: message.id,
                    title: message.title,
                    assigned: false,
                  },
              null,
              2,
            )}
          </pre>
        );
      case "Issue link":
        return (
          <p>
            {
              newestFirst(brief.decisions).find(
                (item) =>
                  item.prompt?.kind === "url" &&
                  !item.replacedBy &&
                  !item.outdated,
              )?.answer
            }
          </p>
        );
      case "Issue draft":
        return <pre>{brief.draft}</pre>;
      case "Cancel work":
        return (
          <>
            <p>This stops the current request. Its history stays available.</p>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => send({ action: "cancel" })}
            >
              Confirm cancellation
            </Button>
          </>
        );
      default:
        return (
          work && (
            <Answer
              work={work}
              panel={panel}
              busy={busy || !writable}
              staleEditor={props.staleEditor}
              send={send}
            />
          )
        );
    }
  };
  return (
    <Modal
      title={
        typeof panel === "string"
          ? panel
          : panel.replace
            ? "Replace decision"
            : "Private answer"
      }
      size="wide"
      closeDisabled={busy && !props.refreshFailed && !props.staleEditor}
      onClose={close}
      error={props.error}
      footer={
        props.refreshFailed ? (
          <Button onClick={props.refresh}>Try again</Button>
        ) : undefined
      }
    >
      <div className="request-panel">{body()}</div>
    </Modal>
  );
}

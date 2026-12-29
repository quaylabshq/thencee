import { useId, useRef, useState, type FormEvent } from "react";
import { createRequestId } from "../../lib/request-id.js";
import { Button } from "../ui/button.js";
import { Field } from "../ui/field.js";
import { Icon } from "../ui/icon.js";
import { Modal } from "../ui/modal.js";
import { Textarea } from "../ui/textarea.js";
import { TextField } from "../ui/text-field.js";
import {
  InboxImagePicker,
  inboxImagesTooLarge,
  inboxInvalidSubmission,
  readInboxImages,
  useInboxImageSelection,
} from "./inbox-image-picker.js";
import { InboxDestinationIcon } from "./inbox-icons.js";
import {
  inboxFailure,
  useSendInboxMessage,
  type InboxAccount,
  type InboxDestinations,
} from "./use-inbox.js";

import { useAssignment } from "./inbox-agents.js";
import { projectAgents, type AgentDirectory } from "./inbox-routing.js";
const PRIVATE = "private";
const AUTHOR_LIMIT = 120;
const METADATA_LIMIT = 8192;
const METADATA_DEPTH_LIMIT = 64;

function parseMetadata(text: string): Record<string, unknown> | undefined {
  if (!text.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error("Enter a valid JSON object.");
  }
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Enter a valid JSON object.");
  if (Object.keys(value).length === 0) return undefined;
  if (
    Object.prototype.hasOwnProperty.call(value, "projectId") ||
    Object.prototype.hasOwnProperty.call(value, "projectName")
  )
    throw new Error(
      "Thencee fills in the project ID and name for team messages.",
    );
  const depths = new WeakMap<object, number>();
  const encoded = JSON.stringify(
    value,
    function (this: object, key, entry: unknown) {
      if (
        key.includes("\0") ||
        (typeof entry === "string" && entry.includes("\0"))
      )
        throw new Error("Remove null characters from the metadata.");
      if (
        typeof entry === "number" &&
        (!Number.isFinite(entry) ||
          (Number.isInteger(entry) && !Number.isSafeInteger(entry)))
      )
        throw new Error("Enter large numbers as JSON strings.");
      if (!entry || typeof entry !== "object") return entry;
      const depth = (depths.get(this) ?? 0) + 1;
      if (depth > METADATA_DEPTH_LIMIT)
        throw new Error("Keep metadata within 64 nested levels.");
      // Preserve the request ID when a retry changes only JSON formatting.
      const normalized = Array.isArray(entry)
        ? entry
        : Object.fromEntries(
            Object.entries(entry).sort(([left], [right]) =>
              left < right ? -1 : left === right ? 0 : 1,
            ),
          );
      depths.set(normalized, depth);
      return normalized;
    },
  );
  // The service escapes Unicode line and paragraph separators in compact JSON.
  const serviceEncoding = encoded
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  if (new TextEncoder().encode(serviceEncoding).length > METADATA_LIMIT)
    throw new Error("Use at most 8 KB of metadata.");
  return JSON.parse(encoded) as Record<string, unknown>;
}

export function InboxComposer({
  account,
  destinations,
  directory,
  onClose,
  onSent,
}: {
  account: InboxAccount;
  destinations: InboxDestinations;
  directory?: AgentDirectory;
  onClose: () => void;
  onSent: (assigned?: string) => void;
}) {
  const destinationId = useId();
  const formId = useId();
  const [destination, setDestination] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [author, setAuthor] = useState("");
  const [metadata, setMetadata] = useState("");
  const [busy, setBusy] = useState(false);
  const selection = useInboxImageSelection();
  const [validation, setValidation] = useState<{
    field: "author" | "metadata";
    message: string;
  }>();
  const authorInput = useRef<HTMLInputElement>(null);
  const metadataInput = useRef<HTMLTextAreaElement>(null);
  const details = useRef<HTMLDetailsElement>(null);
  const attempted = useRef<{ payload: string; id: string } | null>(null);
  const submitting = useRef(false);
  const mutation = useSendInboxMessage(account);
  const agents = projectAgents(
    directory,
    destination === PRIVATE ? "" : destination,
  );
  const route = useAssignment(agents, true);
  const [revision, setRevision] = useState("");
  const assigning = !!route.selection;
  const canSend =
    (!assigning ||
      (route.ready &&
        !!route.workerId &&
        body.trim().length <= 4000 &&
        (!route.cloud || /^[a-f0-9]{40}([a-f0-9]{24})?$/.test(revision)))) &&
    Boolean(title.trim() && body.trim()) &&
    (destination === PRIVATE
      ? destinations.privateAvailable
      : destinations.projects.some((project) => project.id === destination));
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSend || submitting.current) return;
    const label = author.trim();
    if (Array.from(label).length > AUTHOR_LIMIT) {
      setValidation({
        field: "author",
        message: "Use at most 120 characters.",
      });
      if (details.current) details.current.open = true;
      authorInput.current?.focus();
      return;
    }
    let parsed: Record<string, unknown> | undefined;
    try {
      parsed = parseMetadata(metadata);
    } catch (error) {
      setValidation({
        field: "metadata",
        message:
          error instanceof Error && !(error instanceof RangeError)
            ? error.message
            : "Use a simpler JSON object.",
      });
      if (details.current) details.current.open = true;
      metadataInput.current?.focus();
      return;
    }
    setValidation(undefined);
    submitting.current = true;
    setBusy(true);
    try {
      const images = await readInboxImages(selection.files).catch(() => {
        selection.setError(
          "Couldn’t read the selected images. Choose them again.",
        );
        return null;
      });
      if (!images) return;
      const draft = {
        projectId: destination === PRIVATE ? undefined : destination,
        title: title.trim(),
        ...(assigning && {
          dispatch: {
            workerId: route.workerId,
            goal: body.trim(),
            ...route.details,
            ...(route.cloud && { revision }),
            dispatchVersion: 1,
            agentVersion: 1,
            orchestrationVersion: 1,
          },
        }),
        body: body.trim(),
        ...(label && { author: label }),
        ...(parsed && { metadata: parsed }),
        ...(images.length > 0 && { images }),
      };
      const payload = JSON.stringify(draft);
      if (attempted.current?.payload !== payload)
        attempted.current = { payload, id: createRequestId() };
      const sent = await mutation.mutateAsync({
        ...draft,
        id: attempted.current.id,
      });
      onSent(assigning ? sent.id : undefined);
    } catch {
      // Mutation state carries the failure and the request ID is kept for retry.
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };
  const close = () => {
    if (!submitting.current) onClose();
  };
  const sendError = mutation.isError
    ? inboxFailure(mutation.error, "unavailable")
      ? "This destination is no longer available."
      : inboxFailure(mutation.error, "images_too_large")
        ? inboxImagesTooLarge
        : inboxFailure(mutation.error, "invalid_submission")
          ? inboxInvalidSubmission
          : "Couldn’t confirm delivery. Retry to check this message."
    : undefined;
  const edit = (change: (value: string) => void, value: string) => {
    if (mutation.isError) mutation.reset();
    change(value);
  };
  return (
    <Modal
      title="New message"
      onClose={close}
      closeDisabled={busy}
      error={sendError}
      fullWidthError
      footer={
        <>
          <Button size="sm" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            size="sm"
            variant="primary"
            form={formId}
            type="submit"
            disabled={!canSend || busy}
          >
            {busy
              ? "Sending…"
              : assigning
                ? "Create and assign"
                : "Send message"}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="inbox-compose"
        onSubmit={(event) => void submit(event)}
      >
        <Field id={destinationId} label="Destination" disabled={busy}>
          <select
            id={destinationId}
            className="ui-field__input inbox-destination"
            value={destination}
            required
            disabled={busy}
            onChange={(event) => {
              route.reset();
              setRevision("");
              edit(setDestination, event.target.value);
            }}
          >
            <option value="" disabled>
              Choose a destination
            </option>
            {destinations.privateAvailable && (
              <option value={PRIVATE}>Only me</option>
            )}
            {destinations.projects.map((project) => (
              <option key={project.id} value={project.id}>
                Team · {project.name}
              </option>
            ))}
          </select>
          <Icon
            icon={InboxDestinationIcon}
            size="sm"
            className="inbox-destination-chevron"
          />
        </Field>
        <TextField
          label="Title"
          value={title}
          maxLength={160}
          required
          disabled={busy}
          onChange={(event) => edit(setTitle, event.target.value)}
        />
        <Textarea
          label="Message"
          value={body}
          maxLength={8000}
          required
          disabled={busy}
          onChange={(event) => edit(setBody, event.target.value)}
        />
        {destination && (agents.available || assigning) && (
          <div className="inbox-assignment">
            {route.fields(busy)}
            {assigning && (
              <>
                {route.cloud && (
                  <TextField
                    label="Revision"
                    value={revision}
                    onChange={(event) => setRevision(event.target.value.trim())}
                    disabled={busy}
                    placeholder="Full Git commit hash"
                    required
                  />
                )}
                <small>
                  {destination === PRIVATE
                    ? "Only you can see this message."
                    : "The team sees the message. Agent work stays private."}{" "}
                  {route.local || route.coordinator
                    ? "Starts automatically when the approved agents are online."
                    : "The connected agent picks up this request automatically."}
                </small>
                {body.trim().length > 4000 && (
                  <p role="alert">
                    Keep the task under 4,001 characters or send it unassigned.
                  </p>
                )}
              </>
            )}
          </div>
        )}
        {destinations.imagesSupported && (
          <InboxImagePicker
            selection={selection}
            disabled={busy}
            onEdit={() => {
              if (mutation.isError) mutation.reset();
            }}
          />
        )}
        {(destinations.detailsSupported || author || metadata) && (
          <details ref={details} className="inbox-details">
            <summary>Author and metadata</summary>
            <div className="inbox-optional-fields">
              <TextField
                ref={authorInput}
                label="Author name (optional)"
                hint="The signed-in sender is also shown."
                error={
                  validation?.field === "author"
                    ? validation.message
                    : undefined
                }
                value={author}
                maxLength={AUTHOR_LIMIT * 2}
                disabled={busy}
                onChange={(event) => {
                  if (validation?.field === "author") setValidation(undefined);
                  edit(setAuthor, event.target.value);
                }}
              />
              <Textarea
                ref={metadataInput}
                className="inbox-metadata-input"
                label="Metadata (optional)"
                hint="A JSON object. Team messages get the project ID and name."
                placeholder={'{"repositoryName":"docs"}'}
                error={
                  validation?.field === "metadata"
                    ? validation.message
                    : undefined
                }
                value={metadata}
                rows={3}
                spellCheck={false}
                disabled={busy}
                onChange={(event) => {
                  if (validation?.field === "metadata")
                    setValidation(undefined);
                  edit(setMetadata, event.target.value);
                }}
              />
            </div>
          </details>
        )}
      </form>
    </Modal>
  );
}

import { Fragment, memo } from "react";
import { replaceEqualDeep } from "@tanstack/react-query";
import { Button } from "../../ui/button.js";
import { Notes } from "./annotations.js";
import { PromptImages, ToolRows, type Timeline } from "./live-controls.js";
import { LiveMarkdown } from "./live-markdown.js";
import { Sender } from "./sender.js";
import type { Message, Scope, Snapshot } from "./session.js";

export function groupByPosition<T extends { position: number }>(rows?: T[]) {
  const groups = new Map<number, T[]>();
  for (const row of rows ?? []) {
    const group = groups.get(row.position);
    if (group) group.push(row);
    else groups.set(row.position, [row]);
  }
  return groups;
}

type Note = NonNullable<Snapshot["notes"]>[number];
type Tool = Timeline["tools"][number];

type TurnActions = {
  scope: Scope;
  roomId?: string;
  canNote?: boolean;
  addToDraft?: (text: string) => void;
  refresh: () => void;
  inspectFiles: (position: number) => void;
};

export const TranscriptHistory = memo(function TranscriptHistory({
  messages,
  limit,
  tools,
  notes,
  assistantName,
  ownerId,
  roomOwnerName,
  archived,
  newFrom,
  ...actions
}: TurnActions & {
  /** The first message added since the last visit, marked with a line. */
  newFrom?: number;
  messages: Message[];
  limit: number;
  tools: Map<number, Tool[]>;
  notes: Map<number, Note[]>;
  assistantName: string;
  ownerId: string;
  roomOwnerName?: string;
  archived?: boolean;
}) {
  const first = Math.max(0, messages.length - limit);
  return messages.slice(first).map((message, index) => {
    const position = first + index;
    const name =
      message.role === "assistant"
        ? assistantName
        : message.authorName?.trim() ||
          (roomOwnerName === undefined
            ? "You"
            : message.authorId && message.authorId !== ownerId
              ? "Teammate"
              : roomOwnerName.trim() || "Session host");
    // Your own prompts sit on the right; teammates' on the left, named.
    const mine =
      message.role === "user" &&
      (message.authorId || ownerId) === actions.scope.accountId;
    return (
      <Fragment key={position}>
        {position === newFrom && (
          <div className="live-new" role="separator" aria-label="New messages">
            New
          </div>
        )}
      <TranscriptTurn
        {...actions}
        message={message}
        name={name}
        mine={mine}
        ownerId={ownerId}
        position={position}
        tools={tools.get(position)}
        notes={notes.get(position)}
        archived={archived}
      />
      </Fragment>
    );
  });
});

const TranscriptTurn = memo(
  function TranscriptTurn({
    message,
    name,
    mine,
    position,
    ownerId,
    tools,
    archived,
    inspectFiles,
    ...noteProps
  }: TurnActions & {
    message: Message;
    name: string;
    mine: boolean;
    ownerId: string;
    position: number;
    tools?: Tool[];
    notes?: Note[];
    archived?: boolean;
  }) {
    const fileCount = message.files?.length ?? 0;
    return (
      <Notes
        {...noteProps}
        position={position}
        files={
          fileCount ? (
            <Button
              size="sm"
              variant="tertiary"
              onClick={() => inspectFiles(position)}
            >
              {fileCount === 1 ? "1 file" : fileCount + " files"}
            </Button>
          ) : null
        }
      >
        <ToolRows rows={tools} ended={archived} />
        <Bubble
          message={message}
          position={position}
          ownerId={ownerId}
          name={name}
          mine={mine}
        />
      </Notes>
    );
  },
  (previous, next) => replaceEqualDeep(previous, next) === previous,
);

export function Bubble({
  message,
  name,
  position,
  ownerId,
  mine,
}: {
  message: Message;
  name: string;
  position?: number;
  ownerId?: string;
  mine?: boolean;
}) {
  return (
    <article
      tabIndex={-1}
      data-position={position}
      className="live-message"
      data-role={message.role}
      data-mine={mine || undefined}
      aria-label={message.role === "user" ? undefined : name}
    >
      {message.role === "user" && (
        <div className="live-author">
          <Sender name={name} memberId={message.authorId || ownerId || ""} />
          {!mine && <span aria-hidden="true">{name}</span>}
        </div>
      )}
      <PromptImages images={message.images} />
      <LiveMarkdown text={message.text} streaming={position === undefined} />
    </article>
  );
}

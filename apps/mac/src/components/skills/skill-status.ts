import type { BadgeTone } from "../ui/badge.js";
import {
  ArrowDownToLineIcon,
  BanIcon,
  CircleAlertIcon,
  ClockIcon,
  CloudAlertIcon,
  FileWarningIcon,
  FolderClosedIcon,
  HourglassIcon,
  MessageSquareIcon,
  MonitorDownIcon,
  PauseIcon,
  PencilIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { Project, ProjectResource } from "../../types.js";
import type { IconGlyph } from "../ui/icons.js";
import type { SkillReviewState } from "./skill-review-state.js";
import {
  isSkillConflictMessage,
  type AttentionItem,
} from "../sync/sync-attention.js";
import {
  isSourceFolderError,
  isTerminalUploadError,
} from "../sync/sync-issues.js";

export type SkillStatusKey =
  | "conflict"
  | "upload-failed"
  | "could-not-read"
  | "sync-issue"
  | "sharing-blocked"
  | "update-blocked"
  | "awaiting-approval"
  | "update-available"
  | "ready-to-install"
  | "suggestion"
  | "sharing-queued"
  | "sharing-paused"
  | "local-edits"
  | "disconnected";

export interface IndexStatus<Key extends string = string> {
  key: Key;
  label: string;
  tone: BadgeTone;
  icon: IconGlyph;
}

type SkillStatus = IndexStatus<SkillStatusKey>;

const status = (
  key: SkillStatusKey,
  label: string,
  tone: BadgeTone,
  icon: IconGlyph,
): SkillStatus => ({ key, label, tone, icon });

export const skillStatuses: SkillStatus[] = [
  status("conflict", "Conflict", "danger", TriangleAlertIcon),
  status("upload-failed", "Upload failed", "danger", CloudAlertIcon),
  status("could-not-read", "Couldn’t read", "danger", FileWarningIcon),
  status("sync-issue", "Sync issue", "danger", CircleAlertIcon),
  status("sharing-blocked", "Sharing blocked", "warning", BanIcon),
  status("update-blocked", "Update blocked", "warning", BanIcon),
  status("awaiting-approval", "Awaiting approval", "warning", HourglassIcon),
  status("update-available", "Update available", "info", MonitorDownIcon),
  status("ready-to-install", "Ready to install", "info", ArrowDownToLineIcon),
  status("suggestion", "Suggestion", "info", MessageSquareIcon),
  status("sharing-queued", "Sharing queued", "neutral", ClockIcon),
  status("sharing-paused", "Sharing paused", "neutral", PauseIcon),
  status("local-edits", "Local edits", "neutral", PencilIcon),
  status("disconnected", "Folder disconnected", "neutral", FolderClosedIcon),
];

const byKey = new Map(skillStatuses.map((item) => [item.key, item]));
const tones: BadgeTone[] = ["danger", "warning", "info", "neutral"];

export const statusRank = (value: IndexStatus | null) =>
  value ? tones.indexOf(value.tone) : tones.length;

export function groupedSkillStatus(statuses: (IndexStatus | null)[]) {
  const others = statuses.filter((status) => status?.key !== "disconnected");
  return others.length
    ? others.sort((a, b) => statusRank(a) - statusRank(b))[0]
    : statuses[0];
}

export interface SkillStatusInput {
  resource: ProjectResource;
  project?: Project;
  conflicted: boolean;
  attention?: AttentionItem;
  review: SkillReviewState;
}

const unreadable =
  /^(Cannot|Could not|Couldn’t|Couldn't) (read|scan)\b|^Cannot inspect skill folder$/i;

const legacyReadError =
  /^(?:IO error for operation on .+: )?(?:Operation not permitted|No such file or directory|Input\/output error|Permission denied|Not a directory|Is a directory) \(os error (?:1|2|5|13|20|21)\)$/;

export const isReadFailure = (error: string, ownFile: boolean) =>
  unreadable.test(error) || (ownFile && legacyReadError.test(error));

function couldNotRead(
  resource: ProjectResource,
  { source, error }: AttentionItem["errors"][number],
) {
  return isReadFailure(
    error,
    source.endsWith(`:scan:skills/${resource.logicalPath}`),
  );
}

export function skillStatus({
  resource,
  project,
  conflicted,
  attention,
  review,
}: SkillStatusInput): SkillStatus | null {
  const pick = (key: SkillStatusKey) => byKey.get(key) ?? null;
  if (conflicted) return pick("conflict");

  const sharingBlocked = resource.local && resource.sharing === "blocked";
  const uploads =
    attention?.uploads.filter(({ error }) => !isSourceFolderError(error)) ?? [];
  const blockedUpload =
    sharingBlocked &&
    uploads.length === 1 &&
    isTerminalUploadError(uploads[0].error);
  if (uploads.length && !blockedUpload) return pick("upload-failed");

  const errors = attention?.errors.filter(
    ({ error }) =>
      !isSourceFolderError(error) &&
      (!review.incomingBlocked || !isSkillConflictMessage(error)),
  );
  if (errors?.length)
    return pick(
      errors.every((error) => couldNotRead(resource, error))
        ? "could-not-read"
        : "sync-issue",
    );

  if (resource.local) {
    if (sharingBlocked) return pick("sharing-blocked");
    if (resource.sharing === "approval") return pick("awaiting-approval");
    if (resource.sharing === "queued") return pick("sharing-queued");
    if (resource.sharing === "paused") return pick("sharing-paused");
    return null;
  }
  if (review.incomingBlocked) return pick("update-blocked");
  if (review.pending) return pick("awaiting-approval");
  if (review.incoming)
    return pick(
      review.binding?.installationState === "review_pending"
        ? "ready-to-install"
        : "update-available",
    );
  if (attention?.requests.some((request) => request.canReview))
    return pick("suggestion");
  if (review.outgoing || resource.localChanges) return pick("local-edits");
  const source = project?.sources
    ? project.sources.find((entry) => entry.id === resource.sourceId)
    : project;
  if (source && !source.path && !review.binding?.globalSkillInstalled)
    return pick("disconnected");
  return null;
}

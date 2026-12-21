import type { AccessMode } from "@portable/protocol";

export const existingAccessNames: Record<AccessMode, string> = {
  hidden: "No access",
  read: "Read only",
  suggest: "Suggest changes for approval",
  publish: "Read and write",
};

export const readOnlyNotice =
  "Your editing access changed. Permissions are read-only.";

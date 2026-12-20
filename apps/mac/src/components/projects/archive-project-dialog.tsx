import { FolderIcon } from "lucide-react";
import type { Project } from "../../types.js";
import { Button } from "../ui/button.js";
import { Modal } from "../ui/modal.js";
import { projectLabel } from "../workspace/project-navigation.js";

export function ArchiveProjectDialog({
  project,
  onArchive,
  onClose,
  onCloseAutoFocus,
}: {
  project: Project;
  onArchive: () => void;
  onClose: () => void;
  onCloseAutoFocus?: (event: Event) => void;
}) {
  return (
    <Modal
      title="Archive project?"
      subject={{ icon: FolderIcon, name: projectLabel(project) }}
      closeLabel="Cancel"
      className="settings-confirm project-lifecycle-confirm"
      size="compact"
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
      footer={
        <Button
          size="sm"
          variant="secondary"
          className="project-lifecycle-danger"
          onClick={onArchive}
        >
          Archive project
        </Button>
      }
    >
      <p>Pending invites and public links are removed for good.</p>
    </Modal>
  );
}

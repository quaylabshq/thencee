import { useState } from "react";
import { Button } from "./button.js";
import { Modal } from "./modal.js";
import "./image-preview.css";

export function ImagePreview({
  src,
  label,
  onClose,
}: {
  src: string;
  label: string;
  onClose: () => void;
}) {
  const [previewMode, setPreviewMode] = useState<"fit" | "actual">("fit");
  return (
    <Modal
      title={label}
      size="wide"
      onClose={onClose}
      footer={
        <Button
          size="sm"
          onClick={() =>
            setPreviewMode(previewMode === "fit" ? "actual" : "fit")
          }
        >
          {previewMode === "fit" ? "Actual size" : "Fit to window"}
        </Button>
      }
    >
      <div
        className="ui-image-preview"
        data-actual-size={previewMode === "actual" || undefined}
        role="region"
        aria-label="Image preview"
        tabIndex={0}
      >
        <img src={src} alt={label} />
      </div>
    </Modal>
  );
}

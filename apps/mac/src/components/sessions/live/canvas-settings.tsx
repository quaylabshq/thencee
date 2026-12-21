import { useState } from "react";
import { Button } from "../../ui/button.js";
import { Modal } from "../../ui/modal.js";
import { TextField } from "../../ui/text-field.js";
import type { Local } from "./session.js";

/** The gear's window: rename, sharing, and the canvas's heavier actions.
 * Mode lives in the message box, so it isn't repeated here. */
export function CanvasSettings({
  host,
  close,
  save,
  shared,
  pending,
  share,
  keepPrivate,
  manageAccess,
  fork,
  end,
  closeCanvas,
  disabledReason,
}: {
  host: Local;
  close: () => void;
  save: (title: string, mode: string) => Promise<void>;
  shared: boolean;
  /** Goes to the team with the first message. */
  pending?: boolean;
  share?: () => void;
  keepPrivate?: () => void;
  manageAccess?: () => void;
  fork?: () => void;
  end?: () => void;
  closeCanvas?: () => void;
  disabledReason?: string;
}) {
  const [title, rename] = useState(host.title);
  const [busy, setBusy] = useState(false);
  const [error, show] = useState("");
  async function apply() {
    setBusy(true);
    try {
      await save(title.trim(), "");
      close();
    } catch (e) {
      show(String(e));
    } finally {
      setBusy(false);
    }
  }
  const unchanged = title.trim() === host.title;
  const sharingAction = shared ? manageAccess : pending ? keepPrivate : share;
  return (
    <Modal
      title="Canvas settings"
      className="live-dialog canvas-settings"
      fullWidthError
      closeDisabled={busy}
      onClose={() => {
        if (!busy) close();
      }}
      error={error}
      footer={
        <>
          <Button disabled={busy} onClick={close}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !title.trim() || unchanged}
            onClick={() => void apply()}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="live-form">
        <TextField
          label="Name"
          disabled={busy || !!disabledReason}
          value={title}
          maxLength={120}
          onChange={(e) => rename(e.target.value)}
        />
        <div className="canvas-setting-rows">
          {(sharingAction || shared || pending) && (
            <div className="canvas-setting-row">
              <strong>Sharing</strong>
              <span className="canvas-setting-value">
                {shared
                  ? "Shared with Team"
                  : pending
                    ? "Shares with the first message"
                    : "Only me"}
              </span>
              {sharingAction && (
                <Button size="sm" disabled={busy} onClick={sharingAction}>
                  {shared ? "Manage access" : pending ? "Keep private" : "Share"}
                </Button>
              )}
            </div>
          )}
          {fork && (
            <div className="canvas-setting-row">
              <strong>Fork canvas</strong>
              <Button size="sm" disabled={busy} onClick={fork}>
                Fork
              </Button>
            </div>
          )}
          {end && (
            <div className="canvas-setting-row">
              <strong>End sharing</strong>
              <Button size="sm" className="canvas-danger" disabled={busy} onClick={end}>
                End sharing
              </Button>
            </div>
          )}
          {closeCanvas && (
            <div className="canvas-setting-row">
              <strong>Close canvas</strong>
              <Button
                size="sm"
                className="canvas-danger"
                disabled={busy}
                onClick={closeCanvas}
              >
                Close canvas
              </Button>
            </div>
          )}
        </div>
        {disabledReason && <p>{disabledReason}</p>}
      </div>
    </Modal>
  );
}

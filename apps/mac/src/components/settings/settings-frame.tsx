import type { ReactNode } from "react";
import { Button } from "../ui/button.js";
import { DialogFrame, DialogTitle } from "../ui/modal.js";
import "./settings-frame.css";

export function SettingsFrame({
  navigation,
  version,
  onOpen,
  onClose,
  children,
}: {
  navigation: ReactNode;
  version?: string;
  onOpen: () => boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <DialogFrame
      onClose={onClose}
      className="settings-frame"
      onOpenAutoFocus={(event) => {
        event.preventDefault();
        if (onOpen()) return;
        (event.currentTarget as HTMLElement)
          .querySelector<HTMLElement>('[aria-current="page"]')
          ?.focus();
      }}
      onCloseAutoFocus={(event) => {
        if (document.activeElement !== document.body) event.preventDefault();
      }}
    >
      <DialogTitle>Settings</DialogTitle>
      <aside className="settings-frame-sidebar">
        {navigation}
        {version && <p>Thencee {version}</p>}
      </aside>
      {children}
      <Button size="sm" className="settings-frame-close" onClick={onClose}>
        Close settings
      </Button>
    </DialogFrame>
  );
}

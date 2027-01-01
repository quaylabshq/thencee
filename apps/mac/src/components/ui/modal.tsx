import React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";
import { motion } from "motion/react";
import { IconButton } from "./icon-button.js";
import { useUiMotion } from "./use-ui-motion.js";
import { ToastViewport, useToastEscape } from "./toasts.js";
import "./modal.css";

const sizes = {
  compact: "th-dialog--sm",
  default: "",
  wide: "th-dialog--lg",
};

export type ModalSize = "compact" | "default" | "wide";

interface DialogEvents {
  theme?: "light" | "dark";
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onKeyDownCapture?: React.KeyboardEventHandler<HTMLDivElement>;
  dismissOnBackdrop?: boolean;
  backdropClassName?: string;
}

export interface ModalProps extends DialogEvents {
  title: string;
  heading?: string;
  headingMeta?: string;
  description?: React.ReactNode;
  subject?: {
    icon?: React.ComponentType<{ "aria-hidden": true }>;
    name: string;
    meta?: string;
  };
  progress?: string;
  onClose: () => void;
  size?: ModalSize;
  footer?: React.ReactNode;
  error?: string;
  fullWidthError?: boolean;
  closeButton?: boolean;
  closeLabel?: string;
  closeDisabled?: boolean;
  className?: string;
  children?: React.ReactNode;
  legacyFrame?: boolean;
}

export function Modal({
  title,
  heading,
  headingMeta,
  description,
  subject,
  progress,
  onClose,
  size = "default",
  footer,
  error,
  fullWidthError = false,
  closeButton = true,
  closeLabel = "Close",
  closeDisabled,
  className = "",
  children,
  legacyFrame = false,
  ...events
}: ModalProps) {
  const hasFooter = Boolean(footer || error || progress);
  if (legacyFrame)
    return (
      <DialogFrame
        {...events}
        onClose={onClose}
        className={`modal toast-host-modal ${className}`.trim()}
      >
        <Dialog.Title className="sr-only">{title}</Dialog.Title>
        {children}
      </DialogFrame>
    );
  return (
    <DialogFrame
      {...events}
      onClose={onClose}
      accessibleLabel={heading ? title : undefined}
      onOpenAutoFocus={focusModalContent}
      className={`modal toast-host-modal th-dialog ${sizes[size]} ${className}`
        .replace(/\s+/g, " ")
        .trim()}
    >
      <div className="th-dialog__header">
        <Dialog.Title className="th-dialog__title" title={heading ?? title}>
          {heading ?? title}
        </Dialog.Title>
        {headingMeta && <span className="th-dialog__meta">{headingMeta}</span>}
        {closeButton && (
          <IconButton
            icon={XIcon}
            size="sm"
            variant="tertiary"
            aria-label={closeLabel}
            title="Close"
            disabled={closeDisabled}
            onClick={onClose}
          />
        )}
      </div>
      <div className="th-dialog__body" data-has-footer={hasFooter || undefined}>
        {subject && (
          <div className="th-dialog__subject">
            {subject.icon && <subject.icon aria-hidden />}
            <h3 className="th-dialog__subject-name" title={subject.name}>
              {subject.name}
            </h3>
            {subject.meta && (
              <span className="th-dialog__subject-meta" title={subject.meta}>
                {subject.meta}
              </span>
            )}
          </div>
        )}
        {description && <p className="th-dialog__description">{description}</p>}
        {children}
      </div>
      {hasFooter && (
        <footer
          className="th-dialog__footer"
          data-full-width-error={error && fullWidthError ? true : undefined}
        >
          {error && (
            <p
              className="th-dialog__error"
              role="alert"
              title={error}
              tabIndex={fullWidthError ? 0 : undefined}
            >
              {error}
            </p>
          )}
          {!error && progress && (
            <p className="th-dialog__progress" role="status">
              {progress}
            </p>
          )}
          {footer}
        </footer>
      )}
    </DialogFrame>
  );
}

export function Drawer({
  title,
  onClose,
  className = "",
  children,
  ...events
}: DialogEvents & {
  title: string;
  onClose: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <DialogFrame
      {...events}
      onClose={onClose}
      className={`drawer ${className}`.trim()}
      entryScale={1}
    >
      <Dialog.Title className="sr-only">{title}</Dialog.Title>
      {children}
    </DialogFrame>
  );
}

function focusModalContent(event: Event) {
  const frame = event.currentTarget as HTMLElement;
  event.preventDefault();
  const candidates = [
    ...frame.querySelectorAll<HTMLElement>("[data-autofocus]"),
    ...frame.querySelectorAll<HTMLElement>(
      ":is(.th-dialog__body, .th-dialog__footer) :is(input, select, textarea, button, a[href], [tabindex])",
    ),
  ];
  const usable = candidates.filter(
    (candidate) => candidate.tabIndex >= 0 && !candidate.matches(":disabled"),
  );
  const safe = usable.filter(
    (candidate) => !candidate.matches("[data-danger]"),
  );
  if (safe.length < usable.length)
    safe.push(
      ...frame.querySelectorAll<HTMLElement>(".th-dialog__header button"),
    );
  for (const candidate of safe) {
    candidate.focus();
    if (document.activeElement === candidate) return;
  }
  frame.focus();
}

export function DialogTitle({ children }: { children: string }) {
  return <Dialog.Title className="sr-only">{children}</Dialog.Title>;
}

export function DialogFrame({
  theme,
  onClose,
  className,
  children,
  accessibleLabel,
  onOpenAutoFocus,
  onEscapeKeyDown,
  onCloseAutoFocus,
  onKeyDownCapture,
  dismissOnBackdrop = false,
  backdropClassName = "",
  entryScale = 0.97,
}: DialogEvents & {
  onClose: () => void;
  className: string;
  children: React.ReactNode;
  accessibleLabel?: string;
  onOpenAutoFocus?: (event: Event) => void;
  entryScale?: number;
}) {
  const { transition, reduced } = useUiMotion("--duration-slow");
  const [hostsToasts, setHostsToasts] = React.useState(
    reduced || entryScale === 1,
  );
  const dismissToastOnEscape = useToastEscape();
  const [returnFocusTo] = React.useState(() =>
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  return (
    <Dialog.Root open onOpenChange={(value) => !value && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay
          asChild
          onPointerDown={
            dismissOnBackdrop
              ? (event) => {
                  if (
                    event.button === 0 &&
                    !event.defaultPrevented &&
                    event.target === event.currentTarget
                  )
                    onClose();
                }
              : undefined
          }
        >
          <motion.div
            className={`overlay-backdrop ${backdropClassName}`.trim()}
            initial={reduced ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={transition}
          />
        </Dialog.Overlay>
        <Dialog.Content
          data-theme={theme}
          asChild
          className={className}
          aria-describedby={undefined}
          {...(accessibleLabel && {
            "aria-label": accessibleLabel,
            "aria-labelledby": undefined,
          })}
          onKeyDownCapture={onKeyDownCapture}
          onOpenAutoFocus={onOpenAutoFocus}
          onEscapeKeyDown={(event) => {
            if (!dismissToastOnEscape(event)) onEscapeKeyDown?.(event);
          }}
          onCloseAutoFocus={(event) => {
            onCloseAutoFocus?.(event);
            if (event.defaultPrevented) return;
            event.preventDefault();
            returnFocusTo?.focus();
          }}
        >
          <motion.div
            initial={reduced ? false : { opacity: 0, scale: entryScale }}
            animate={{ opacity: 1, scale: 1 }}
            transition={transition}
            onAnimationComplete={() => setHostsToasts(true)}
          >
            {children}
            {hostsToasts && <ToastViewport modal />}
          </motion.div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

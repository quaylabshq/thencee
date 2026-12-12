import { ChevronRightIcon, EllipsisIcon } from "lucide-react";
import React, { useRef, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import { useRender } from "@base-ui/react/use-render";
import { Button } from "./button.js";
import { IconButton } from "./icon-button.js";
import type { IconGlyph } from "./icons.js";
import { hasNativeTextMenu } from "../../hooks/use-web-view-menu-policy.js";
import "./item-menu.css";

export const ITEM_MENU_CAP = 8;

export interface ItemMenuAction {
  id: string;
  label: string;
  icon: IconGlyph;
  group?: string;
  onSelect: () => void;
  disabled?: boolean;
  reason?: string;
  danger?: boolean;
  separator?: boolean;
  children?: ItemMenuAction[];
  restoreFocus?: boolean;
}

function separators(actions: ItemMenuAction[]) {
  let group: string | undefined;
  return actions.map((action, index) => {
    const changed =
      action.group !== undefined &&
      group !== undefined &&
      action.group !== group;
    group = action.group ?? group;
    return index > 0 && (Boolean(action.separator) || changed);
  });
}

function ActionLabel({ action }: { action: ItemMenuAction }) {
  return (
    <>
      <action.icon className="item-menu-icon" size={16} aria-hidden />
      <span className="item-menu-label">{action.label}</span>
    </>
  );
}

function MenuItems({
  actions,
  onSelect,
}: {
  actions: ItemMenuAction[];
  onSelect: (action: ItemMenuAction) => void;
}) {
  const separated = separators(actions);
  return actions.map((action, index) => (
    <React.Fragment key={action.id}>
      {separated[index] && <Menu.Separator className="item-menu-separator" />}
      {action.children?.length ? (
        <Menu.SubmenuRoot closeParentOnEsc>
          <Menu.SubmenuTrigger
            className="item-menu-action"
            disabled={action.disabled}
            title={action.reason}
          >
            <ActionLabel action={action} />
            <ChevronRightIcon size={14} aria-hidden="true" />
          </Menu.SubmenuTrigger>
          <Menu.Portal>
            <Menu.Positioner
              className="item-menu-positioner"
              collisionPadding={10}
              sideOffset={4}
            >
              <Menu.Popup className="item-menu-content">
                <MenuItems actions={action.children} onSelect={onSelect} />
              </Menu.Popup>
            </Menu.Positioner>
          </Menu.Portal>
        </Menu.SubmenuRoot>
      ) : (
        <Menu.Item
          className="item-menu-action"
          data-danger={action.danger || undefined}
          disabled={action.disabled}
          title={action.reason}
          onClick={() => {
            onSelect(action);
            action.onSelect();
          }}
        >
          <ActionLabel action={action} />
        </Menu.Item>
      )}
    </React.Fragment>
  ));
}

function swallowDismissingClick() {
  let timer = 0;
  const stop = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
    disarm();
  };
  const settle = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(disarm);
  };
  const listeners = {
    click: stop,
    pointerup: settle,
    pointercancel: settle,
    pointerdown: disarm,
    keydown: disarm,
  };
  function disarm() {
    window.clearTimeout(timer);
    for (const [type, listener] of Object.entries(listeners))
      document.removeEventListener(type, listener, true);
  }
  for (const [type, listener] of Object.entries(listeners))
    document.addEventListener(type, listener, true);
}

export function ItemContextMenu({
  actions,
  label,
  children,
  disabled = false,
  onOpenChange,
}: {
  actions: ItemMenuAction[];
  label: string;
  children: React.ReactElement;
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const trigger = useRef<HTMLElement>(null);
  const selected = useRef(false);
  const keyboard = useRef(false);
  const [anchor, setAnchor] = useState<{
    getBoundingClientRect: () => DOMRect;
  }>();
  const open = (point?: DOMRect) => {
    setAnchor(point && { getBoundingClientRect: () => point });
    if (point) selected.current = false;
    onOpenChange?.(Boolean(point));
  };
  const element = useRender({
    render: children,
    ref: trigger,
    props: {
      "data-item-menu-open": anchor ? "" : undefined,
      onClickCapture(event: React.MouseEvent) {
        if (event.ctrlKey) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      onContextMenuCapture(event: React.MouseEvent) {
        if (hasNativeTextMenu(event.target)) event.stopPropagation();
      },
      onContextMenu(event: React.MouseEvent) {
        if (disabled || event.defaultPrevented) return;
        event.preventDefault();
        open(new DOMRect(event.clientX, event.clientY));
      },
      onKeyDown(event: React.KeyboardEvent<HTMLElement>) {
        if (
          !disabled &&
          !hasNativeTextMenu(event.target) &&
          (event.key === "ContextMenu" ||
            (event.shiftKey && event.key === "F10"))
        ) {
          event.preventDefault();
          event.stopPropagation();
          keyboard.current = true;
          const bounds = event.currentTarget.getBoundingClientRect();
          event.currentTarget.dispatchEvent(
            new MouseEvent("contextmenu", {
              bubbles: true,
              cancelable: true,
              clientX: bounds.left + 8,
              clientY: bounds.bottom,
            }),
          );
        }
      },
    },
  });
  if (!actions.length) return children;
  return (
    <>
      {element}
      <Menu.Root
        modal={false}
        open={Boolean(anchor)}
        onOpenChange={(value, details) => {
          if (value) return;
          open();
          if (details.reason === "outside-press") swallowDismissingClick();
        }}
      >
        <Menu.Portal>
          <Menu.Positioner
            className="item-menu-positioner"
            anchor={anchor}
            positionMethod="fixed"
            side="right"
            align="start"
            sideOffset={2}
            collisionPadding={10}
          >
            <Menu.Popup
              className="item-menu-content"
              aria-label={label}
              onClick={(event) => event.stopPropagation()}
              onKeyDown={(event) => event.stopPropagation()}
              onFocus={(event) => {
                if (keyboard.current && event.target === event.currentTarget)
                  event.currentTarget
                    .querySelector<HTMLElement>("[role=menuitem]")
                    ?.focus();
                keyboard.current = false;
              }}
              finalFocus={() => !selected.current && trigger.current}
            >
              <MenuItems
                actions={actions}
                onSelect={(action) => {
                  selected.current = action.restoreFocus === false;
                }}
              />
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}

export function ItemMenuButton({
  actions,
  label,
  children,
  contentClassName,
  disabled,
  size = "sm",
  triggerRef,
  onOpenChange,
}: {
  actions: ItemMenuAction[];
  label: string;
  children?: React.ReactNode;
  contentClassName?: string;
  disabled?: boolean;
  size?: "sm" | "md" | "lg";
  triggerRef?: React.Ref<HTMLButtonElement>;
  onOpenChange?: (open: boolean) => void;
}) {
  const selected = useRef(false);
  return (
    <Menu.Root
      modal={false}
      onOpenChange={(open, details) => {
        if (open) selected.current = false;
        else if (details.reason === "outside-press") swallowDismissingClick();
        onOpenChange?.(open);
      }}
    >
      <Menu.Trigger
        ref={triggerRef}
        disabled={disabled || !actions.length}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => event.stopPropagation()}
        render={
          children ? (
            <Button size={size} aria-label={label}>
              {children}
            </Button>
          ) : (
            <IconButton
              icon={EllipsisIcon}
              variant="tertiary"
              size={size}
              aria-label={label}
            />
          )
        }
      />
      <Menu.Portal>
        <Menu.Positioner
          className="item-menu-positioner"
          align="end"
          sideOffset={5}
          collisionPadding={10}
        >
          <Menu.Popup
            className={
              contentClassName
                ? `item-menu-content ${contentClassName}`
                : "item-menu-content"
            }
            aria-label={label}
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            finalFocus={() => !selected.current}
          >
            <MenuItems
              actions={actions}
              onSelect={(action) => {
                selected.current = action.restoreFocus === false;
              }}
            />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

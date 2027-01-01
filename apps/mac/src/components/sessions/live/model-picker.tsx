import React, { forwardRef, useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronRight } from "lucide-react";
import type { Options } from "./live-controls.js";

export const effortLabel = (value: string) =>
  value === "xhigh"
    ? "Extra high"
    : value.charAt(0).toUpperCase() + value.slice(1);

type Model = Options["models"][number];

type PickerProps = {
  models: Model[];
  current?: Model;
  effort?: string;
  allowDefaultEffort?: boolean;
  disabled: boolean;
  choose: (setting: "model" | "effort", value: string) => Promise<void>;
};

export function ModelPicker({
  models,
  current,
  effort,
  allowDefaultEffort,
  disabled,
  choose,
}: PickerProps) {
  const [levels, showLevels] = useState(false);
  const efforts = current?.efforts ?? [];
  const list = useRef<HTMLDivElement>(null);
  const effortButton = useRef<HTMLButtonElement>(null);
  const effortMenu = useRef<HTMLDivElement>(null);
  function edges() {
    const el = list.current;
    if (!el) return;
    el.dataset.above = String(el.scrollTop > 1);
    el.dataset.below = String(
      el.scrollHeight - el.scrollTop - el.clientHeight > 1,
    );
  }
  useLayoutEffect(edges, [models]);
  return (
    <>
      {models.length ? (
        <div className="session-model-list" ref={list} onScroll={edges}>
          {models.map((model) => (
            <Row
              key={model.id}
              title={model.id}
              disabled={disabled && model !== current}
              aria-pressed={model === current}
              onClick={() => {
                if (model !== current) void choose("model", model.id);
              }}
            >
              <span>{model.name}</span>
              {model === current && <Check size={15} />}
            </Row>
          ))}
        </div>
      ) : (
        <small>Provider default</small>
      )}
      {efforts.length > 0 && (
        <div
          className="session-effort"
          onMouseEnter={() => showLevels(true)}
          onMouseLeave={() => showLevels(false)}
        >
          <hr />
          <Row
            aria-haspopup="true"
            aria-expanded={levels}
            ref={effortButton}
            onClick={() => showLevels(true)}
            onKeyDown={(event) => {
              if (event.key !== "ArrowRight") return;
              event.preventDefault();
              showLevels(true);
              requestAnimationFrame(() =>
                effortMenu.current?.querySelector("button")?.focus(),
              );
            }}
          >
            <span>Effort</span>
            <span className="session-effort-value">
              {effort && efforts.includes(effort)
                ? effortLabel(effort)
                : "Default"}
            </span>
            <ChevronRight size={14} />
          </Row>
          {levels && (
            <div
              ref={effortMenu}
              className="session-effort-menu"
              role="group"
              aria-label="Effort"
            >
              {(allowDefaultEffort ? ["", ...efforts] : efforts).map(
                (level) => (
                  <Row
                    key={level}
                    disabled={disabled}
                    aria-pressed={level === effort}
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowLeft" && event.key !== "Escape")
                        return;
                      event.preventDefault();
                      event.stopPropagation();
                      showLevels(false);
                      effortButton.current?.focus();
                    }}
                    onClick={() => {
                      if (level !== effort) void choose("effort", level);
                      showLevels(false);
                    }}
                  >
                    <span>{level ? effortLabel(level) : "Default"}</span>
                    {level === effort && <Check size={15} />}
                  </Row>
                ),
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

const Row = forwardRef<
  HTMLButtonElement,
  React.ButtonHTMLAttributes<HTMLButtonElement>
>(function Row(props, ref) {
  return <button type="button" {...props} ref={ref} />;
});

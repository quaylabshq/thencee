import { useLayoutEffect, useRef, useState } from "react";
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
  disabled: boolean;
  choose: (setting: "model" | "effort", value: string) => Promise<void>;
};

/** Models as a plain list; effort opens beside it from one row. */
export function ModelPicker({
  models,
  current,
  effort,
  disabled,
  choose,
}: PickerProps) {
  const [levels, showLevels] = useState(false);
  const efforts = current?.efforts ?? [];
  const list = useRef<HTMLDivElement>(null);
  // Fades the edge that has more models past it.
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
            <button
              type="button"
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
            </button>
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
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "Escape") {
              if (!levels) return;
              event.stopPropagation();
              showLevels(false);
            }
          }}
        >
          <hr />
          <button
            type="button"
            aria-haspopup="true"
            aria-expanded={levels}
            onClick={() => showLevels(true)}
            onKeyDown={(event) => {
              if (event.key === "ArrowRight") showLevels(true);
            }}
          >
            <span>Effort</span>
            <span className="session-effort-value">
              {effort && efforts.includes(effort)
                ? effortLabel(effort)
                : "Default"}
            </span>
            <ChevronRight size={14} />
          </button>
          {levels && (
            <div
              className="session-effort-menu"
              role="group"
              aria-label="Effort"
            >
              {efforts.map((level) => (
                <button
                  type="button"
                  key={level}
                  disabled={disabled}
                  aria-pressed={level === effort}
                  onClick={() => {
                    if (level !== effort) void choose("effort", level);
                    showLevels(false);
                  }}
                >
                  <span>{effortLabel(level)}</span>
                  {level === effort && <Check size={15} />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </>
  );
}

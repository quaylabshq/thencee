import React, { useId, useMemo } from "react";
import type {
  HandoffSessionSelection,
  ProjectResource as Resource,
  SessionSnapshotSelection,
} from "../../types.js";
import { Button } from "../ui/button.js";
import { Icon } from "../ui/icon.js";
import type { IconGlyph } from "../ui/icons.js";
import type { ItemMenuAction } from "../ui/item-menu.js";
import { ActionPopover } from "../library/resource-actions.js";
import { ResourceItemMenu } from "../library/resource-menu.js";
import { useElementWidth } from "../../hooks/use-element-width.js";
import { ProseContext } from "./markdown-blocks.js";
import { bannerSlotClass } from "../ui/banner-placement.js";

export const COMPACT_WIDTH = 840;

export function useDetailLayout() {
  const [ref, width] = useElementWidth<HTMLElement>();
  return { ref, width, compact: width > 0 && width < COMPACT_WIDTH };
}

export interface DetailFact {
  label: string;
  value: React.ReactNode;
  icon?: IconGlyph;
}

export interface DetailLayoutProps {
  layout: ReturnType<typeof useDetailLayout>;
  label: "Memory" | "Plan" | "Session" | "Skill" | "Review";
  infoLabel?: string;
  className: string;
  resource?: Resource;
  file?: string;
  sessionSelection?: SessionSnapshotSelection | null;
  handoffSelection?: HandoffSessionSelection | null;
  menuActions?: ItemMenuAction[];
  title: string;
  status?: React.ReactNode;
  titleBadge?: React.ReactNode;
  summary?: React.ReactNode;
  meta: React.ReactNode;
  facts: DetailFact[];
  accessRequest?: React.ReactNode;
  note?: React.ReactNode;
  infoActions?: React.ReactNode;
  primaryActions: React.ReactNode;
  context?: React.ReactNode;
  toolbar?: React.ReactNode;
  toolbarForced?: boolean;
  toolbarUnavailable?: boolean;
  files?: { rows: React.ReactNode; count: number };
  readerRef?: React.Ref<HTMLDivElement>;
  bodyClassName?: string;
  children: React.ReactNode;
  overlay?: React.ReactNode;
  /** Lays the detail out with the package page: a toolbar, a reserved banner slot and a reading column. */
  page?: { banner: React.ReactNode };
}

export function DetailLayout({
  layout,
  label,
  infoLabel,
  className,
  resource,
  file,
  sessionSelection,
  handoffSelection,
  menuActions,
  title,
  status,
  titleBadge,
  summary,
  meta,
  facts,
  accessRequest,
  note,
  infoActions,
  primaryActions,
  context,
  toolbar,
  toolbarForced,
  toolbarUnavailable,
  files,
  readerRef,
  bodyClassName = "detail-document",
  children,
  overlay,
  page,
}: DetailLayoutProps) {
  const { compact } = layout;
  const infoHeadingId = useId();
  const prose = useMemo(() => ({ title }), [title]);
  const filesHeadingId = useId();
  const filesPopover = compact && files && (
    <ActionPopover
      label="Files"
      align="end"
      className="detail-files-popover"
      trigger={
        <Button
          size="sm"
          variant="tertiary"
          aria-label={`Files, ${files.count}`}
        >
          Files · {files.count}
        </Button>
      }
    >
      <ul className="detail-file-list">{files.rows}</ul>
    </ActionPopover>
  );
  const reading = page && (
    <article className="th-reading" ref={readerRef}>
      <div className="th-stack th-stack--gap-2">
        <div className="th-page-header">
          <div className="th-page-header__text">
            <h2 className="th-page-header__title" title={title}>
              {title}
            </h2>
            {compact && <p className="th-page-header__meta">{meta}</p>}
          </div>
          {(status || titleBadge) && (
            <div className="th-page-header__actions">
              {status}
              {titleBadge}
            </div>
          )}
        </div>
        {summary}
      </div>
      {compact && note && (
        <div className="th-stack th-stack--gap-2">{note}</div>
      )}
      {compact && (
        <div className="th-row th-row--wrap th-row--between">
          <div className="th-row th-row--wrap">{primaryActions}</div>
          {infoActions}
        </div>
      )}
      {context}
      <ProseContext.Provider value={prose}>
        <div className={bodyClassName}>{children}</div>
      </ProseContext.Provider>
    </article>
  );
  const pageShell = page && (
    <section
      ref={layout.ref}
      className={`th-page ${className}`}
      data-layout={compact ? "compact" : "wide"}
      aria-label={`${label} details`}
    >
      <div className="th-page__header">
        <div
          className="th-toolbar"
          data-forced-markdown={toolbarForced || undefined}
          data-unavailable={toolbarUnavailable || undefined}
        >
          {toolbar}
          <span className="th-toolbar__spacer" />
          {accessRequest}
          {filesPopover}
        </div>
      </div>
      <div className={bannerSlotClass}>{page.banner}</div>
      <div className="th-page__body">
        {compact ? (
          reading
        ) : (
          <div className="th-split th-split--aside">
            <div className="th-split__detail">{reading}</div>
            <aside
              className="th-split__aside"
              aria-label={`${label} information`}
            >
              <section
                className="th-stack th-stack--gap-3 detail-info-panel"
                aria-labelledby={infoHeadingId}
              >
                <div className="th-row th-row--between">
                  <h2 id={infoHeadingId} className="th-page-header__meta">
                    {infoLabel ?? `${label} info`}
                  </h2>
                  {infoActions}
                </div>
                <dl className="th-dl">
                  {facts.map((fact) => (
                    <div key={fact.label}>
                      <dt className="th-dl__term">{fact.label}</dt>
                      <dd className="th-dl__value">{fact.value}</dd>
                    </div>
                  ))}
                </dl>
                {note}
                {primaryActions && (
                  <div className="th-row th-row--wrap">{primaryActions}</div>
                )}
              </section>
              {files && (
                <section
                  className="detail-card detail-files"
                  aria-labelledby={filesHeadingId}
                >
                  <div className="detail-files-heading">
                    <h2 id={filesHeadingId}>Files</h2>
                    <span className="detail-files-count">
                      <span className="sr-only">
                        {files.count} {files.count === 1 ? "file" : "files"}
                      </span>
                      <span aria-hidden="true">{files.count}</span>
                    </span>
                  </div>
                  <ul className="detail-file-list">{files.rows}</ul>
                </section>
              )}
            </aside>
          </div>
        )}
      </div>
      {overlay}
    </section>
  );
  const toolbarEnd = (
    <div className="detail-toolbar-end">
      {accessRequest}
      {filesPopover}
    </div>
  );
  const shell = pageShell || (
    <section
      ref={layout.ref}
      className={`resource-detail ${className} detail-layout`}
      data-layout={compact ? "compact" : "wide"}
      aria-label={`${label} details`}
    >
      <div className="detail-reader" ref={readerRef}>
        <div
          className={`detail-title-card${summary ? "" : " detail-title-card--plain"}`}
        >
          {status}
          <div className="detail-title-row">
            <h2 className="detail-title">{title}</h2>
            {titleBadge}
          </div>
          {summary}
        </div>
        {compact && (
          <>
            <p className="detail-meta">{meta}</p>
            {note && <div className="detail-compact-notes">{note}</div>}
            <div className="detail-compact-actions">
              <div className="detail-actions-inline">{primaryActions}</div>
              {infoActions}
            </div>
          </>
        )}
        {context}
        {toolbar ? (
          <div
            className="detail-toolbar"
            data-forced-markdown={toolbarForced || undefined}
            data-unavailable={toolbarUnavailable || undefined}
          >
            <div className="detail-toolbar-start">{toolbar}</div>
            {toolbarEnd}
          </div>
        ) : (
          toolbarEnd
        )}
        <div className={bodyClassName}>{children}</div>
      </div>
      {!compact && (
        <aside className="detail-rail" aria-label={`${label} information`}>
          <section
            className="detail-card detail-info"
            aria-labelledby={infoHeadingId}
          >
            <div className="detail-info-body">
              <div className="detail-info-heading">
                <h2 id={infoHeadingId} className="detail-card-label">
                  {infoLabel ?? `${label} info`}
                </h2>
                {infoActions}
              </div>
              <dl className="detail-facts">
                {facts.map((fact) => (
                  <div className="detail-fact" key={fact.label}>
                    <dt>
                      {fact.icon && (
                        <Icon icon={fact.icon} size="sm" variant="tertiary" />
                      )}
                      {fact.label}
                    </dt>
                    <dd>{fact.value}</dd>
                  </div>
                ))}
              </dl>
              {note}
            </div>
            {primaryActions && (
              <div className="detail-actions">{primaryActions}</div>
            )}
          </section>
          {files && (
            <section
              className="detail-card detail-files"
              aria-labelledby={filesHeadingId}
            >
              <div className="detail-files-heading">
                <h2 id={filesHeadingId}>Files</h2>
                <span className="detail-files-count">
                  <span className="sr-only">
                    {files.count} {files.count === 1 ? "file" : "files"}
                  </span>
                  <span aria-hidden="true">{files.count}</span>
                </span>
              </div>
              <ul className="detail-file-list">{files.rows}</ul>
            </section>
          )}
        </aside>
      )}
      {overlay}
    </section>
  );
  return resource ? (
    <ResourceItemMenu
      resource={resource}
      file={file}
      sessionSelection={sessionSelection}
      handoffSelection={handoffSelection}
      extraActions={menuActions ?? []}
    >
      {() => shell}
    </ResourceItemMenu>
  ) : (
    shell
  );
}

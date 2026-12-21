import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "../platform/product-command.js";
import { defaultProjectRules, policyClassSchema } from "@portable/protocol";
import type { KnowledgeRole, Project, Snapshot } from "../../types.js";
import {
  governanceCall,
  memberLabel,
  type GovernanceCatalog,
} from "../access/project-permissions.js";
import { Button } from "../ui/button.js";
import { PermissionSetup } from "../projects/permission-setup.js";
import { resourceDisplayTitle } from "../library/resource-presentation.js";
import { ActivityIndicator } from "../ui/activity-indicator.js";
import { LoadingRegion } from "../ui/loading-region.js";
import { KnowledgeRoleSeats, ReviewRoles } from "./settings-knowledge-roles.js";
import type {
  KnowledgeRoleChange,
  KnowledgeRolesConversion,
  KnowledgeRolesPreview,
} from "./knowledge-roles-model.js";
import { sampleMembers } from "./settings-members.js";
import { serviceMessage, serviceStatus } from "../sync/sync-issues.js";
import { SettingsHeading, settingsScope } from "./settings-shared.js";
import { useWorkspaceQuery } from "../platform/use-workspace-query.js";
import { SettingsPrivateSaving } from "./settings-private-saving.js";
import {
  existingAccessNames,
  readOnlyNotice,
} from "./settings-permission-model.js";

export function SettingsPermissions({
  state,
  project,
}: {
  state: Snapshot;
  project: Project;
}) {
  const scope = settingsScope(state, project.id),
    user = state.user,
    service = state.config?.apiUrl,
    projectId = project.id;
  const call = useCallback(
    <T,>(action: string, input: Record<string, unknown> = {}) =>
      governanceCall<T>(action, { projectId, ...input }),
    [projectId],
  );
  const load = async () => {
    const [catalog, capabilities] = await Promise.all([
      call<GovernanceCatalog>("catalog"),
      invoke<{
        oneSpace?: number;
        knowledgeRoles?: number;
      }>("settings_command", {
        action: "capabilities",
        context: { user, service },
      }),
    ]);
    return {
      catalog,
      oneSpace: capabilities.oneSpace === 1,
      knowledgeRoles: capabilities.knowledgeRoles === 1,
    };
  };
  const query = useWorkspaceQuery(
    ["permissions", projectId],
    load,
    null,
    project.policyRevision,
  );
  const [error, setError] = useState("");
  const [lost, setLost] = useState(false);
  const [enabling, setEnabling] = useState(false);
  const [roleReview, setRoleReview] = useState<KnowledgeRolesPreview | null>(
      null,
    ),
    [loadingReview, setLoadingReview] = useState(false),
    [roleBusy, setRoleBusy] = useState(""),
    [notice, setNotice] = useState("");
  const active = useRef(true),
    locked = useRef(false),
    heading = useRef<HTMLHeadingElement>(null),
    focusHeading = useRef(false),
    outcomeOnceReviewCloses = useRef<
      { notice: string } | { lost: true } | null
    >(null),
    wasOwner = useRef(false);
  if (project.role === "owner") wasOwner.current = true;
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, [scope]);
  const catalog = query.data?.catalog;
  useEffect(() => {
    if (wasOwner.current && catalog && !catalog.owner) setLost(true);
  }, [catalog]);
  useEffect(() => {
    if (wasOwner.current && query.error.includes("403:")) setLost(true);
  }, [query.error]);
  const converted = Boolean(
    catalog ? catalog.knowledgeRoles : project.knowledgeRoles,
  );
  const rolesOffered =
    Boolean(query.data?.knowledgeRoles) && !converted && !notice;
  const convertedButRolesUnloaded =
    Boolean(notice) && !converted && Boolean(query.error);
  const pageNotice = convertedButRolesUnloaded
    ? "This project now uses knowledge roles, but Thencee couldn’t load the roles. Retry, then check each person’s role."
    : notice;
  const owner =
    project.role === "owner" && Boolean(query.data?.catalog.owner) && !lost;
  const rolesOwner = project.role === "owner" && Boolean(catalog?.owner);
  const rolesAdmin = project.role === "admin" && catalog?.role === "admin";
  const online = state.sync?.online !== false;

  async function enablePermissions(policyRevision: number) {
    setEnabling(true);
    setError("");
    try {
      await call("activate", {
        expectedPolicyRevision: policyRevision,
        rules: defaultProjectRules,
      });
      await query.refresh();
    } catch (cause) {
      if (active.current) setError(String(cause));
    } finally {
      if (active.current) setEnabling(false);
    }
  }

  async function reviewRoles() {
    if (locked.current) return;
    locked.current = true;
    setLoadingReview(true);
    setError("");
    setNotice("");
    try {
      const preview = await call<KnowledgeRolesPreview>(
        "knowledge-roles-preview",
      );
      if (active.current) setRoleReview(preview);
    } catch (cause) {
      if (!active.current) return;
      const status = serviceStatus(cause);
      if (status === 403 || status === 409) heading.current?.focus();
      if (status === 403) setLost(true);
      else if (status === 409) {
        setNotice("This project now uses knowledge roles.");
        void query.refresh();
      } else setError(`Couldn’t load the roles to review. ${String(cause)}`);
    } finally {
      locked.current = false;
      if (active.current) setLoadingReview(false);
    }
  }
  async function changeRole(userId: string, knowledgeRole: KnowledgeRole) {
    const data = query.data;
    if (locked.current || !data) return;
    locked.current = true;
    setRoleBusy(userId);
    setError("");
    setNotice("");
    try {
      const result = await call<KnowledgeRoleChange>("knowledge-role", {
        userId,
        knowledgeRole,
        expectedPolicyRevision: data.catalog.policyRevision,
      });
      if (!active.current) return;
      query.confirm({
        ...data,
        catalog: {
          ...data.catalog,
          policyRevision: result.policyRevision,
          members: data.catalog.members.map((member) =>
            member.id === result.userId
              ? { ...member, knowledgeRole: result.knowledgeRole }
              : member,
          ),
        },
      });
      setNotice(
        `${memberLabel(userId, null, data.catalog.members)} is now a ${result.knowledgeRole}.`,
      );
    } catch (cause) {
      if (!active.current) return;
      const status = serviceStatus(cause);
      if (status === 409) {
        const latest = await query.refresh();
        if (active.current)
          setError(
            latest
              ? "Members or permissions changed. The latest roles are shown."
              : "Members or permissions changed.",
          );
        return;
      }
      setError(
        status === 400 || status === 403 || status === 422
          ? serviceMessage(cause)
          : `Couldn’t change the role. ${String(cause)}`,
      );
      if (status === 403) await query.refresh();
    } finally {
      locked.current = false;
      if (active.current) setRoleBusy("");
    }
  }
  function showConversion({ roles, policyRevision }: KnowledgeRolesConversion) {
    const data = query.data;
    if (!data) return;
    const chosen = new Map(
      roles.map((seat) => [seat.userId, seat.knowledgeRole]),
    );
    query.confirm({
      ...data,
      catalog: {
        ...data.catalog,
        knowledgeRoles: true,
        knowledgeRole: "contributor",
        policyRevision,
        members: data.catalog.members.map((member) => ({
          ...member,
          knowledgeRole:
            member.role === "owner"
              ? "contributor"
              : (chosen.get(member.id) ?? "consumer"),
        })),
      },
    });
  }
  const unknownAccessCategory = Object.keys(catalog?.access ?? {}).some(
    (category) => !policyClassSchema.safeParse(category).success,
  );
  function restrictedItem(resourceId: string) {
    const resource = state.resources.find(
      (item) => item.projectId === projectId && item.resourceId === resourceId,
    );
    const source = project.sources?.find(
      (item) => item.id === (resource?.sourceId ?? resourceId),
    );
    return {
      resource,
      source,
      title: resource
        ? resourceDisplayTitle(
            resource.title || resource.logicalPath || "Untitled content",
            source?.path ?? project.path,
          )
        : source?.name || "Content unavailable",
    };
  }
  const restrictedRules = (catalog?.resourceRules ?? []).filter((rule) => {
    if (!unknownAccessCategory) return true;
    const { resource, source } = restrictedItem(rule.resourceId);
    return Boolean(resource || source);
  });
  return (
    <>
      <SettingsHeading
        headingRef={heading}
        title="Permissions"
        description={
          converted
            ? "Contributors can publish to the team. Consumers read, and post in the Inbox."
            : undefined
        }
      />
      <div className="settings-page-status" role="status">
        {lost && !converted && <p>{readOnlyNotice}</p>}
        {pageNotice && <p>{pageNotice}</p>}
        {!converted && !query.data && query.loading && (
          <p>Loading permissions…</p>
        )}
      </div>
      {catalog && !catalog.governed && (
        <PermissionSetup
          catalog={catalog}
          queuedChanges={
            state.outbox.filter((item) => item.project === projectId).length
          }
          busy={enabling || !online}
          onEnable={() => void enablePermissions(catalog.policyRevision)}
        />
      )}
      {rolesOffered && (
        <div className="settings-notice">
          <p>
            {owner
              ? "Current permissions still apply. Review roles to choose who can publish to the team."
              : "Current permissions still apply until the Owner reviews roles."}
          </p>
          {owner && !online && (
            <p>You’re offline. Reconnect to review roles.</p>
          )}
          {owner && (
            <Button
              variant="primary"
              disabled={!online}
              aria-disabled={loadingReview || undefined}
              onClick={() => void reviewRoles()}
            >
              {loadingReview && <ActivityIndicator />}
              Review roles
            </Button>
          )}
        </div>
      )}
      {query.data && !query.data.knowledgeRoles && !converted && (
        <p role="status">
          Current permissions still apply. Update the Thencee service to manage
          Contributor and Consumer roles.
        </p>
      )}
      {converted && !(query.error && !query.data) && (
        <LoadingRegion
          id={`settings-knowledge-roles:${projectId}`}
          label="Loading roles…"
          data={catalog?.members ?? null}
          sample={sampleMembers}
          loading={!catalog && query.loading}
        >
          {(members) => (
            <KnowledgeRoleSeats
              members={members}
              user={user}
              userEmail={state.accountProfile?.email}
              owner={rolesOwner}
              admin={rolesAdmin}
              disabled={!catalog || !online}
              busy={roleBusy}
              onChange={(userId, role) => void changeRole(userId, role)}
            />
          )}
        </LoadingRegion>
      )}
      {converted && !online && (rolesOwner || rolesAdmin) && (
        <p role="status">You’re offline. Reconnect to change roles.</p>
      )}
      {!query.data && query.error && (
        <p role="alert">
          {query.error}{" "}
          <Button onClick={() => void query.refresh()}>Retry</Button>
        </p>
      )}
      {query.extended && (
        <p>Still loading permissions. You can use the other settings.</p>
      )}
      {query.error && query.data && (
        <p role="alert">
          Couldn’t refresh permissions.{" "}
          <Button onClick={() => void query.refresh()}>Retry</Button>
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {query.data?.oneSpace && (
        <SettingsPrivateSaving
          project={project}
          owner={owner}
          online={online}
        />
      )}
      {restrictedRules.length > 0 && (
        <details className="settings-restrictions">
          <summary>
            Retained file and source restrictions ({restrictedRules.length})
          </summary>
          <p>These restrictions still apply to the people listed.</p>
          <ul>
            {restrictedRules.map((rule) => {
              const { resource, source, title } = restrictedItem(
                rule.resourceId,
              );
              return (
                <li key={`${rule.resourceId}:${rule.userId}`}>
                  <div className="settings-restriction-content">
                    <strong>{title}</strong>
                    <span>
                      {resource
                        ? [source?.name, resource.logicalPath]
                            .filter(Boolean)
                            .join(" · ")
                        : source
                          ? "Source folder"
                          : "Name unavailable on this Mac"}
                    </span>
                    <span className="settings-restriction-id">
                      ID: {rule.resourceId}
                    </span>
                  </div>
                  <div className="settings-restriction-person">
                    <span>
                      {memberLabel(
                        rule.userId,
                        user,
                        query.data?.catalog.members,
                      )}
                    </span>
                    <span>{existingAccessNames[rule.rule.mode]}</span>
                  </div>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      {roleReview && (
        <ReviewRoles
          preview={roleReview}
          call={call}
          user={user}
          members={catalog?.members}
          itemName={(resourceId) => {
            const { resource, source, title } = restrictedItem(resourceId);
            return !unknownAccessCategory || resource || source
              ? title
              : undefined;
          }}
          online={online}
          onClose={() => setRoleReview(null)}
          onCloseAutoFocus={(event) => {
            const outcome = outcomeOnceReviewCloses.current;
            outcomeOnceReviewCloses.current = null;
            if (outcome && "lost" in outcome) setLost(true);
            else if (outcome) setNotice(outcome.notice);
            if (!focusHeading.current && online) return;
            focusHeading.current = false;
            event.preventDefault();
            heading.current?.focus();
          }}
          onChanged={() => void query.refresh()}
          onConverted={(conversion, conversionNotice) => {
            focusHeading.current = true;
            setRoleReview(null);
            if (conversion) showConversion(conversion);
            outcomeOnceReviewCloses.current = {
              notice:
                conversionNotice ?? "This project now uses knowledge roles.",
            };
            void query.refresh();
          }}
          onLost={() => {
            focusHeading.current = true;
            setRoleReview(null);
            outcomeOnceReviewCloses.current = { lost: true };
          }}
        />
      )}
    </>
  );
}

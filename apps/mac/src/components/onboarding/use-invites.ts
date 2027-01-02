import { useCallback, useEffect, useRef, useState } from "react";
import type { InviteProject, InviteResult, Invited } from "./invite-step.js";
import { onboardingCommand } from "./use-onboarding.js";

type Scope = { user: string | null; service?: string };
interface InviteStatus {
  email: boolean;
  batch?: boolean;
  invited: Invited[];
}

export function useInvites(scope: Scope, projects: InviteProject[]) {
  const { user, service } = scope;
  const ids = projects.map(({ id }) => id).join("\n");
  const singleProject = projects.length === 1;
  const active = useRef(true);
  const [chosen, setChosen] = useState<string | null>(null);
  const [all, setAll] = useState(true);
  const fallback = all || projects.length < 2 ? null : projects[0].id;
  const choice = projects.some(({ id }) => id === chosen) ? chosen : fallback;
  if (projects.length > 0 && choice !== chosen) setChosen(choice);
  const [emailAvailable, setEmailAvailable] = useState(true);
  const [invited, setInvited] = useState<Invited[]>([]);
  const [link, setLink] = useState<{ url: string; target: string } | null>(
    null,
  );
  const linkRequest = useRef(0);
  const targets = useCallback(
    (projectId: string | null) =>
      projectId && !singleProject ? [projectId] : ids ? ids.split("\n") : [],
    [ids, singleProject],
  );
  const targetKey = useCallback(
    (projectId: string | null) =>
      JSON.stringify([user, service, targets(projectId)]),
    [service, targets, user],
  );
  const makeLink = useCallback(
    async (projectId: string | null) => {
      const request = ++linkRequest.current;
      const made = await onboardingCommand<{ url: string }>(
        "invite-link",
        { projectIds: targets(projectId) },
        { user, service },
      );
      if (active.current && linkRequest.current === request)
        setLink({ url: made.url, target: targetKey(projectId) });
      return made.url;
    },
    [targetKey, targets, user, service],
  );
  useEffect(() => {
    let live = true;
    active.current = true;
    void onboardingCommand<InviteStatus>(
      "invites",
      { projectIds: targets(null) },
      { user, service },
    ).then(
      (status) => {
        if (!live || !Array.isArray(status?.invited)) return;
        setAll(status.batch !== false);
        setEmailAvailable(status.email);
        setInvited(status.invited);
      },
      () => {},
    );
    return () => {
      live = false;
      active.current = false;
    };
  }, [targets, user, service]);
  useEffect(() => {
    if (!emailAvailable && ids) void makeLink(choice).catch(() => {});
  }, [choice, emailAvailable, ids, makeLink]);
  const destination = targetKey(choice);
  return {
    choice: singleProject ? null : choice,
    destination,
    all,
    emailAvailable,
    invited,
    link: link?.target === destination ? link.url : null,
    choose: (projectId: string | null) => {
      if (projectId === choice) return;
      linkRequest.current++;
      setChosen(projectId);
      setLink(null);
    },
    send: async (
      emails: string[],
      projectId: string | null,
    ): Promise<InviteResult> => {
      const result = await onboardingCommand<InviteResult>(
        "invite-send",
        { emails, projectIds: targets(projectId) },
        { user, service },
      );
      const projectIds = targets(projectId);
      if (active.current && result.sent.length)
        setInvited((before) => {
          const known = (email: string) =>
            before.find(
              (other) => other.email.toLowerCase() === email.toLowerCase(),
            );
          return [
            ...result.sent.map((email) => ({
              email,
              projectIds: [
                ...new Set([
                  ...(known(email)?.projectIds ?? []),
                  ...projectIds,
                ]),
              ],
            })),
            ...before.filter(
              (other) => !result.sent.some((email) => known(email) === other),
            ),
          ];
        });
      return result;
    },
    makeLink,
  };
}

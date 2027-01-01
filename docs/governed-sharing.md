# Resource permissions and private memory

This desktop candidate uses canonical backend/protocol 0.4.1. Deploy the matching
backend before using governed projects. OSS and managed deployments share the
same policy evaluation, migrations and request implementation.

## Enable and configure

New projects on a supported service use resource permissions. Existing projects
retain their previous behavior until an owner opens **Reviews** in the sidebar, reviews published resources and queued changes, and enables the model.
Activation preserves previously published memory as shared knowledge. Unsupported
clients must upgrade before accessing a governed project.

In Settings, **Members** lists each person and their project role. The Owner
makes a person an Admin or a Member, transfers ownership, or removes them.
Admins can remove Members.

**Permissions** assigns a single knowledge role for shared Memories, Skills,
Plans, and Sessions. Contributors can publish to the team. Consumers can read
shared content and use the Inbox. The Owner is always a Contributor. The Owner
and Admins can change a Member’s knowledge role, and only the Owner can change
an Admin’s knowledge role.

Existing project permissions still apply until the Owner confirms **Review
roles**. The review shows how each person's access would change, and existing
file and source restrictions still apply. On services that do not support
knowledge roles, update the service to manage them in Settings.

Session originals retain their author's protection; teammates continue through copies.
Known Orka source context constrains copies and derived plans.
Governed ZIP imports remain private until submitted. A governed bundle retains
its source project and audience; automatic import into a different project is
blocked in this release. Cross-tool handoffs retain their source lineage, including
the interval before the receiving transcript is indexed.

## Personal learning and promotion

Enabling automatic Memories or Skills sharing discovers and queues local changes.
Owners and members with publishing permission publish directly. Members with
suggestion permission send changes for publisher approval automatically; read-only
or hidden resources remain local. Disabling automatic sharing keeps local content
private until explicitly shared. Codex and Claude keep updating their own stores.
Incoming knowledge lives at
`<project>/.orka/memory/resources/<resourceId>/content.md`, outside native memory.
Legacy Orka cache copies are detached, retaining edits as private drafts.

Review remaining private candidates under **Reviews → On this Mac**.
Opening one shows **Review changes**, a modal comparing the shared version with this Mac's
changes, using per-file additions, deletions, and permission changes. Closing the
modal keeps the private changes. A readable text diff remains available on older
supported versions of macOS.
If its source folder is removed, the saved preview stays readable on this Mac;
automatic publication and approval stop, and the removed snapshot cannot be sent
again from the review modal.
Publishing permission offers **Publish update** without a second approval step.
Own pending memory and skill requests from older clients finish automatically
while their category's automatic sharing is enabled and the server permits review.
Other members' suggestions still require a publisher's decision.
There is no manual memory-topic form or separate Drafts view. Native agents can
still save scoped Markdown candidates and identify a same-scope accepted entry to
supersede through the existing JSON bridge. Related entries and exact duplicates use bounded
deterministic matching. Distinct scopes coexist; superseded facts leave active
context and remain in history.

Submit only selected content. Publishers inspect the exact prepared diff, scope,
provenance, supersession and prospective audience. Instructions bypass inference.
Knowledge uses existing JEV consolidation against its target revision. Missing
credentials or uncertainty preserve the private candidate. Approval binds the
preview hash, target revision and permission revision. Stale/rejected drafts can
be refreshed and explicitly resubmitted as a new request.

Request access from Memories, Skills, Plans, or Sessions. Collection requests
work even with no visible items and are reviewed by project owners. Item views use the same
category request; they do not expose individual file permission controls. Existing individual file
restrictions and creation rights remain enforced. Only owners manage sharing. Requests
are reviewed in the Reviews tab. Member names come from account metadata, with
email as a fallback.

Notifications open **Reviews**; read state persists across devices. Attachments
are restricted to their author and current reviewers until acceptance. Target,
proposer or policy changes can make requests stale.

## Local installation and revocation

Authorized shared skills install globally under either sharing choice. A single
package is available from every folder. The connected repository still determines
who can publish edits. Adding a global skill selects its original directory.
Other installations normally use `~/.agents/skills/<name>`, with links for
readers that need a separate path. Sync migrates clean managed project copies
and keeps script approvals in force. Removing a share preserves personal
originals and installations another project uses.

For owners and publishers, each sync checks for tracked copies that Git
restored during a branch switch, pull or restore. Sync removes a clean
project copy only after verifying current publishing access and an exact
match with both the global installation and the published revision.
Edit the global folder to update the shared skill. A different branch
version, pending edits, extra files, conflicting skills or a nested
repository prevent cleanup. Resolve any differences before syncing again.

Automatic cleanup leaves the removals unstaged and preserves your staged
changes. Review and commit the removals to stop Git restoring those copies
on branches that include the commit. To review and stage the matching
removals yourself before sync, choose **Move to global**.

Clean updates and shared removals apply during sync. Local edits, conflicting copies, unsafe
destinations, and interrupted installations stay protected and appear as sync
issues for resolution.
Sync installs a newly shared `AGENTS.md`, `AGENTS.override.md` or `CLAUDE.md`
at its safe project path. It adopts a matching file without rewriting it and
applies subsequent revisions while the file still matches its accepted base.
It preserves local edits and deletions. A script notice for an installed
skill clears when its previously reviewed revision and all local copies match.
This grants no new script approval.
**Requests → Updates on this Mac** and file-specific reviews show Current,
Update available, Locally modified or Review pending. Conflict and instruction
reviews bind the live diff to the exact shared version and local hashes. Skill comparisons
cover package files, assets and executable flags. Changed local hashes
invalidate the preview. Edits are preserved as private drafts. Removing a
local installation does not delete the shared skill.

Revocation removes Orka-managed context after reconnect and retains dirty work
privately. It cannot erase previously downloaded files or existing conversations.
A revoked resource is not represented as a project-wide deletion.

You can share a fork while its original session is still on your Mac or waiting
for its first upload. The fork keeps the access requirements of the shared
items it inherited. If the original was already shared, those who open the fork
also need access to the original.

Sessions, skills and memories can still be shared after a skill they used
is deleted. The service keeps the reference and checks the skill’s permissions
and its sources for each participant, including during Live updates. The
deleted skill and its files stay unavailable.

When the service advertises `historicalSkillContext: 1`, sync retries a
previously refused skill or memory upload once if its saved context includes
a removed skill from that project. The original files, request ID and review
route stay intact. If a reference is missing or your access was revoked,
check project permissions before trying again.

After a successful pull, sync also checks older stalled uploads. If every
installed copy of a skill matches the accepted version, sync keeps a private
copy of a superseded automatic upload that failed a context cycle check and
clears its review. If a memory upload lost its response, sync checks the
shared revision and outstanding requests before queuing a replacement.
Earlier suggestions keep their approval route. A pending decision or a
competing edit holds only the affected item.

When the service advertises `historicalMemoryContext: 1`, sync gives an
automatic memory edit refused for a context cycle one more attempt if the
accepted revision still matches its original base. It sends the same request
ID, contents and context references. A second refusal stays visible.

## Native agent bridge

Trusted native hooks inject bounded authorized, accepted knowledge with paths,
provenance, the executable path, project ID and valid JSON examples. Native hooks
include provider/session IDs; known session sources survive session end. Existing
hook configuration and native trust controls remain in effect.

Use the executable and arguments supplied by the installed hook, including its
`--profile` selector, followed by `--orka-context`. This keeps agent commands bound
to the same local account as the hook. Pass JSON on stdin:

```json
{
  "action": "context",
  "input": { "projectId": "<project UUID>", "cwd": "<project folder>" }
}
```

Operations: `catalog`, `resource` (effective access), `context`, `drafts`, `draft`, `save-candidate`, `submit-draft`,
`refresh-draft`, `request-access`, `requests`, `request`. Candidates accept `topic`,
`scope`, `content`, `provider`, optional `supersedes`, `contextToken` and `sessionId`.
Saving returns a private ID; submission queues publication for publishers or
sends that ID for review for suggesters. Authentication
stays in Orka. Agent operations provide no administration or installation authority.

## Rollout

The additive migration requires a coordinated database/blob backup. Do not roll
back to a server without enforcement while governed projects exist. Packages are
locally pinned by backend source commit and integrity; this is not a deployment.
Physical two-Mac, signed-app trust and desktop sidebar acceptance remain release
checks in the [release checklist](release-checklist.md).

Regression tests cover HTTP/blob permissions, exact approvals, native learning,
revocation, installation/removal, durable session provenance and independent native
clients. Tests use synthetic memory and disposable credentials.

V1 adds no custom roles, groups, policy language, private memory sync, vector store,
background extraction service or encryption format.

## Management iteration (0.4.2)

Manage keeps Members and Requests, with four compact access cards. Can suggest
new items requires approval; Can add new items publishes directly. Choose one
or neither independently of editing access. Only owners change permissions or remove members; the
creator cannot be removed. Sharing delegation and individual file ACL editors are
removed from the product UI. Migration 005 clears historical sharing delegation
without changing file access modes, and advances affected policy revisions.

The service keeps a cloud activity log; the desktop app no longer shows it. Records include
requests, decisions, membership and permission changes, with actor names captured
at the time. Owners see the project history; other members see project-wide events
and events involving themselves. Logs contain no file content or invite tokens. Database triggers reject row edits and deletion; deleting the whole
project retains normal cascade behavior. Existing request outcomes import once,
labeled historical records at migration time.

Read-only native management operations no longer take the workspace file lock or
schedule background sync. Local file operations retain the lock and server
mutations retain project transaction authorization. Request lists start at five
entries and expand in groups of five. Skills and instruction update reviews retain
the exact-version and local-edit preservation checks.

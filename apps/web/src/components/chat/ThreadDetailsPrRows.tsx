import { threadIssueKeyOf, type ThreadIssueLink } from "@t3tools/contracts/issue";
import { LinkedIssueRow } from "./ThreadDetailsIssueRows";
import type { ReactNode } from "react";
import { ThreadDetailsMoreButton } from "./ThreadDetailsControl";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { VcsStatusResult } from "@t3tools/contracts/git";
import type { ThreadPullRequestLink } from "@t3tools/contracts/threadPullRequest";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  pullRequestListLines,
  resolveThreadPullRequestChains,
  threadPullRequestKeyOf,
} from "@t3tools/client-runtime/thread-pull-requests";
import { useGT, useMessages } from "gt-react";
import type { ComponentProps, MouseEvent as ReactMouseEvent } from "react";

import { sourceControlClients } from "@t3tools/client-runtime/source-control-clients";
import {
  findProjectForChangeRequest,
  findProjectOnChangeRequestHost,
} from "@t3tools/client-runtime/change-request-links";

import type { ComposerThreadTarget } from "~/composerDraftStore";
import { useProjects, useQuietThreadShell } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { setThreadDetailsExpanded, useThreadDetailsExpanded } from "~/threadDetailsExpandedStore";

import { useOpenPrLink } from "../../lib/openPullRequestLink";
import {
  useLinkedPullRequestStatus,
  prStatusIndicator,
  useThreadDisplayedPullRequest,
} from "../ThreadStatusIndicators";

import { ThreadDetailsPrRow } from "./ThreadDetailsPrRow";

function ThreadDetailsPrLinkRow({
  environmentId,
  projectId,
  link,
  onOpen,
  onActed,
  onStopWatching,
  composerTarget,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId | null;
  link: ThreadPullRequestLink;
  onOpen: (event: ReactMouseEvent<HTMLElement>) => void;
  onActed?: (() => void) | undefined;
  onStopWatching?: (() => void) | undefined;
  composerTarget?: ComposerThreadTarget | undefined;
}) {
  const m = useMessages();
  const projects = useProjects();
  const parsed = sourceControlClients.parseChangeRequestUrl(link.url)?.link;
  const project =
    parsed === undefined
      ? null
      : (findProjectOnChangeRequestHost(
          projects.filter((candidate) => candidate.environmentId === environmentId),
          parsed,
        ) ?? null);
  const linked = useLinkedPullRequestStatus(environmentId, projectId, link);
  const pr = linked?.pr ?? null;
  return (
    <ThreadDetailsPrRow
      linkedState={link}
      environmentId={environmentId}
      pr={pr}
      number={link.number}
      reference={link}
      status={prStatusIndicator(pr, linked?.sourceControlProvider, m)}
      project={project}
      label={`#${link.number}${pr?.title ? `: ${pr.title}` : ""}`}
      onOpen={onOpen}
      onStopWatching={onStopWatching}
      composerTarget={composerTarget}
      {...(onActed ? { onActed } : {})}
    />
  );
}

function needsAttention(link: ThreadPullRequestLink) {
  const snapshot = link.snapshot;
  if (snapshot && snapshot.state !== "open") return false;
  return (
    snapshot?.checksState === "failing" ||
    snapshot?.mergeability === "conflicting" ||
    Boolean(link.watch?.conflicting || link.watch?.failedChecks.length)
  );
}

function LinkedWork({
  threadRef,
  issues,
  requests = [],
}: {
  threadRef: ScopedThreadRef;
  issues: ReadonlyArray<ThreadIssueLink>;
  requests?: { key: string; urgent: boolean; node: ReactNode }[];
}) {
  const gt = useGT();
  const morePr = useThreadDetailsExpanded(threadRef, "pullRequests");
  const moreIssues = useThreadDetailsExpanded(threadRef, "issues");
  const expanded = morePr || moreIssues;
  const urgent = requests.filter((r) => r.urgent);
  const normal = requests.filter((r) => !r.urgent);
  const tickets = issues.map((link) => ({
    key: threadIssueKeyOf(link) + link.key,
    node: (
      <LinkedIssueRow
        threadRef={threadRef}
        link={link}
        compact
        mountScope="thread-details"
        onOpen={undefined}
      />
    ),
  }));
  const rows = [
    ...urgent,
    ...tickets.slice(0, normal.length ? 2 : 3),
    ...normal,
    ...tickets.slice(normal.length ? 2 : 3),
  ];
  if (!rows.length) return null;
  const limit = Math.max(3, urgent.length);
  return (
    <section
      aria-label={gt`Linked work`}
      className="border-b border-border/65 px-1.5 py-2"
      data-thread-details-pr-list=""
    >
      <div className="flex items-center justify-between px-2.5 py-1.5 text-sm font-medium">
        {gt`Linked work`}
        <span className="text-xs text-muted-foreground tabular-nums">{rows.length}</span>
      </div>
      {(expanded ? rows : rows.slice(0, limit)).map((row) => (
        <div key={row.key}>{row.node}</div>
      ))}
      {rows.length > limit && (
        <ThreadDetailsMoreButton
          expanded={expanded}
          remaining={rows.length - limit}
          onToggle={() => {
            setThreadDetailsExpanded(threadRef, "pullRequests", !expanded);
            setThreadDetailsExpanded(threadRef, "issues", !expanded);
          }}
        />
      )}
    </section>
  );
}

function ThreadDetailsPrRows({
  threadRef,
  projectId,
  links,
  currentLink,
  onOpenLink,
  issues,
  ...row
}: ComponentProps<typeof ThreadDetailsPrRow> & {
  threadRef: ScopedThreadRef;
  projectId: ProjectId | null;
  issues: ReadonlyArray<ThreadIssueLink> | undefined;
  links: ReadonlyArray<ThreadPullRequestLink>;
  currentLink: ThreadPullRequestLink | null;
  onOpenLink: (event: ReactMouseEvent<HTMLElement>, url: string) => void;
}) {
  const watch = useAtomCommand(threadEnvironment.watchPullRequest, { reportFailure: true });
  const stopWatching = (link: ThreadPullRequestLink | null) =>
    link?.watch === undefined
      ? undefined
      : () =>
          void watch({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              host: link.host,
              repository: link.repository,
              number: link.number,
              watching: false,
            },
          });
  const currentRow = (
    <ThreadDetailsPrRow
      linkedState={currentLink}
      {...row}
      onStopWatching={stopWatching(currentLink)}
    />
  );
  const rest =
    currentLink === null
      ? []
      : pullRequestListLines(resolveThreadPullRequestChains(links))
          .map((line) => line.link)
          .filter((link) => threadPullRequestKeyOf(link) !== threadPullRequestKeyOf(currentLink));
  const renderLink = (link: ThreadPullRequestLink) => (
    <ThreadDetailsPrLinkRow
      key={threadPullRequestKeyOf(link)}
      environmentId={row.environmentId}
      projectId={projectId}
      link={link}
      onOpen={(event) => onOpenLink(event, link.url)}
      onActed={row.onActed}
      onStopWatching={stopWatching(link)}
      composerTarget={row.composerTarget}
    />
  );
  if (issues)
    return (
      <LinkedWork
        threadRef={threadRef}
        issues={issues}
        requests={[
          {
            key: currentLink ? threadPullRequestKeyOf(currentLink) : String(row.number),
            urgent: currentLink !== null && needsAttention(currentLink),
            node: currentRow,
          },
          ...rest.map((link) => ({
            key: threadPullRequestKeyOf(link),
            urgent: needsAttention(link),
            node: renderLink(link),
          })),
        ]}
      />
    );
  return currentRow;
}

/** Linked pull requests need no repository; only the branch's own pull request comes from git. */
export function ThreadDetailsThreadPrRows({
  threadRef,
  project,
  issues,
  branchPr = null,
  branchSourceControlProvider,
  onActed,
  composerTarget,
}: {
  threadRef: ScopedThreadRef;
  project: EnvironmentProject | null;
  issues?: ReadonlyArray<ThreadIssueLink>;
  branchPr?: VcsStatusResult["pr"];
  branchSourceControlProvider?: VcsStatusResult["sourceControlProvider"];
  onActed?: () => void;
  composerTarget?: ComposerThreadTarget | undefined;
}) {
  const thread = useQuietThreadShell(threadRef);
  const displayed = useThreadDisplayedPullRequest(
    threadRef.environmentId,
    thread,
    branchPr,
    branchSourceControlProvider,
  );
  const openPrLink = useOpenPrLink(threadRef);
  const { currentLink, pr, number, url } = displayed;
  const projects = useProjects();
  const parsed =
    currentLink === null
      ? undefined
      : sourceControlClients.parseChangeRequestUrl(currentLink.url)?.link;
  // Merge settings belong to the project holding the linked repository, the thread's own first.
  const rowProject =
    parsed === undefined || (project !== null && findProjectForChangeRequest([project], parsed))
      ? project
      : (findProjectForChangeRequest(
          projects.filter((candidate) => candidate.environmentId === threadRef.environmentId),
          parsed,
        ) ?? project);
  if (number === undefined || url === undefined)
    return issues ? <LinkedWork threadRef={threadRef} issues={issues} /> : null;
  return (
    <ThreadDetailsPrRows
      threadRef={threadRef}
      projectId={thread?.projectId ?? null}
      issues={issues}
      links={thread?.pullRequests ?? []}
      currentLink={currentLink}
      onOpenLink={openPrLink}
      environmentId={threadRef.environmentId}
      pr={pr}
      number={number}
      reference={currentLink}
      status={displayed.status}
      project={rowProject}
      label={`#${number}${pr?.title.trim() ? `: ${pr.title}` : ""}`}
      onOpen={(event) => openPrLink(event, url)}
      composerTarget={composerTarget}
      {...(onActed ? { onActed } : {})}
    />
  );
}

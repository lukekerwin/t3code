import {
  parseScopedThreadKey,
  scopedThreadKey,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { useGT } from "gt-react";
import { useEffect } from "react";
import { useComposerDraftStore, type DraftId } from "../../composerDraftStore";
import { useClientSettings } from "../../hooks/useSettings";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  ACTIVE_SIDEBAR_TAB_KEY,
  ActiveSidebarTabSchema,
  resolveProjectTabs,
  resolveThreadTabId,
} from "../../sidebarTabs";
import { useServerConfigs } from "../../state/entities";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { persistThreadTab } from "./SidebarTabs";

/**
 * On a new thread in a project that spans tabs (a client: Builds or Issues), picks the
 * thread's sidebar tab. It starts on the tab open in the sidebar, saved at once so the
 * thread stays there once sent.
 */
export function ThreadTabPicker(props: {
  readonly draftId: DraftId | null;
  readonly project: EnvironmentProject | null;
}) {
  const gt = useGT();
  const tabs = useClientSettings((settings) => settings.sidebarTabs);
  const overrides = useClientSettings((settings) => settings.sidebarTabOverrides);
  const threadTabs = useClientSettings((settings) => settings.sidebarThreadTabs);
  const serverConfigs = useServerConfigs();
  const [activeTabId] = useLocalStorage(ACTIVE_SIDEBAR_TAB_KEY, null, ActiveSidebarTabSchema);
  const { draftId, project } = props;
  // The draft already holds the id its thread is created with, so the pick carries over on send.
  const threadKey = useComposerDraftStore((store) => {
    const session = draftId === null ? null : store.getDraftSession(draftId);
    return session
      ? scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId))
      : null;
  });
  const projectTabs =
    project === null
      ? null
      : resolveProjectTabs({
          tabs,
          overrides,
          projectKeys: [`${project.environmentId}:${project.id}`],
          workspaceRoot: project.workspaceRoot,
          homeDirectory: serverConfigs.get(project.environmentId)?.homeDirectory,
        });
  const choices = projectTabs?.choiceTabIds ?? [];
  const ref = threadKey === null ? null : parseScopedThreadKey(threadKey);
  const assignment = ref
    ? serverConfigs.get(ref.environmentId)?.settings.threadSidebarAssignments[ref.threadId]
    : undefined;
  const picked =
    assignment === undefined && threadKey !== null ? threadTabs[threadKey] : assignment;
  const startTabId =
    activeTabId !== null && choices.includes(activeTabId)
      ? activeTabId
      : (projectTabs?.homeTabId ?? null);
  const shown = choices.length > 1 && threadKey !== null && projectTabs !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- saves the starting tab to client settings, so a thread begun from the open sidebar tab stays in it
  useEffect(() => {
    if (!shown || picked !== undefined || startTabId === null) return;
    persistThreadTab(threadKey, startTabId, "initial");
  }, [shown, picked, startTabId, threadKey]);

  if (!shown) return null;
  const value = resolveThreadTabId(
    tabs,
    threadTabs,
    threadKey,
    {
      homeTabId: startTabId ?? projectTabs.homeTabId,
      choiceTabIds: choices,
    },
    assignment,
  );
  return (
    <ToggleGroup
      aria-label={gt`Sidebar tab for this thread`}
      size="compact"
      className="mt-3"
      value={[value]}
      onValueChange={(next) => {
        const tabId = next[0];
        if (tabId !== undefined) persistThreadTab(threadKey, tabId);
      }}
    >
      {choices.map((tabId) => (
        <Toggle key={tabId} value={tabId} data-testid="thread-tab-choice">
          <span className="text-xs">{tabs.find((tab) => tab.id === tabId)?.name ?? tabId}</span>
        </Toggle>
      ))}
    </ToggleGroup>
  );
}

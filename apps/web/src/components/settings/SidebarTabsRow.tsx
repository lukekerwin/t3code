import { useGT } from "gt-react";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { DEFAULT_SIDEBAR_TABS } from "../../sidebarTabs";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function SidebarTabsRow() {
  const searchableSetting = useSearchableSetting();
  const tabs = useClientSettings((settings) => settings.sidebarTabs);
  const gt = useGT();
  const enabled = tabs.length > 0;
  return (
    <SettingsRow
      {...searchableSetting("sidebar-tabs")}
      devicePreference
      description={gt`Filter the global queue by Builds, Issues or Communication. Right-click a thread or project folder to change its category.`}
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) =>
            void updateClientSettings({ sidebarTabs: checked ? [...DEFAULT_SIDEBAR_TABS] : [] })
          }
          aria-label={gt`Sidebar tabs`}
        />
      }
    />
  );
}

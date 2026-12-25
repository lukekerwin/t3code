import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { countTabAttention, type PriorityCounts } from "../../sidebarPriority";

import { useState } from "react";
import type { PriorityLevel } from "@t3tools/contracts/settings";
import { matchesPriority } from "../../sidebarPriority";
import type { WorkFilter } from "../../sidebarTabs";
import { SidebarPriorityFilter, QueueTypeFilter, SidebarWorkFilter } from "./SidebarTabs";

it("defaults to the global queue and can return to it after filtering by type", async () => {
  const counts = new Map<string, PriorityCounts>();
  countTabAttention(counts, "all", "P0");
  countTabAttention(counts, "all");
  countTabAttention(counts, "issues", "P0");
  function Strip() {
    const [tab, setTab] = useState<string | null>(null);
    return (
      <div style={{ width: 320 }}>
        <QueueTypeFilter tabs={[{ id: "issues", name: "Issues" }]} value={tab} onChange={setTab} />
        <SidebarPriorityFilter counts={counts.get(tab ?? "all")} value={null} onChange={() => {}} />
      </div>
    );
  }
  await using screen = await render(<Strip />);
  const select = page.getByRole("combobox", { name: "Work type" });
  await expect.element(select).toHaveValue("");
  expect(screen.container.textContent).toContain("P2(1)");
  await select.selectOptions("issues");
  expect(screen.container.textContent).not.toContain("P2(1)");
  await select.selectOptions("");
  expect(screen.container.textContent).toContain("P2(1)");
});

it("isolates one level, defaults unset priorities to P2 and clears with All or a second click", async () => {
  function List() {
    const [filter, setFilter] = useState<PriorityLevel | null>(null);
    const levels = ["P0", "P1", undefined, "P2", "P3"] as const;
    return (
      <div style={{ width: 240 }}>
        <SidebarPriorityFilter value={filter} onChange={setFilter} />
        <output>
          {levels
            .filter((level) => matchesPriority(filter, level))
            .map((level) => level ?? "unset")
            .join(",")}
        </output>
      </div>
    );
  }
  await using screen = await render(<List />);
  const group = screen.container.querySelector('[data-slot="toggle-group"]')!;
  expect(group.scrollWidth).toBeLessThanOrEqual(group.clientWidth);
  const rows = page.getByRole("status");
  const all = "P0,P1,unset,P2,P3";
  await expect.element(rows).toHaveTextContent(all);
  for (const level of ["P0", "P1", "P2", "P3"]) {
    const button = page.getByRole("button", { name: level });
    await button.click();
    await expect.element(button).toHaveAttribute("aria-pressed", "true");
    expect(rows.element().textContent).toBe(level === "P2" ? "unset,P2" : level);
  }
  await page.getByRole("button", { name: "P3" }).click();
  await expect.element(rows).toHaveTextContent(all);
  await page.getByRole("button", { name: "P1" }).click();
  await page.getByRole("button", { name: "All" }).click();
  await expect.element(rows).toHaveTextContent(all);
});

it("switches work views independently from priority", async () => {
  function Controls() {
    const [view, setView] = useState<WorkFilter>("actionable");
    const [priority, setPriority] = useState<PriorityLevel | null>("P1");
    return (
      <div style={{ width: 280 }}>
        <SidebarPriorityFilter value={priority} onChange={setPriority} />
        <SidebarWorkFilter value={view} onChange={setView} />
      </div>
    );
  }
  await using screen = await render(<Controls />);
  const work = page.getByRole("group", { name: "Work status" });
  for (const name of ["Actionable", "Quick wins", "Send", "Waiting", "All", "Actionable"]) {
    const button = work.getByRole("button", { name });
    await button.click();
    await expect.element(button).toHaveAttribute("aria-pressed", "true");
    await expect
      .element(page.getByRole("button", { name: "P1" }))
      .toHaveAttribute("aria-pressed", "true");
  }
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);
});

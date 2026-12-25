import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";
import "~/index.css";
import { render } from "../../../test/render";
import { AccountFocus, accountCounts, countAccountThread } from "./AccountFocus";

it("counts open work separately from urgent decisions", () => {
  const counts = accountCounts();
  countAccountThread(counts, "builds", true, "P1");
  countAccountThread(counts, "issues", false, "P0");
  countAccountThread(counts, "communication", true, "P2");
  expect(counts).toEqual({
    open: 3,
    attention: 2,
    P0: 0,
    P1: 1,
    builds: 1,
    issues: 1,
    communication: 1,
  });
});
it("searches by account name, selects with Enter and resets across tabs", async () => {
  const rows = ["Alpha", "Zeta"].map((name) => ({
    key: name.toLowerCase() + "-project",
    name,
    counts: accountCounts(),
    icon: null,
  }));
  countAccountThread(rows[1]!.counts, "issues", true, "P0");
  function Picker() {
    const [value, set] = useState("");
    return (
      <div style={{ width: 240, display: "flex" }}>
        <AccountFocus accounts={rows} value={value} onChange={set} />
      </div>
    );
  }
  await using screen = await render(<Picker />);
  const trigger = page.getByRole("combobox", { name: /Account focus/ });
  await trigger.click();
  const options = page.getByRole("option");
  expect(options.nth(1).element().textContent).toContain("Zeta");
  expect(options.nth(1).element().textContent).toContain("Issues 1");
  expect(options.nth(1).element().textContent).toContain("P0 · 1");
  const search = page.getByPlaceholder("Search accounts");
  await search.fill("unmatched");
  await expect.element(page.getByText("No matching accounts")).toBeVisible();
  await search.fill("Alpha");
  expect(options.first().element().textContent).toContain("Alpha");
  await userEvent.keyboard("{Enter}");
  expect(trigger.element().textContent).toContain("Alpha");
  await trigger.click();
  await page.getByRole("option", { name: "All accounts" }).click();
  expect(trigger.element().textContent).toContain("Account focus");
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(screen.container.clientWidth);
});

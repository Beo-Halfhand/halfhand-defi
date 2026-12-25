// Rows pasted into "Import from a spreadsheet" but never imported, in the built
// app against a fake ledger (./ledger.ts) and a key made up for this run.
//
// Hand test 12-12 (07:06, 1AM on Preprod, build 4e401e5): CSV rows were pasted
// into the box, Import rows wasn't pressed, and Create payroll went ahead with
// "No team members will be added now": an empty payroll, the rows dropped
// without a word. Now:
// - text in the box that isn't imported holds Create, with a line by the
//   button ("You pasted N rows that aren't added yet.") and Import them / Clear;
// - a paste of rows into the empty box imports right away, and the form lists
//   who will be added before signing;
// - Import rows still works, and junk rows still list their problems.
import { MeshWallet, pubKeyAddress, serializeAddressObj } from "@meshsdk/core";
import { expect, test, type Page } from "@playwright/test";

import { FakeLedger } from "./ledger";
import { collectErrors, connectableWallet } from "./pageWallet";

const DAY = 86_400_000;
/** A made-up test-network address per number. */
const someone = (i: number) => serializeAddressObj(pubKeyAddress(i.toString(16).padStart(2, "0").repeat(28)), 0);
const ymd = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const NAMES = ["Ana Ruiz", "Ben Okafor", "Rosa Diaz"];
const CSV = [
  "name,wallet address,amount,how often,start date",
  `Ana Ruiz,${someone(0x21)},10,weekly,${ymd(Date.now() - 7 * DAY)}`,
  `Ben Okafor,${someone(0x22)},12.50,every two weeks,${ymd(Date.now())}`,
  `Rosa Diaz,${someone(0x23)},20,monthly,${ymd(Date.now() + 3 * DAY)}`,
].join("\n");
/** Copied from a spreadsheet: tabs, a header, a line break at the end. */
const TSV = CSV.split("\n").map((l) => l.replace(/,/g, "\t")).join("\r\n") + "\r\n";

async function signedIn(page: Page) {
  const ledger = new FakeLedger(1_000);
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
  const me = await wallet.getChangeAddress();
  ledger.add({ address: me, tx_hash: "c2".repeat(32), output_index: 0, amount: [{ unit: "lovelace", quantity: "100000000" }], inline_datum: null });
  await ledger.serve(page);
  // Set up starts at tUSDM, and the app checks its decimals before it builds.
  await page.route("**/chain/assets/*", (r) => r.fulfill({ json: { onchain_metadata: { decimals: 6 } } }));
  await page.route("**/faucet", (r) => r.fulfill({ json: { enabled: false } }));
  let signs = 0;
  await connectableWallet(page, ledger, wallet, me, { beforeSign: async () => void signs++ });
  await page.goto("/");
  await page.getByRole("button", { name: "Test wallet" }).click();
  await expect(form(page).getByTestId("approver-preview")).toBeVisible({ timeout: 15_000 });
  await form(page).getByRole("textbox", { name: /^Team name/ }).fill("Fernway Studio");
  return { ledger, signs: () => signs };
}

const form = (page: Page) => page.locator("#set-up");
async function openImport(page: Page) {
  const box = form(page).getByTestId("import");
  if (!(await box.evaluate((d) => (d as HTMLDetailsElement).open))) await box.getByText("Import from a spreadsheet").click();
  return box;
}
/** A real paste (the clipboard, then Ctrl/Cmd+V) into the paste box. */
async function paste(page: Page, text: string) {
  const box = await openImport(page);
  await page.evaluate((t) => navigator.clipboard.writeText(t), text);
  await box.getByRole("textbox", { name: "Paste rows" }).focus();
  await page.keyboard.press("ControlOrMeta+V");
  return box;
}
/** Nothing signed or sent, after giving a wrongly started build time to reach the wallet. */
async function nothingSent(page: Page, ledger: FakeLedger, signs: () => number) {
  await page.waitForTimeout(1_500);
  expect(signs()).toBe(0);
  expect(ledger.submitted).toEqual([]);
  await expect(page.getByTestId("created-notice")).toHaveCount(0);
}

test.beforeEach(async ({ context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
});

test("rows in the box but not imported: Create is held with the line, nothing built; Import them lists them, then Create adds them", async ({ page }) => {
  test.setTimeout(120_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await signedIn(page);
  const box = await openImport(page);
  // In the box but not imported (typed, or pasted where it doesn't import on its own).
  await box.getByRole("textbox", { name: "Paste rows" }).fill(CSV);
  const pending = form(page).getByTestId("import-pending");
  await expect(pending).toContainText("You pasted 3 rows that aren't added yet.");
  await expect(form(page).getByTestId("will-add")).toContainText("Nobody from the pasted rows is on this list yet");
  await expect(form(page).getByTestId("will-add")).not.toContainText("No team members will be added now");

  // The hand test's 07:06 press: held, the line turns red, no transaction.
  await form(page).getByRole("button", { name: "Create payroll" }).click();
  await expect(pending.locator(".notice-error")).toContainText("You pasted 3 rows that aren't added yet.");
  await expect(pending).toContainText("Create payroll waits until you import them or clear the box.");
  await nothingSent(page, ledger, signs);

  // Import them: the rows are on the form and in the review list; the line goes.
  await pending.getByRole("button", { name: "Import them" }).click();
  await expect(box.locator(".notice-ok")).toContainText("Added 3 team members from the pasted rows.");
  await expect(pending).toHaveCount(0);
  await expect(form(page).locator(".person-row")).toHaveCount(3);
  const willAdd = form(page).getByTestId("will-add");
  await expect(willAdd).toContainText("3 people will be added when you sign:");
  for (const n of NAMES) await expect(willAdd).toContainText(n);

  await form(page).getByRole("button", { name: "Create payroll" }).click();
  const created = page.getByTestId("created-notice");
  await expect(created).toContainText("Fernway Studio is set up. 3 people added:", { timeout: 30_000 });
  for (const n of NAMES) await expect(created).toContainText(n);
  expect(signs()).toBe(1);
  expect(ledger.missing).toEqual([]);
  expect(errors).toEqual([]);
});

test("Clear sets up without them: the line goes and the box is empty", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await signedIn(page);
  const box = await openImport(page);
  await box.getByRole("textbox", { name: "Paste rows" }).fill(CSV.split("\n").slice(0, 2).join("\n"));
  const pending = form(page).getByTestId("import-pending");
  await expect(pending).toContainText("You pasted 1 row that isn't added yet.");
  await expect(pending.getByRole("button", { name: "Import it" })).toBeVisible();
  await pending.getByRole("button", { name: "Clear" }).click();
  await expect(pending).toHaveCount(0);
  await expect(box.getByRole("textbox", { name: "Paste rows" })).toHaveValue("");
  await expect(form(page).getByTestId("will-add")).toContainText("No team members will be added now.");
  await nothingSent(page, ledger, signs);
  expect(errors).toEqual([]);
});

test("a paste of rows into the empty box imports right away and lists them before signing", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await signedIn(page);
  const box = await paste(page, TSV);
  await expect(box.locator(".notice-ok")).toContainText("Added 3 team members from the pasted rows. Check them below.");
  await expect(box.getByRole("textbox", { name: "Paste rows" })).toHaveValue("");
  await expect(form(page).getByTestId("import-pending")).toHaveCount(0);
  const willAdd = form(page).getByTestId("will-add");
  await expect(willAdd).toContainText("3 people will be added when you sign:");
  for (const n of NAMES) await expect(willAdd).toContainText(n);
  await nothingSent(page, ledger, signs);
  expect(errors).toEqual([]);
});

test("one value pasted into the box waits (no import on its own); Import rows still imports what's there", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  await signedIn(page);
  const box = await paste(page, "Ana Ruiz");
  const text = box.getByRole("textbox", { name: "Paste rows" });
  await expect(text).toHaveValue("Ana Ruiz");
  await expect(box.locator(".notice-ok, .notice-error")).toHaveCount(0);
  await expect(form(page).getByTestId("import-pending")).toContainText("You pasted 1 row that isn't added yet.");
  // Finish the row by hand, then the box's own button.
  await text.fill(CSV.split("\n")[1]);
  await box.getByRole("button", { name: "Import rows" }).click();
  await expect(box.locator(".notice-ok")).toContainText("Added 1 team member from the pasted rows.");
  await expect(form(page).getByTestId("import-pending")).toHaveCount(0);
  await expect(form(page).getByTestId("will-add")).toContainText("Ana Ruiz");
  expect(errors).toEqual([]);
});

test("junk rows still list their problems, pasted or imported from the line; Create stays held", async ({ page }) => {
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await signedIn(page);
  // Pasted: refused on the spot, problems listed, the text left to fix.
  const box = await paste(page, "Alex,not an address,lots\nSam");
  await expect(box.locator(".notice-error")).toContainText("Nothing imported.");
  await expect(box.locator(".import-errors li").first()).toContainText("Row 1");
  await expect(box.getByRole("textbox", { name: "Paste rows" })).toHaveValue("Alex,not an address,lots\nSam");
  await form(page).getByRole("button", { name: "Create payroll" }).click();
  await expect(form(page).getByTestId("import-held")).toContainText("Your spreadsheet wasn't imported");
  await expect(form(page).getByTestId("import-pending")).toHaveCount(0); // one message, not two
  await nothingSent(page, ledger, signs);

  // Clear, then junk typed into the box with the fold closed: Import them opens it to show why.
  await box.locator(".notice-error").getByRole("button", { name: "Clear" }).click();
  await expect(form(page).getByTestId("import-held")).toHaveCount(0);
  await box.getByRole("textbox", { name: "Paste rows" }).fill("Alex,not an address,lots");
  await box.getByText("Import from a spreadsheet").click();
  await expect.poll(() => box.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(false);
  await form(page).getByTestId("import-pending").getByRole("button", { name: "Import it" }).click();
  await expect.poll(() => box.evaluate((d) => (d as HTMLDetailsElement).open)).toBe(true);
  await expect(box.locator(".notice-error")).toContainText("Nothing imported.");
  await expect(form(page).getByTestId("import-held")).toContainText("Your spreadsheet wasn't imported");
  await nothingSent(page, ledger, signs);
  expect(errors).toEqual([]);
});

test("a file chosen while pasted rows wait: the file's person is added, the 3 pasted rows still wait and Create stays held", async ({ page }) => {
  // Review M1 (12-12): a file import emptied the box, so the 3 pasted rows were dropped and Create went ahead without them.
  test.setTimeout(60_000);
  const { errors } = collectErrors(page);
  const { ledger, signs } = await signedIn(page);
  const box = await openImport(page);
  const text = box.getByRole("textbox", { name: "Paste rows" });
  await text.fill(CSV);
  const pending = form(page).getByTestId("import-pending");
  await expect(pending).toContainText("You pasted 3 rows that aren't added yet.");

  const file = [CSV.split("\n")[0], `Cy Park,${someone(0x24)},15,weekly,${ymd(Date.now())}`].join("\n");
  await box.getByTestId("import-file").setInputFiles({ name: "team.csv", mimeType: "text/csv", buffer: Buffer.from(file) });
  await expect(box.locator(".notice-ok")).toContainText("Added 1 team member from team.csv.");
  await expect(form(page).getByTestId("will-add")).toContainText("Cy Park");

  // The pasted rows are still in the box, still waiting.
  await expect(text).toHaveValue(CSV);
  await expect(pending).toContainText("You pasted 3 rows that aren't added yet.");
  await form(page).getByRole("button", { name: "Create payroll" }).click();
  await expect(pending.locator(".notice-error")).toContainText("You pasted 3 rows that aren't added yet.");
  await nothingSent(page, ledger, signs);
  expect(errors).toEqual([]);
});

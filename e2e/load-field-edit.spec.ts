/** Browser component regression: real field controls, deterministic simulated saves, no API writes. */
import { clickAntDialogButton } from "./helpers/open-ant-dialog";
import { test, expect, type Page } from "@playwright/test";
import { build } from "esbuild";
import path from "node:path";

type HarnessWindow = Window & {
  fieldWrites: { label: string; value: string }[];
  fieldPending: Record<string, (ok: boolean) => void>;
  replaceRecord: () => void;
  fieldRoutes: string[];
};
let bundle: string;
test.use({ storageState: { cookies: [], origins: [] } });
test.beforeAll(async () => {
  const result = await build({
    stdin: { loader: "tsx", resolveDir: process.cwd(), contents: `
      import * as React from "react";
      import {createRoot} from "react-dom/client";
      import {Field,DateField,LoadFieldDraftContext} from "@/components/load-drawer-fields";
      import {useLoadDrawerNavigation} from "@/components/load-drawer-navigation";
      import {ConfirmProvider} from "@/components/kit/confirm";
      import {App as AntApp} from "antd";
      function App(){
        const [values,setValues]=React.useState({Origin:"Old origin",Destination:"Old destination",Date:"2026-09-07"});
        const [record,setRecord]=React.useState(1);
        const [open,setOpen]=React.useState(true);
        const [dirty,setDirty]=React.useState(new Set());
        const report=React.useCallback((id,on)=>setDirty(old=>{if(old.has(id)===on)return old;const next=new Set(old);if(on)next.add(id);else next.delete(id);return next}),[]);
        const {requestClose,onLinkClickCapture}=useLoadDrawerNavigation({dirty:dirty.size>0,saving:false,onClose:()=>setOpen(false)});
        const commit=label=>value=>new Promise((resolve,reject)=>{
          window.fieldWrites.push({label,value});
          window.fieldPending[label]=ok=>{if(ok){setValues(current=>({...current,[label]:value}));resolve()}else reject(new Error("Server refused this change"))};
        });
        React.useEffect(()=>{window.replaceRecord=()=>setRecord(current=>current+1)},[]);
        return <><output id="dirty-count">{dirty.size}</output>{open && <div onClickCapture={onLinkClickCapture}><button onClick={()=>void requestClose()}>Close panel</button><a href="/drivers?driver=fixture">Manage driver</a><LoadFieldDraftContext.Provider key={record} value={report}>
          <Field label="Origin" value={values.Origin} onCommit={commit("Origin")}/>
          <Field label="Destination" value={values.Destination} onCommit={commit("Destination")}/>
          <DateField label="Pickup date" value={values.Date} onCommit={commit("Date")}/>
        </LoadFieldDraftContext.Provider></div>}</>;
      }
      window.fieldWrites=[];window.fieldPending={};window.fieldRoutes=[];createRoot(document.getElementById("root")).render(<AntApp><ConfirmProvider><App/></ConfirmProvider></AntApp>);
    ` },
    bundle: true, write: false, platform: "browser", format: "iife",
    plugins: [{ name: "isolated-navigation", setup(builder) {
      builder.onResolve({ filter: /^next\/navigation$/ }, () => ({ path: "navigation", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export function useRouter(){return {push(path){window.fieldRoutes.push(path)}}}" }));
    } }],
    alias: { "@": path.resolve("src") }, define: { "process.env.NODE_ENV": '"development"' },
  });
  bundle = result.outputFiles[0].text;
});
test.beforeEach(async ({ page }) => {
  await page.route("http://field.test/**", (route) => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }));
  await page.goto("http://field.test/");
  await page.addScriptTag({ content: bundle });
});
const editor = (page: Page, label: string) => page.locator("form").filter({ has: page.getByLabel(label, { exact: true }) });
async function settle(page: Page, label: string, ok: boolean) {
  await page.evaluate(({ label, ok }) => (window as unknown as HarnessWindow).fieldPending[label](ok), { label, ok });
}

test("two field drafts cancel independently and a new record clears their registry", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Origin", exact: true }).click();
  await page.getByLabel("Origin", { exact: true }).fill("Draft origin");
  await page.getByRole("button", { name: "Edit Destination", exact: true }).click();
  await page.getByLabel("Destination", { exact: true }).fill("Draft destination");
  await expect(page.locator("#dirty-count")).toHaveText("2");
  await editor(page, "Origin").getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator("#dirty-count")).toHaveText("1");
  await expect(page.getByLabel("Destination", { exact: true })).toHaveValue("Draft destination");
  expect(await page.evaluate(() => (window as unknown as HarnessWindow).fieldWrites)).toEqual([]);
  await page.evaluate(() => (window as unknown as HarnessWindow).replaceRecord());
  await expect(page.locator("#dirty-count")).toHaveText("0");
  await expect(page.getByRole("button", { name: "Edit Destination", exact: true })).toBeVisible();
});

test("a rejected save retains its draft and error until a successful retry", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Origin", exact: true }).click();
  await page.getByLabel("Origin", { exact: true }).fill("New origin");
  await editor(page, "Origin").getByRole("button", { name: "Save", exact: true }).click();
  await settle(page, "Origin", false);
  await expect(page.getByRole("alert")).toHaveText("Server refused this change");
  await expect(page.getByLabel("Origin", { exact: true })).toHaveValue("New origin");
  await expect(page.locator("#dirty-count")).toHaveText("1");
  await editor(page, "Origin").getByRole("button", { name: "Save", exact: true }).click();
  await settle(page, "Origin", true);
  await expect(page.getByRole("button", { name: "Edit Origin", exact: true })).toBeFocused();
  await expect(page.locator("#dirty-count")).toHaveText("0");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("finishing another field does not steal focus from the active editor", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Origin", exact: true }).click();
  await page.getByLabel("Origin", { exact: true }).fill("New origin");
  await editor(page, "Origin").getByRole("button", { name: "Save", exact: true }).click();
  await page.getByRole("button", { name: "Edit Destination", exact: true }).click();
  const destination = page.getByLabel("Destination", { exact: true });
  await destination.fill("Still editing destination");
  await settle(page, "Origin", true);
  await expect(page.getByRole("button", { name: "Edit Origin", exact: true })).toBeVisible();
  await expect(destination).toBeFocused();
  await expect(destination).toHaveValue("Still editing destination");
  await expect(page.locator("#dirty-count")).toHaveText("1");
});

test("opening the schedule editor gives keyboard focus to its date field", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Pickup date", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Pickup date", exact: true })).toBeFocused();
});


test("drawer dismissal protects drafts and clearing them removes unload protection", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Origin", exact: true }).click();
  await page.getByLabel("Origin", { exact: true }).fill("Unsaved origin");
  await expect(page.locator("#dirty-count")).toHaveText("1");
  expect(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })).toBe(true);
  await page.getByRole("button", { name: "Close panel", exact: true }).click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("Discard unsaved field changes?");
  await clickAntDialogButton(confirmation, "Cancel");
  await expect(page.getByLabel("Origin", { exact: true })).toHaveValue("Unsaved origin");
  await page.getByRole("button", { name: "Close panel", exact: true }).click();
  await clickAntDialogButton(page.getByRole("alertdialog"), "Discard");
  await expect(page.locator("#dirty-count")).toHaveText("0");
  expect(await page.evaluate(() => { const event = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(event); return event.defaultPrevented; })).toBe(false);
});

test("same-tab related-record links require discard and Cancel retains the field", async ({ page }) => {
  await page.getByRole("button", { name: "Edit Origin", exact: true }).click();
  await page.getByLabel("Origin", { exact: true }).fill("Unsaved origin");
  await page.getByRole("link", { name: "Manage driver", exact: true }).click();
  await clickAntDialogButton(page.getByRole("alertdialog"), "Cancel");
  expect(await page.evaluate(() => (window as unknown as HarnessWindow).fieldRoutes)).toEqual([]);
  await expect(page.getByLabel("Origin", { exact: true })).toHaveValue("Unsaved origin");
  await page.getByRole("link", { name: "Manage driver", exact: true }).click();
  await clickAntDialogButton(page.getByRole("alertdialog"), "Discard");
  await expect.poll(() => page.evaluate(() => (window as unknown as HarnessWindow).fieldRoutes)).toEqual(["/drivers?driver=fixture"]);
});

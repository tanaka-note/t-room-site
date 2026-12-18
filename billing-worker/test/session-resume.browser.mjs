import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { origin } from "./performance-fixture.mjs";

const { chromium } = createRequire(new URL("../../diary-worker/package.json",import.meta.url))("playwright");

export async function verifyBillingBrowserResume(fixture, prfOutput) {
  const browser = await chromium.launch({ headless:true, args:["--no-proxy-server"] });
  try {
    const context = await browser.newContext({ serviceWorkers:"block" });
    context.setDefaultTimeout(8000);
    let handoffs = 0, failOnce = false;
    const requests = [];
    const assets = new Map([
      ["/diary/dialog-navigation.js", "../../diary-worker/public/dialog-navigation.js"],
      ["/cloud/crypto-vault.js", "../../cloud-worker/public/crypto-vault.js"]
    ]);

    await context.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin === "https://link.example.test") {
        return route.fulfill({contentType:"text/html",body:'<!doctype html><meta charset="utf-8"><a id="open-billing" href="'+origin+'/billing/?openExternalBrowser=1">請求書を開く</a>'});
      }
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/security/passkey-client.js") {
        return route.fulfill({contentType:"text/javascript",body:
          "window.TRoomPasskeys={authenticate:async()=>({credentialId:'Y3JlZGVudGlhbA',handoff:{handoffToken:'fixture'},prfOutput:Uint8Array.from("+JSON.stringify([...prfOutput])+")})};"});
      }
      if (url.pathname.startsWith("/billing/api/")) {
        const path = url.pathname.slice("/billing/api/".length);
        requests.push(path);
        if (path === "encryption/startup" && failOnce) {
          failOnce = false;
          return route.fulfill({status:503,json:{error:"Synthetic connection failure"}});
        }
        let result;
        if (path === "passkey/handoff") {
          handoffs++;
          result = await fixture.login("chiharu");
        } else {
          const suppliedContext = await request.headerValue("x-billing-session");
          result = await fixture.request(path+url.search,await request.headerValue("cookie"),{
            method:request.method(), body:request.postDataJSON() ?? undefined, active:false,
            headers:suppliedContext ? {"X-Billing-Session":suppliedContext} : {}
          });
        }
        return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),json:result.body});
      }
      const name = url.pathname.slice("/billing/".length) || "index.html";
      const asset = assets.get(url.pathname) ?? (url.pathname.startsWith("/billing/") && /^[a-z0-9.-]+$/i.test(name) ? "../public/"+name : null);
      if (!asset) return route.fulfill({status:404,body:""});
      const contentType = asset.endsWith(".html") ? "text/html" : asset.endsWith(".css") ? "text/css" : "text/javascript";
      const body = await readFile(new URL(asset,import.meta.url));
      return route.fulfill({contentType,body});
    });

    const page = await context.newPage();
    try {
      await page.goto(origin+"/billing/");
      await page.locator("#passkey-login").click();
      await page.locator("#app-view").waitFor({state:"visible"});
      assert.equal(handoffs,1);
      await page.reload();
      await page.locator("#app-view").waitFor({state:"visible"});
      assert.equal(handoffs,1,"encrypted reload resumes the original session");

      const external = await context.newPage();
      await external.goto("https://link.example.test");
      failOnce = true;
      await external.locator("#open-billing").click();
      await external.locator("#boot-retry").waitFor({state:"visible"});
      assert.equal(await external.locator("#passkey-login").isVisible(),false);
      await external.locator("#boot-retry").click();
      await external.locator("#app-view").waitFor({state:"visible"});
      assert.equal(handoffs,1,"external navigation and retry require no second passkey");

      const maintenance = await context.newPage();
      await maintenance.goto(origin+"/billing/?maintenance=legacy");
      await maintenance.locator("#passkey-login").waitFor({state:"visible"});
      await maintenance.close();

      await external.locator("#logout-button").click();
      await external.locator("#passkey-login").waitFor({state:"visible"});
      const cachedCount = await external.evaluate(() => new Promise((resolve,reject) => {
        const open = indexedDB.open("troom-billing-device",1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const request = open.result.transaction("sessions").objectStore("sessions").count();
          request.onsuccess = () => { open.result.close(); resolve(request.result); };
          request.onerror = () => reject(request.error);
        };
      }));
      assert.equal(cachedCount,0,"logout deletes persisted capabilities");
      await external.reload();
      await external.locator("#passkey-login").waitFor({state:"visible"});
      assert.equal(handoffs,1);
      assert.ok(requests.includes("logout"));
      console.log("Billing browser: same-session reload, external navigation, retry, maintenance and logout passed.");
    } catch (error) {
      const message = await page.locator("#login-error").textContent().catch(() => "");
      throw new Error("Billing resume browser fixture: "+message,{cause:error});
    }
  } finally {
    await browser.close();
  }
}

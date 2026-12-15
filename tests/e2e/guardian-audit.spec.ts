/** Optional, offline accessibility checks. FV_AXE points to a trusted local axe.min.js. */
import { expect, test } from "@playwright/test";
import { projectRig } from "./project-rig.js";

interface Audit {
  run(root:Element, options:{runOnly:{type:"tag";values:string[]}}):Promise<{
    violations:{id:string;nodes:{target:string[];failureSummary:string}[]}[];
  }>;
}

const source=process.env.FV_AXE;
if (source) for (const [locale,scheme] of [["es","light"],["en","dark"]] as const) {
  test("Guardian WCAG checks on real controls · "+locale+" "+scheme,async({page})=>{
    test.setTimeout(90_000);
    await page.emulateMedia({colorScheme:scheme,reducedMotion:"reduce"});
    await page.addInitScript({path:source});
    const rig=await projectRig(page,[],{plane:{features:async()=>({webShell:false,nativePicker:false,sandboxEngine:undefined})}});
    const en=locale==="en";
    const inspect=async(selector:string,stage:string)=>{
      const view=page.locator(selector);
      await expect(view).toBeVisible();
      const outcome=await view.evaluate(async (root)=>{
        await document.fonts.ready;
        const engine=(window as Window & {axe?:Audit}).axe;
        if(!engine) throw new Error("Missing axe");
        const result=await engine.run(root,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}});
        return {
          overflow:Math.max(0,root.scrollWidth-root.clientWidth-1),
          issues:result.violations.map(v=>[v.id,v.nodes.slice(0,4).map(n=>[n.target,n.failureSummary])]),
        };
      });
      console.log(locale,stage,JSON.stringify(outcome));
      expect.soft(outcome,stage).toEqual({overflow:0,issues:[]});
    };
    try {
      if(en) {
        const ready=page.waitForResponse(r=>r.url().endsWith("/app/api/settings")&&r.request().method()==="PUT");
        await page.locator('button[data-lang="en"]:visible').first().click();
        await ready;
      }
      const edit=async(token:string)=>rig.api.folder("proyectos/web",{"cart.js":"function price(total){\n  return total "+token+" 50 ? 0 : 4.99;\n}\n"});
      await edit(">=");
      await page.locator("#quick-open").click();
      await inspect("#quick","quick");
      await page.keyboard.press("Escape");
      await page.locator("#guard-open").click();
      await inspect("#guard-dialog","setup");
      await page.locator("#guard-connect").click();
      await expect(page.locator("#guard-dialog .duo-roster")).toBeVisible();
      await inspect("#guard-dialog","pair");
      await page.getByRole("button",{name:en?"Back to local mode":"Volver al modo local"}).click();
      await page.getByRole("button",{name:en?"Watch this folder":"Vigilar esta carpeta"}).click();
      await expect(page.locator("#guard-body .guard-overview")).toBeVisible();
      await edit(">");
      await page.getByRole("button",{name:en?"Check now":"Revisar ahora"}).click();
      await page.locator("#guard-inspect").click();
      await page.locator(".guard-line[data-diff=add]").first().click();
      await page.locator("#guard-comment-text").fill("Test 50");
      await page.locator("#guard-comment-text").press("Control+Enter");
      await expect(page.locator(".review-note")).toBeVisible();
      await page.locator(".guard-history summary").click();
      await inspect("#guard-dialog","notes");
      await page.locator("#guard-pin").click();
      await inspect("#guard-pane","pinned");
      await page.locator('[data-route="equipo"]').click();
      await inspect("#equipo","team");
      await rig.api.folder("proyectos/web",{".git/HEAD":"ref: refs/heads/main\n"});
      await page.locator(".team-copies").click();
      await expect(page.locator(".folder-choice")).toBeVisible();
      await inspect("#team-copies","linked-folders");
      await page.keyboard.press("Escape");
      await page.locator(".team-split button").click();
      await inspect("#proposals","ab");
      await page.setViewportSize({width:320,height:844});
      await inspect("#proposals","ab-320");
      await page.keyboard.press("Escape");
      await inspect("#equipo","team-320");
      await page.locator(".team-item .guard-actions").getByRole("button",{name:en?"View review":"Ver revisión"}).click();
      await inspect("#guard-dialog","review-320");
      await page.keyboard.press("Escape");
      await page.setViewportSize({width:1366,height:900});
      await page.locator('[data-route="crear"]').click();
      await inspect("#crear","creator");
      await page.setViewportSize({width:320,height:844});
      await inspect("#crear","creator-320");
      await page.locator(".fc-template[data-kind=split]").click();
      await inspect("#crear","bill-320");
      await page.locator(".fc-template[data-kind=timer]").click();
      await inspect("#crear","clock-320");
      await page.setViewportSize({width:1420,height:950});
      await page.locator('[data-route="cuentas"]').click();
      await expect(page.locator("#da-codex")).toHaveAttribute("data-state","disabled");
      await inspect("#cuentas","accounts");
      await page.locator('[data-route="uso"]').click();
      await expect(page.locator(".qm-card")).toHaveCount(2);
      await inspect("#uso","usage");
      await page.locator("#qm-demo").click();
      await inspect("#uso","limits");
      await page.setViewportSize({width:320,height:844});
      await inspect("#uso","limits-320");
      await page.locator("#qm-tab-tokens").click();
      await inspect("#uso","tokens-320");
      await page.locator("#qm-tab-cost").click();
      await page.locator("#qm-totals summary").click();
      await inspect("#uso","cost-320");
    } finally { await rig.close(); }
  });
}

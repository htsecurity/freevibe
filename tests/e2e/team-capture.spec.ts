import { test,expect,type Locator } from "@playwright/test";
import { mkdir,chmod,realpath } from "node:fs/promises";
import { join } from "node:path";
import { reviewerPath } from "../../src/guardian/reviewer.js";
import { projectRig } from "./project-rig.js";

const destination=process.env.FV_TEAM_CAPTURE_DIR;
if(destination) {
  test.describe("promotional stills from the actual local app",()=>{
    test.use({viewport:{width:1440,height:1460},deviceScaleFactor:2,colorScheme:"dark",reducedMotion:"reduce"});
    for(const language of ["es","en"]) test("team in "+language,async({page})=>{
      test.skip(process.platform==="win32","POSIX stand-in");
      test.setTimeout(75_000);
      const dir=join(destination,language);
      const en=language==="en";
      await mkdir(dir,{recursive:true});
      const capture=async (target:Locator,name:string)=>{
        await page.mouse.move(1,1);
        await page.evaluate(async()=>{await document.fonts.ready;});
        await target.screenshot({path:join(dir,name+".png"),animations:"disabled"});
      };
      const rig=await projectRig(page,[],{plane:{features:async()=>({webShell:true,nativePicker:false,sandboxEngine:undefined})}});
      const project="proyectos/web";
      const file=en?"shipping.js":"envio.js";
      const original="function "+(en?"shipping":"envio")+"(total) {\n  return total >= 50 ? 0 : 4.99;\n}\n";
      try {
        if(en) {
          const saved=page.waitForResponse(r=>r.url().endsWith("/app/api/settings")&&r.request().method()==="PUT");
          await page.locator('button[data-lang="en"]:visible').first().click();
          expect((await saved).ok()).toBe(true);
        }
        // Only a waiting signal from this fixture is shown. No script output is presented as an AI response.
        const script=[
          "#!/bin/sh","set -eu",
          'if [ "$*" = "--safe-mode auth status --json" ]; then echo \'{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}\'; exit 0; fi',
          "cat >/dev/null","while :; do sleep 0.25; done","",
        ].join("\n");
        const bin=await rig.api.folder(".local/bin",{codex:script,claude:script});
        const root=await rig.api.folder(project,{[file]:original});
        for (const who of ["codex","claude"] as const) {
          await chmod(join(bin,who),0o700);
          expect(await reviewerPath(who,root)).toBe(await realpath(join(bin,who)));
        }
        const modal=page.locator("#guard-dialog");
        await page.locator("#guard-open").click();
        await modal.locator("#guard-writer").selectOption("codex");
        await modal.locator("#guard-connect").click();
        await expect(modal.locator("#guard-authorize")).toBeEnabled();
        await capture(modal.locator(".duo-roster"),"roles");
        // The entire selector, including its arrow, must fit in the 716px crop at 2x.
        const end=await modal.locator("#guard-cap").evaluate(node=>
          node.getBoundingClientRect().right-(node.closest(".duo-budget")?.getBoundingClientRect().left??0));
        expect(end*2).toBeLessThan(716);
        await capture(modal.locator(".duo-budget"),"budget");
        await capture(modal.locator("#guard-authorize"),"approve");
        await modal.locator("#guard-authorize").click();
        await expect(modal.locator(".duo-status")).toHaveAttribute("data-phase","waiting");
        await rig.api.folder(project,{[file]:original.replace(">=",">")});
        await expect(modal.locator(".duo-status")).toHaveAttribute("data-phase","reviewing",{timeout:20_000});
        await rig.api.folder(project,{[file]:original.replace(">=",">")+"\n"+(en?"// Delivery":"// Reparto")+"\n"});
        await expect(modal.locator(".duo-head")).toContainText(en?"queued":"en cola",{timeout:12_000});
        await capture(modal.locator(".duo-head"),"queue");
        await capture(modal.locator(".guard-issue").first(),"rule");
        await capture(modal.locator(".guard-proof").first(),"charge");
        await modal.locator("#guard-inspect").click();
        await capture(modal.locator(".guard-diff"),"diff");
        await modal.locator('.guard-line[data-diff="add"]').filter({hasText:"return"}).click();
        await modal.locator("#guard-comment-text").fill(en?"Keep shipping free at €50.":"Mantén el envío gratis desde 50 €.");
        await modal.locator("#guard-comment-text").press("Control+Enter");
        await capture(modal.locator(".review-note"),"note");
        await page.locator("#guard-close").click();
        await page.locator('[data-route="equipo"]').click();
        const card=page.locator('.team-item[data-pid="'+rig.pid+'"]');
        await expect(card).toContainText(en?"queued":"en cola");
        await capture(card.locator(".team-stats"),"alerts");
        await page.locator("#team-pause").click();
        await expect(card).toContainText(en?"Paused":"En pausa");
        await page.locator(".team-split button").click();
        await expect(page.locator(".solution")).toHaveCount(2);
        await capture(page.locator(".solutions"),"both");
        await capture(page.locator(".solution").first(),"a");
        await capture(page.locator(".solution").last(),"b");
        await capture(page.locator(".solution").first().locator(".guard-diff"),"one");
        await capture(page.locator(".solution").last().locator(".guard-diff"),"two");
        await capture(page.locator(".solution").first().locator(".guard-issue"),"alert");
        await page.locator(".solution").last().getByRole("button").click();
        await capture(page.locator("#proposals .guard-overview"),"win");
      } finally {await rig.close();}
    });
  });
}

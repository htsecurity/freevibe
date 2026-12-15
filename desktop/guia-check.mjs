// Static guide, no external traffic or access to a user's browser profile.
// node desktop/guia-check.mjs /path/to/Guia-Freevibe.html /path/to/test-output
import {chromium,expect} from "@playwright/test";
import {stat,mkdir,writeFile} from "node:fs/promises";
import {join,dirname,resolve,relative} from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
if(!process.argv[2]||!process.argv[3])throw Error("Provide guide and test output folder");
const guide=resolve(process.argv[2]),output=resolve(process.argv[3]);
await mkdir(output,{recursive:true});
const browser=await chromium.launch({headless:true,args:["--disable-gpu","--renderer-process-limit=1","--disable-extensions","--js-flags=--max-old-space-size=96"]});
const result={issues:[],network:0,widths:[],media:[],localFiles:0,links:0};
try{
 const page=await browser.newPage({offline:true,viewport:{width:1366,height:824},reducedMotion:"reduce",locale:"es-ES"});
 page.setDefaultTimeout(5600);
 page.on("pageerror",err=>result.issues.push(err.name));
 page.on("request",r=>{if(/^https?:/u.test(r.url()))result.network++;});
 await page.goto(pathToFileURL(guide).href,{waitUntil:"load"});
 await expect(page.locator("section")).toHaveCount(10);
 const hrefs=await page.locator("a[href],video,video[poster],img").evaluateAll(nodes=>nodes.flatMap(node=>[node.getAttribute("href"),node.getAttribute("src"),node.getAttribute("poster")].filter(Boolean)));
 const base=pathToFileURL(guide).href;
 for(const link of new Set(hrefs)){
  if(link.startsWith("#")){
   await expect(page.locator(link)).toHaveCount(1);result.links++;continue;
  }
  const asset=new URL(link,base);
  expect(asset.protocol).toBe("file:");
  const path=fileURLToPath(asset);
  expect(relative(dirname(guide),path).startsWith("..")).toBe(false);
  expect((await stat(path)).size).toBeGreaterThan(1);
  result.localFiles++;
 }
 for(const width of [1366,390,320,768,1024]){
  await page.setViewportSize({width,height:width>=1024?832:812});
  await page.emulateMedia({colorScheme:width===390||width===1024?"dark":"light"});
  await page.evaluate(()=>globalThis.scrollTo(0,0));
  await page.screenshot({path:join(output,"guia-"+width+".png")});
  await page.locator("details").evaluateAll(nodes=>nodes.forEach(node=>{node.open=true;}));
  await page.locator("img").evaluateAll(nodes=>nodes.forEach(node=>{node.loading="eager";}));
  await page.waitForFunction(()=>[...document.images].every(img=>img.complete&&img.naturalWidth>0));
  const measured=await page.evaluate(()=>({html:document.documentElement.scrollWidth,
    cropped:[...document.querySelectorAll("h1,h2,h3,li,blockquote,summary,p,video,img,a,figcaption")].filter(el=>el.clientWidth>0&&el.scrollWidth>el.clientWidth+1).map(node=>node.tagName)}));
  expect(measured.html).toBeLessThanOrEqual(width);
  expect(measured.cropped).toEqual([]);
  result.widths.push(width);
  await page.locator("details").evaluateAll(nodes=>nodes.forEach(node=>{node.open=false;}));
 }
 await page.locator("a[href='#primera']").focus();await page.keyboard.press("Enter");
 await expect(page.locator("#primera")).toBeInViewport();
 await page.locator("a[href='#plantilla']").first().click();
 await expect(page.locator("#plantilla")).toBeInViewport();
 await page.locator("details").evaluateAll(nodes=>nodes.forEach(node=>{node.open=true;}));
 for(const video of await page.locator("video").all()){
  await expect(video).toHaveAttribute("controls","");
  await video.scrollIntoViewIfNeeded();
  const data=await video.evaluate(async element=>{
   if(element.autoplay||!element.muted)throw Error("Expected click to play with sound off");
   await element.play();
   await new Promise(resolve=>element.addEventListener("timeupdate",resolve,{once:true}));
   element.pause();
   return {width:element.videoWidth,seconds:Math.round(element.duration*100)/100,played:element.currentTime>0};
  });
  expect(data.played).toBe(true);expect(data.width).toBeGreaterThan(500);result.media.push(data);
 }
 expect(result.media).toHaveLength(3);expect(result.network).toBe(0);expect(result.issues).toEqual([]);
}finally{
 await browser.close();
 await writeFile(join(output,"resumen.json"),JSON.stringify(result,null,2));
 console.log(result);
}

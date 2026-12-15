import { el } from "../dom.js";
import type { Finding } from "./protocol.js";

type Language = "es" | "en";
interface Counts {
  files: number;
  tests: number;
  bounds: number;
  other: number;
  partial: boolean;
}

// Canvas receives aggregate counts or a fixed public puzzle. Never project text, IDs, dates,
// filenames, model details, test inputs, output prices, prompts or user-defined strings.
export function totals(files: number, items: readonly Finding[], partial: boolean): Counts {
  let tests = 0, bounds = 0;
  for (const {rule} of items) {
    if (rule === "boundary") bounds++;
    else if (rule.startsWith("test-") || ["assertions-down","expected-changed","tautology","frozen-test"].includes(rule)) tests++;
  }
  return { files,tests,bounds,other:items.length-tests-bounds,partial };
}

function paint(canvas: HTMLCanvasElement, lang: Language, counts: Counts | undefined, answer: boolean, logo: HTMLImageElement): void {
  canvas.width = 1080;
  canvas.height = 1350;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("Missing canvas");
  const es = lang === "es";
  const text = (a: string,b: string) => es ? a : b;
  const ink = "#101113", silver = "#dfdfe2", paper = "#fafafa", orange = "#ffad79";
  const words: string[] = [];
  const type = (s: string, x: number, y: number, size: number, fill: string, width: number, mono=false, align: CanvasTextAlign="left"): void => {
    words.push(s);
    g.font = "500 " + size + 'px "' + (mono?"DM Mono":"Space Grotesk") + '", sans-serif';
    g.textAlign = align;
    g.fillStyle = fill;
    g.fillText(s,x,y,width);
  };
  const rect = (x:number,y:number,w:number,h:number,r:number,color:string) => {
    g.beginPath(); g.roundRect(x,y,w,h,r); g.fillStyle=color; g.fill();
  };
  const light = g.createRadialGradient(914,297,21,852,511,1192);
  light.addColorStop(0,"#44464b"); light.addColorStop(.51,"#242527"); light.addColorStop(1,"#08090a");
  g.fillStyle = light; g.fillRect(0,0,1080,1350);
  for (let n=1;n<26;n++) {
    g.strokeStyle = n%4 ? "#dcdfe014" : "#f7f8ff30"; g.lineWidth = 2;
    g.beginPath();g.ellipse(919,612,325+n*26,283+n*19,-.84,0,Math.PI*2);g.stroke();
  }
  g.drawImage(logo,79,59,347,89);
  words.push("freevibe");

  type(text("GUARDIÁN","GUARDIAN"),1003,117,34,silver,380,true,"right");
  const caption = counts
    ? [text("Antes de aceptar","Before you accept"),text("los cambios.","the changes.")]
    : answer
      ? [text("El fallo está","The bug is"),text("en los 50 €.","right at €50.")]
      : [text("¿A qué pedido","Which order"),text("le cobran de más?","gets overcharged?")];
  type(caption[0] ?? "",74,287,100,paper,929);
  type(caption[1] ?? "",74,394,100,answer ? orange : silver,929);
  // A torn thermal receipt, with a different footer for incomplete reviews.
  g.beginPath();g.moveTo(75,475);
  for (let i=0;i<62;i++) { g.lineTo(75+15*i+7.5,466); g.lineTo(75+(i+1)*15,475); }
  g.lineTo(1005,1126);
  for (let i=0;i<62;i++) { g.lineTo(1005-15*i-7.5,1136);g.lineTo(1005-(i+1)*15,1126); }
  g.closePath();g.fillStyle=paper;g.fill();
  const divider = (y:number) => {
    g.strokeStyle="#ac9e98";g.lineWidth=3;g.setLineDash([12,10]);
    g.beginPath();g.moveTo(130,y);g.lineTo(950,y);g.stroke();g.setLineDash([]);
  };
  if (counts) {
    const n = counts.tests+counts.bounds+counts.other;
    type(text("REVISIÓN LOCAL","LOCAL REVIEW"),132,565,38,"#434549",504,true);
    type(String(counts.files)+text(counts.files===1?" archivo":" archivos",counts.files===1?" file":" files"),948,565,38,ink,336,true,"right");
    divider(612);
    const rows = [[text("Pruebas","Tests"),counts.tests],[text("Límites","Thresholds"),counts.bounds],
      [text("Otros avisos","Other alerts"),counts.other]] as const;
    rows.forEach(([title,k],i)=>{
      type(title,132,697+i*90,52,ink,644);
      type(String(k),947,697+i*90,54,ink,201,true,"right");
    });
    divider(932);
    type(text(n===1?"Aviso":"Avisos",n===1?"Alert":"Alerts"),131,1044,77,ink,535);
    type(String(n),948,1045,77,"#87340c",322,true,"right");
  } else {
    type(text("Envío gratis desde 50 €","Free shipping from €50"),131,576,54,ink,818);
    divider(622);
    type(text("ANTES","BEFORE"),132,708,34,"#4f5156",218,true);
    type("total >= 50",946,710,54,ink,562,true,"right");
    type(text("AHORA","AFTER"),132,801,34,"#4f5156",218,true);
    type("total > 50",946,808,54,"#a6330c",562,true,"right");
    divider(862);
    const values = es?["49,99 €","50,00 €","50,01 €"]:["€49.99","€50.00","€50.01"];
    values.forEach((v,i)=>{
      const x=130+i*282, hit=answer&&i===1;
      rect(x,913,255,140,21,hit?"#151617":"#e9e9ea");
      type(String.fromCharCode(65+i),x+127,964,34,hit?paper:"#55575b",120,true,"center");
      type(v,x+127,1019,41,hit?paper:ink,237,true,"center");
    });
  }
  const last = counts
    ? counts.partial ? text("Revisión parcial · Solo patrones","Partial review · Pattern checks only")
      : text("Avisos locales · Verifica cada caso","Local alerts · Verify each case")
    : answer ? text("B · Le cobran 4,99 € de más.","B · They pay an extra €4.99.")
      : text("¿A, B o C?","A, B or C?");
  type(last,78,1231,43,paper,927);
  type("github.com/htsecurity/freevibe",79,1297,32,silver,903,true);
  canvas.setAttribute("aria-label",words.join(" · "));
}

/** Preview first. Download is a deliberate user action and never opens a social site. */
export function cardTools(lang: Language, counts?: Counts): HTMLDetailsElement {
  const tx = (a: string,b: string) => lang==="es" ? a : b;
  const title = counts ? tx("Crear resumen sin código","Create a code-free summary") : tx("Reta a alguien con este ejemplo","Challenge someone with this example");
  const canvas = el("canvas",{role:"img",className:"guardian-print"});
  const save = el("button",{type:"button",className:"lab-action guard-download",text:tx("Descargar PNG","Download PNG"),disabled:true});
  const toggle = el("button",{type:"button",className:"lab-action lab-copy guard-answer",text:tx("Ver respuesta","Show answer"),"aria-pressed":"false"});
  const status = el("p",{className:"lab-count",role:"status"});
  const wrap = el("details",{className:"guard-card"},[
    el("summary",{text:title}),
    el("p",{className:"lab-footnote",text:counts
      ? tx("Solo incluye recuentos por tipo de aviso. No incluye rutas, código ni valores del proyecto.",
        "Only counts by alert type. No paths, code or values from your project.")
      : tx("Descarga la pregunta y la solución por separado. Solo usan el ejemplo de la tienda.",
        "Download the question and answer separately. Both use the store example only.")}),
    canvas,el("div",{className:"lab-actions"},[!counts && toggle,save]),status,
  ]);
  const logo=new Image();
  let answer=false;
  const failed = (): void => {
    status.textContent=tx("Este navegador no pudo crear la imagen.","This browser could not generate the image.");
    save.disabled=true;
  };
  const draw = (): void => {
    try {
      if(!logo.complete || logo.naturalWidth===0) return;
      paint(canvas,lang,counts,answer,logo);
      save.disabled=false;
      status.textContent="";
    } catch {failed();}
  };
  wrap.addEventListener("toggle",()=>{
    if(!wrap.open) return;
    if(!logo.getAttribute("src")) logo.src="{{CARD_WORDMARK}}";
    void Promise.all([logo.decode(),document.fonts.load('500 34px "DM Mono"'),document.fonts.load('500 50px "Space Grotesk"')])
      .then(draw,()=>{ if (logo.naturalWidth) draw(); else failed(); });
  });
  toggle.addEventListener("click",()=>{
    answer=!answer;
    toggle.textContent=answer ? tx("Ver pregunta","Show question") : tx("Ver respuesta","Show answer");
    toggle.setAttribute("aria-pressed",String(answer));
    draw();
  });
  save.addEventListener("click",()=>{
    try {
      const file = counts ? "review" : answer ? "answer" : "challenge";
      const link = el("a",{download:"freevibe-"+file+"-"+lang+".png",href:canvas.toDataURL("image/png")});
      link.click();
    } catch {failed();}
  });
  return wrap;
}

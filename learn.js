'use strict'
const $=s=>document.querySelector(s)
const all=s=>[...document.querySelectorAll(s)]
const en=document.documentElement.lang==='en'
const t=(es,english)=>en?english:es
const option=name=>$('input[name="'+name+'"]:checked').value
const state={agent:0,template:0}
const language=$('.languages a')
const alternate=language.getAttribute('href')
const agentURL=t('mochila.html','backpack.html')
const template=new TextDecoder().decode(Uint8Array.from(atob($('#source').content.textContent),c=>c.charCodeAt(0)))
let route,blob,copyTimer
const isAgent=()=>route==='agent'
const sections=()=>all('.'+route+'Flow section')
const last=()=>state[route]===sections().length-1
const file=()=>isAgent()?agentURL:t('cena.html','dinner.html')
const dialog=$('#sample')
const currency=new Intl.NumberFormat(en?'en-IE':'es-ES',{style:'currency',currency:'EUR'})
function billSpec(){
  const title=$('#dinner').value.trim(),people=Number($('#people').value)
  const amount=$('#total').value.trim()
  const cents=Math.round(Number(amount.replace(',','.'))*100)
  if(!title||!/^\d{1,5}([,.]\d{1,2})?$/.test(amount)||cents<1||!/^\d{1,2}$/.test($('#people').value)||people<2||people>50)return
  return {v:1,kind:'split',skin:option('color'),lang:en?'en':'es',title,people,cents}
}
function receipt(){
  const spec=billSpec()
  if(!spec)return t('Escribe un nombre, un importe positivo y entre 2 y 50 personas.','Enter a name, a positive amount and 2–50 people.')
  const {cents,people}=spec
  const share=Math.floor(cents/people),extra=cents%people
  const line=(n,c)=>n+' × '+currency.format(c/100)
  return line(people-extra,share)+(extra?' + '+line(extra,share+1):'')
}
function prepareFile(){
  if(blob){URL.revokeObjectURL(blob);blob=null}
  if(!isAgent()){
    const spec=billSpec()
    const content=template.replace(/(<meta name="freevibe-app" content=")[^"]+/,(_,start)=>start+encodeURIComponent(JSON.stringify(spec)))
      .replace(/<title>[^<]*<\/title>/,()=>'<title>'+spec.title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')+'</title>')
    blob=URL.createObjectURL(new Blob([content],{type:'text/html;charset=utf-8'}))
    $('#dinnerName').textContent=spec.title
  }
  $('#saveExample').href=blob||agentURL
  $('#saveExample').download=file()
}
function adjust(){
  const create=option('folder')==='new'
  $('#folderLabel').hidden=!create
  $('#folderName').textContent=create?$('#folder').value.trim():t('Excursión','Hiking trip')
  $('#explain').textContent=option('mode')==='auto'?
    t('Fuera del entorno aislado, si la IA ya ha escrito algo, también pedirá permiso antes de probar o compilar.','Outside the sandbox, once the AI has written something, tests and builds also require approval.'):
    t('Puedes seguir en «Preguntar». El modelo automático elige quién trabaja. El modo Auto decide qué puede hacer sin preguntar.','You can stay in Ask. The automatic model setting chooses who works. Auto mode determines what can run without approval.')
  const model=option('model')==='local'?'Qwen3 0.6B':t('Automático','Automatic')
 const mode=option('mode')==='auto'?'Auto':t('Preguntar','Ask')
 $('#askAgain').hidden=option('mode')!=='auto'
 $('#recap').textContent=['Freevibe',model,mode].join(' · ')
 $('#bill').textContent=receipt()
  $('#error').textContent=''
  if(route==='agent'&&state.agent===3)$('#next').textContent=t('Simular envío','Simulate sending')+' →'
}
function render(focus=true){
 const stage=state[route],pages=sections()
 $('#reasoning video').pause()
 $('.agentFlow').hidden=!isAgent()
 $('.templateFlow').hidden=isAgent()
 for(const btn of all('[data-path]'))btn.setAttribute('aria-pressed',String(btn.dataset.path===route))
 language.href=alternate+'#'+route
 $('#projectName').textContent=isAgent()?t('Mi mochila','My backpack'):t('La cuenta','The bill')
 $('.progress').textContent=t('Paso ','Step ')+(stage+1)+t(' de ',' of ')+pages.length
 $('#routeLabel').textContent=isAgent()?t('Con un agente','With an agent'):t('Plantilla sin cuenta','No-account template')
 $('#steps').replaceChildren()
 pages.forEach((section,i)=>{
    section.hidden=stage!==i
    const row=document.createElement(i<stage?'button':'span')
    const index=document.createElement('span')
    index.textContent=i<stage?'✓':i+1
    row.append(index,section.dataset.title)
    if(i===stage)row.setAttribute('aria-current','step')
    if(i<stage)row.onclick=()=>go(i)
    $('#steps').append(row)
 })
 $('#prev').disabled=!stage
 $('#saveExample').hidden=!last()
 $('#next').textContent=last()?t('Repetir','Start over')+' ↻':!isAgent()&&!stage?t('Dividir la cuenta','Split the bill')+' →':t('Continuar','Continue')+' →'
 if(last())prepareFile()
 adjust()
 if(focus){
   pages[stage].querySelector('h2').focus({preventScroll:true})
   if($('#workshop').getBoundingClientRect().top<0||innerWidth<760)$('#workshop').scrollIntoView({block:'start',behavior:'instant'})
 }
}
const account=$('#cuenta')
let client='codex'
function updateLink(){
 const hash=account.open&&isAgent()&&state.agent===1?(client==='claude'?'claude':'cuenta'):route
 language.href=alternate+'#'+hash
 if(['#cuenta','#claude'].includes(location.hash)||account.open&&isAgent()&&state.agent===1)history.replaceState(null,'','#'+hash)
}
function chooseClient(value){
 client=value
 const claude=client==='claude'
 for(const button of all('[data-client]'))button.setAttribute('aria-pressed',String(button.dataset.client===value))
 for(const item of all('[data-product]'))item.textContent=claude?'Claude Code':'Codex'
 for(const item of all('[data-service]'))item.textContent=claude?'Claude':'ChatGPT'
 $('#loginShot').hidden=!claude
 for(const proof of all('.proof'))proof.open=false
 updateLink()
}
for(const button of all('[data-client]'))button.onclick=()=>chooseClient(button.dataset.client)
for(const proof of all('.proof'))proof.ontoggle=()=>{
 if(!proof.open)return
 const img=proof.querySelector('img')
 if(!img.dataset[client])return
 img.parentElement.classList.toggle('codex',client==='codex')
 img.src=img.dataset[client]
}
account.ontoggle=updateLink
function go(stage){
 if(account.open)account.open=false
 state[route]=stage
 render()
 updateLink()
}
function changePath(){
 const hash=location.hash
 route=hash==='#template'?'template':'agent'
 const help=hash==='#cuenta'||hash==='#claude'
 if(help)state.agent=1
 account.open=help
 render(false)
 chooseClient(hash==='#claude'?'claude':'codex')
 if(help||hash==='#template'){
   const start=help?$('#cuenta summary'):$('#template')
   const focusStart=()=>{
     if(location.hash!==hash)return
     start.focus({preventScroll:true})
     start.scrollIntoView({block:'start',behavior:'instant'})
   }
   if(document.readyState==='complete')focusStart()
   else window.addEventListener('load',()=>requestAnimationFrame(()=>{
     if(document.activeElement===document.body||document.activeElement===start)focusStart()
   }),{once:true})
 }
}
for(const btn of all('[data-path]'))btn.onclick=()=>{
 history.replaceState(null,'','#'+btn.dataset.path)
 changePath()
}
window.addEventListener('hashchange',changePath)
$('#workshop').addEventListener('input',adjust)
$('#prev').onclick=()=>go(state[route]-1)
$('#next').onclick=()=>{
 if(last()){
   $('#recents').setAttribute('aria-expanded','false')
   $('#reopen').hidden=true
   $('#showDesign').setAttribute('aria-expanded','false')
   $('#design').hidden=true
   $('#showDesign').textContent=t('Ver diseño','View design')
   if(isAgent())$('input[value=ask]').checked=true
   return go(0)
 }
 if(isAgent()&&!state.agent&&!$('#folderName').textContent)return invalid('#folder',t('Pon un nombre a la carpeta.','Enter a folder name.'))
 if(isAgent()&&state.agent===2&&!$('#draft').value.trim())return invalid('#draft',t('Escribe una petición para continuar.','Enter a prompt to continue.'))
 if(!isAgent()&&state.template===1&&!billSpec())return invalid(!$('#dinner').value.trim()?'#dinner':!/^\d{1,5}([,.]\d{1,2})?$/.test($('#total').value)||!Number($('#total').value.replace(',','.'))?'#total':'#people',receipt())
 go(state[route]+1)
}
function invalid(field,message){
 $('#error').textContent=message
 $(field).focus()
}
$('#copyPrompt').onclick=async()=>{
 const input=$('#draft')
 let ok=false
 try{await navigator.clipboard.writeText(input.value);ok=true}
 catch{input.select();ok=document.execCommand('copy')}
 $('#copied').textContent=ok?t('Copiada','Copied'):t('Copia la selección','Copy the selection')
 clearTimeout(copyTimer)
 copyTimer=setTimeout(()=>$('#copied').textContent='',2000)
}
for(const id of ['showDesign','recents']){
 const btn=$('#'+id),panel=$('#'+btn.getAttribute('aria-controls'))
 btn.onclick=()=>{
  panel.hidden=!panel.hidden
  btn.setAttribute('aria-expanded',String(!panel.hidden))
  if(id==='showDesign')btn.textContent=panel.hidden?t('Ver diseño','View design'):t('Ocultar diseño','Hide design')
 }
}
$('#reopen').onclick=$('#tryDinner').onclick=()=>{
 $('#sampleName').textContent=file()
 $('#sample iframe').src=blob||agentURL
 dialog.showModal()
}
$('#sample button').onclick=()=>dialog.close()
dialog.onclose=()=>$('#sample iframe').removeAttribute('src')
for(const d of all('.clips details')){
 const v=d.querySelector('video')
 d.ontoggle=()=>{
   if(!d.open){v.pause();return}
   for(const other of all('.clips details'))if(d!==other)other.open=false
   if(!v.getAttribute('src')){
     const mobile=matchMedia('(max-width:600px) and (orientation:portrait)').matches
     v.poster=mobile?v.dataset.verticalposter:v.dataset.poster
     v.src=mobile?v.dataset.vertical:v.dataset.horizontal
     if(en)v.textTracks[0].mode='showing'
   }
 }
}
changePath()
$('#reasoning').ontoggle=()=>{
 const v=$('#reasoning video')
 if(!$('#reasoning').open)v.pause()
 else if(!v.hasAttribute('src')){v.poster=v.dataset.poster;v.src=v.dataset.src}
}
window.addEventListener('message',event=>{
 if(dialog.open&&event.source===$('#sample iframe').contentWindow&&event.data==='close-preview')dialog.close()
})

const walkthrough=$('#walkthrough')
if(walkthrough){
 const film=walkthrough.querySelector('video')
 if(location.hash==='#walkthrough')walkthrough.open=true
 const chapters=all('#walkthrough [data-jump]')
 function loadFilm(){
   if(film.hasAttribute('src'))return
   film.poster=film.dataset.poster
   // WebKit can reset caption preferences when it discovers the MP4 chapter track.
   const showCaptions=()=>{
     for(const track of film.textTracks){
       if(track.kind==='captions')track.mode=track.language===document.documentElement.lang?'showing':'disabled'
     }
   }
   film.addEventListener('loadedmetadata',showCaptions,{once:true})
   film.addEventListener('playing',()=>requestAnimationFrame(showCaptions),{once:true})
   film.src=film.dataset.src
   showCaptions()
 }
 walkthrough.ontoggle=()=>{
   if(!walkthrough.open){film.pause();return}
   loadFilm()
 }
 if(walkthrough.open)loadFilm()
 for(const button of chapters)button.onclick=()=>{
   loadFilm()
   film.currentTime=Number(button.dataset.jump)/1000
   film.play().catch(()=>film.focus())
   if(innerWidth<760)film.scrollIntoView({block:'center'})
 }
 film.ontimeupdate=()=>{
   const active=chapters.filter(btn=>Number(btn.dataset.jump)<=film.currentTime*1000).at(-1)
   for(const btn of chapters){
     if(btn===active)btn.setAttribute('aria-current','true')
     else btn.removeAttribute('aria-current')
   }
 }
 document.addEventListener('play',e=>{
   for(const v of all('video'))if(v!==e.target&&!v.paused)v.pause()
 },true)
}

$('#askAgain').onclick=()=>{
 $('input[name="mode"][value="ask"]').checked=true
 adjust()
 $('#showDesign').focus()
}

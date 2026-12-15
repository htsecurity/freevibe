const $ = s => document.querySelector(s)
const en = document.documentElement.lang === 'en'
const t = (es, english) => en ? english : es
const wave = $('#wave')
function draw() {
  const scale = Math.min(2, devicePixelRatio)
  const w = wave.clientWidth, h = wave.clientHeight
  wave.width = w * scale
  wave.height = h * scale
  const g = wave.getContext('2d')
  g.scale(scale, scale)
  let seed = 8148
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647
  for (const right of [false,true]) {
    g.save()
    if (right) {g.translate(w,0); g.scale(-1,1)}
    const end = w * .465
    const grad = g.createLinearGradient(0,0,end,0)
    grad.addColorStop(0,'#773dea')
    grad.addColorStop(.38,'#9b69f7')
    grad.addColorStop(.78,'#b495fc99')
    grad.addColorStop(1,'#be9eff00')
    g.fillStyle = grad
    for (let row=0; row<76; row++) {
      const v = row/75
      for (let i=-5; i<end; i+=4.2) {
        const u = i/end
        const base = right ? .42 : .48
        const y = h*(base+.18*Math.sin(u*7-1.35*v+(right?2.55:3.48))+.26*(v-.5)+.22*u+.09*Math.sin(u*10+v*3))
        const scatter = 0.6+Math.pow(Math.abs(v-.5)*2,4)*54
        const r = (.52+random()*.92)*(1-.4*u)
        g.globalAlpha = .21+random()*.63
        g.beginPath()
        g.arc(i+random()*.5,y+(random()-.5)*scatter,r,0,Math.PI*2)
        g.fill()
      }
    }
    g.restore()
  }
}
let timer
draw()
window.addEventListener('resize',()=>{clearTimeout(timer); timer=setTimeout(draw,120)})
const slots = [...document.querySelectorAll('.slots button:enabled')]
const confirmButton = $('#confirm')
const result = $('#result')
let selected, booked
function renderBooking() {
  for(const slot of slots) {
    slot.setAttribute('aria-pressed',String(selected===slot))
    slot.classList.toggle('mine',booked===slot)
    slot.querySelector('small').textContent = slot===booked ? t('Tu reserva','Yours') :
      slot===selected ? t('Seleccionada','Selected') : t('Libre','Available')
    slot.disabled = !!booked
  }
  const time = selected?.firstChild.textContent
  result.textContent = booked ? time+t(' · Reserva confirmada',' · Booked') :
    selected ? time+' – '+(Number(time.slice(0,2))+1)+':00' : t('Elige una hora libre','Pick an available time')
  confirmButton.disabled = !selected
  confirmButton.textContent = booked ? t('Deshacer','Undo') : t('Reservar','Book')
  $('.court').classList.toggle('success',!!booked)
}
slots.forEach(slot=>slot.onclick=()=>{if(!booked){selected = slot;renderBooking()}})
confirmButton.onclick=()=>{
  const was = booked
  if(booked){booked=null;selected=null}else booked=selected
  renderBooking()
  if(was){result.textContent=was.firstChild.textContent+t(' · Libre otra vez',' · Available again');was.focus()}
}
const demo = $('#demo')
const focusDemo = $('#focusDemo')
const zoom = $('#zoom')
function zoomIcon(close) {
  zoom.innerHTML='<svg aria-hidden="true"><use href="#'+(close?'close':'expand')+'"/></svg>'
  zoom.title = close ? t('Cerrar demo','Close demo') : t('Ampliar demo','Expand demo')
  zoom.setAttribute('aria-label',zoom.title)
}
zoom.onclick=()=>{
  if(focusDemo.open) return focusDemo.close()
  focusDemo.append(demo)
  focusDemo.showModal()
  zoomIcon(true)
  zoom.focus()
}
focusDemo.onclose=()=>{$('#demoSlot').append(demo);zoomIcon(false);zoom.focus({preventScroll:true})}
let toastTimer
for(const button of document.querySelectorAll('[data-copy]')) button.onclick=async()=>{
  const el=document.getElementById(button.dataset.copy)
  let copied = false
  try {await navigator.clipboard.writeText(el.textContent);copied=true}
  catch {
    const range=document.createRange()
    range.selectNodeContents(el)
    getSelection().removeAllRanges()
    getSelection().addRange(range)
    copied=document.execCommand('copy')
  }
  const toast=$('#toast')
  ;(document.querySelector('dialog[open]') || document.body).append(toast)
  toast.textContent=copied?t('Copiado','Copied'):t('Copia el texto seleccionado','Copy the selected text')
  clearTimeout(toastTimer)
  toastTimer=setTimeout(()=>toast.textContent='',2100)
}
const toggle=$('#toggle')
function menu(open){
  toggle.setAttribute('aria-expanded',String(open))
  $('#nav').classList.toggle('open',open)
}
toggle.onclick=()=>{
  const opening=toggle.getAttribute('aria-expanded')==='false'
  menu(opening)
  if(opening)$('#nav a').focus({preventScroll:true})
}
document.addEventListener('focusin',e=>{
  if(!e.target.closest('#nav,#toggle')) menu(false)
})
document.addEventListener('click',e=>{if(!toggle.contains(e.target))menu(false)})
document.addEventListener('keydown',e=>{if(e.key==='Escape' && $('#nav').classList.contains('open')){menu(false);toggle.focus()}})
const player=$('#player')
const film=$('#player video')
const chapter=$('#player .chapter')
const cut=$('#cut')
const save=$('#player .save')
const closeFilm=$('#player .close')
const portrait=matchMedia('(orientation:portrait) and (max-width:900px)')
const sourceFor=(edition,isPortrait)=>$('#edition-'+edition).dataset[isPortrait?'vertical':'horizontal']
let opener,loadingFilm=0
function captionLanguage(){
  return [...film.textTracks].find(x=>x.mode==='showing')?.language || ''
}
function activateTracks(language){
  for(const track of film.textTracks)track.mode=track.language===language?'showing':'disabled'
}
function chapterFor(seconds){
  const scene=[...chapter.options].filter(o=>Number(o.value)<=seconds*1000+12).at(-1)
  if(scene)chapter.value=scene.value
}
film.ontimeupdate=()=>{ if(document.activeElement!==chapter)chapterFor(film.currentTime) }
function jump(seconds,play=true){
  film.currentTime=seconds
  chapterFor(seconds)
  if(play)film.play().catch(()=>{if(player.open&&film.paused&&!film.error)film.focus({preventScroll:true})})
}
function selectFilm(edition,start=0,play=true,language=en?'en':''){
  const nonce=++loadingFilm
  const portraitMode=portrait.matches, metadata=$('#edition-'+edition)
  const src=sourceFor(edition,portraitMode)
  player.classList.toggle('vertical',portraitMode)
  cut.value=edition
  film.pause()
  film.onplaying=film.onloadedmetadata=null
  const template=metadata.content.cloneNode(true)
  film.replaceChildren(...template.querySelectorAll('track'))
  chapter.replaceChildren(...template.querySelectorAll('option'))
  save.setAttribute('href',src)
  save.setAttribute('download',src.split('/').pop())
  player.querySelector('.videoError').hidden=true
  film.onloadedmetadata=()=>{
    if(nonce!==loadingFilm)return
    if(start>0&&Math.abs(film.currentTime-start)>.4)film.currentTime=start
    activateTracks(language)
  }
  film.onplaying=()=>{
    film.onplaying=null
    requestAnimationFrame(()=>{if(nonce===loadingFilm)activateTracks(language)})
  }
  film.preload="auto"
  film.src=src
  activateTracks(language)
  jump(start,play)
}
film.onerror=()=>{if(player.open&&film.hasAttribute('src'))player.querySelector('.videoError').hidden=false}
chapter.onchange=()=>jump(Number(chapter.value)/1000)
cut.onchange=()=>{
  const seconds=film.currentTime
  const mapped=seconds<14.5?seconds:cut.value==='30'?(seconds<52.5?14.5:seconds-38):seconds+38
  selectFilm(cut.value,mapped,!film.paused,captionLanguage())
}
for(const button of document.querySelectorAll('[data-play]')){
  button.onclick=()=>{
    opener=button
    player.showModal()
    closeFilm.focus({preventScroll:true})
    selectFilm(button.dataset.cut||'68',Number(button.dataset.play)||0)
  }
}
portrait.addEventListener('change',()=>{
  if(player.open&&!document.fullscreenElement&&!film.webkitDisplayingFullscreen)
    selectFilm(cut.value,film.currentTime,!film.paused,captionLanguage())
})
closeFilm.onclick=()=>player.close()
player.onclose=()=>{
  ++loadingFilm
  film.onplaying=film.onloadedmetadata=null
  film.pause()
  film.preload='none'
  film.removeAttribute('src')
  film.replaceChildren()
  film.load()
  chapter.selectedIndex=0
  opener?.focus({preventScroll:true})
}
for(const dialog of [player, focusDemo]){
  dialog.addEventListener('click',e=>{
    if(e.target!==dialog)return
    const box=dialog.getBoundingClientRect()
    if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)dialog.close()
  })
}
const agent=/Windows Phone|iPhone|iPad|Android/.test(navigator.userAgent)?'mobile':navigator.userAgentData?.platform || navigator.platform
const touchMac=/Mac/i.test(agent)&&navigator.maxTouchPoints>1
const system=/Win/i.test(agent)?'win':/Mac/i.test(agent)&&!touchMac?'mac':null
if(system){
  const row=document.getElementById(system)
  $('#packages').prepend(row)
  $('#platform').textContent=system==='mac'?
    t('Parece que usas un Mac. En «Acerca de este Mac», comprueba que el chip sea Apple y no Intel.','You seem to be on a Mac. In “About This Mac”, check for an Apple chip instead of Intel.') :
    t('Parece que usas Windows. En Configuración → Sistema → Información, comprueba que el procesador sea x64.','You seem to be on Windows. In Settings → System → About, check for an x64 processor.')
}

// Keep keyboard navigation in reading order when the two panes stack.
const stacked=matchMedia('(max-width:800px)')
const exampleLink=$('.file'), exampleNote=$('.note')
function arrange(){
  const target=stacked.matches?$('.workspace'):$('.chat')
  target.append(exampleLink,exampleNote)
}
arrange()
stacked.addEventListener('change',arrange)


// Native lazy loading may prefetch several screens away, including the large screenshots.
const revealImage=img=>{
  img.src=img.dataset.src
  img.removeAttribute('data-src')
}
const images=document.querySelectorAll('img[data-src]')
if('IntersectionObserver' in window){
  const nearby=new IntersectionObserver(entries=>{
    for(const entry of entries)if(entry.isIntersecting){
      nearby.unobserve(entry.target)
      revealImage(entry.target)
    }
  },{rootMargin:'140px 0px'})
  for(const image of images)nearby.observe(image)
}else images.forEach(revealImage)

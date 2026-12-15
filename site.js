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
focusDemo.onclose=()=>{$('.intro').append(demo);zoomIcon(false);zoom.focus({preventScroll:true})}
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
const chapter=$('#player select')
const save=$('#player a')
const closeFilm=$('#player button')
const portrait=matchMedia('(orientation:portrait) and (max-width:900px)')
const captions=()=>{
  for(const track of film.textTracks){
    if(track.kind==='captions')track.mode=en&&track.language==='en'?'showing':'disabled'
  }
}
let opener,firstPlay=false
film.onloadedmetadata=captions
film.onplaying=()=>{
  if(firstPlay){firstPlay=false;requestAnimationFrame(captions)}
}
film.ontimeupdate=()=>{
  if(document.activeElement===chapter)return
  const scene=[...chapter.options].filter(o=>Number(o.value)<=film.currentTime*1000+5).at(-1)
  if(scene)chapter.value=scene.value
}
function jump(seconds){
  film.currentTime=seconds
  film.play().catch(()=>{if(player.open)film.focus()})
}
chapter.onchange=()=>jump(Number(chapter.value)/1000)
for(const button of document.querySelectorAll('[data-play]')){
  button.onclick=()=>{
    opener=button
    firstPlay=true
    const vertical=portrait.matches
    player.classList.toggle('vertical',vertical)
    const source=vertical?film.dataset.vertical:film.dataset.horizontal
    save.setAttribute('href',source)
    player.showModal()
    closeFilm.focus({preventScroll:true})
    if(film.getAttribute('src')!==source){
      film.src=source
      captions()
    }
    jump(Number(button.dataset.play)||0)
  }
}
closeFilm.onclick=()=>player.close()
player.onclose=()=>{
  film.pause()
  film.removeAttribute('src')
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

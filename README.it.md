<p align="right"><a href="https://github.com/htsecurity/freevibe/blob/main/README.md">English</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.es.md">Español</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.pt.md">Português</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.fr.md">Français</a> | <b>Italiano</b></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-dark.svg">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-light.svg" width="100%" alt="freevibe">
  </picture>
</p>

<h3 align="center">Apri una cartella e descrivi l’app che vuoi creare.</h3>
<p align="center">Lavora con Claude Code, Codex, Gemini tramite Google Antigravity o Grok Build. Controlla i file modificati e i test, poi scegli cosa conservare.</p>

<p align="center">
  <strong><a href="https://htsecurity.github.io/freevibe/en.html#descarga">Scarica per Mac o Windows</a></strong> · <a href="https://htsecurity.github.io/freevibe/en.html#historia">Guarda FreeVibe in azione</a> · <a href="https://htsecurity.github.io/freevibe/en.html#demo">Prova la demo</a> · <a href="https://htsecurity.github.io/freevibe/guide.html">Guida in inglese</a> · <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.7.2">v0.7.2</a>
</p>

<p align="center"><a href="https://htsecurity.github.io/freevibe/en.html#chat"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/chat-071.png" width="100%" alt="Lettura di file, test non riuscito e modifica di un file nella chat di FreeVibe."></a><br>
<sub><a href="https://htsecurity.github.io/freevibe/en.html#chat">Guarda la chat in azione</a> · Client simulato · 17 secondi · In spagnolo</sub></p>

<p align="center"><a href="#installare">Installare</a> | <a href="#partenza-rapida">Partenza</a> | <a href="#guarda-il-tutorial">Video</a> | <a href="#novità-della-v06">Novità</a> | <a href="#così-si-vede">Schermate</a> | <a href="#domande-frequenti">Domande frequenti</a></p>

## FreeVibe 0.7.2 · App desktop

**Arena** · Confronta da due a sei modelli e vota prima di vedere i nomi. Usa **Premium** per i modelli API di fascia alta. Con gli strumenti locali attivi puoi selezionare anche i modelli disponibili nelle tue sessioni di Claude Code e Codex. Puoi combinare le due fonti. Controlla la quota del piano e i costi delle API prima di iniziare.

Puoi creare una pagina di prenotazione offline senza account o aprire una cartella fidata e scegliere un agente. Gli abbonamenti compatibili usano la quota del piano. Le API possono avere costi separati.

**Novità** · Incolla immagini, cerca file con <code>@</code> e segui le azioni nella chat. Nelle impostazioni puoi scegliere la vista semplificata. Con le sessioni compatibili di Grok Build puoi inviare istruzioni durante il lavoro.

**[macOS · Apple Silicon](https://htsecurity.github.io/freevibe/en.html#mac)** &nbsp; · &nbsp; **[Windows · x64](https://htsecurity.github.io/freevibe/en.html#win)** &nbsp; · &nbsp; [SHA-256](https://htsecurity.github.io/freevibe/SHA256SUMS)

Il DMG Apple Silicon ha una firma ad hoc senza notarizzazione. Il programma di installazione Windows x64 non è firmato. Mantieni attive le protezioni di sistema.

<p align="center">⭐ <a href="https://github.com/htsecurity/freevibe">Metti una stella a freevibe su GitHub</a> se ti piace</p>

## Installare

**Terminale · Node.js 22 o successivo**

Installa questa versione direttamente da GitHub. Per l’app desktop puoi saltare questi comandi.

```bash
npm install -g https://github.com/htsecurity/freevibe/releases/download/v0.7.2/freevibe-0.7.2.tgz
```

> Le altre opzioni da terminale usano la versione pubblicata su npm, che può essere precedente.

**macOS e Linux:** incolla una riga. Non serve Node.js, né `sudo`, né una password.

```bash
curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh
```

**Windows, oppure hai già [Node.js 22 o più recente](https://nodejs.org):**

```bash
npm install -g freevibe
```

Poi apri un terminale nuovo e scrivi `freevibe`. Per provarlo senza installare, esegui `npx freevibe`.

<details>
<summary>Non hai mai usato un terminale?</summary>

1. Su un Mac, premi Cmd+Spazio, scrivi `Terminal` e premi Invio. Si apre una finestra dove puoi scrivere.
2. Copia la prima riga qui sopra (quella che inizia con `curl`), incollala in quella finestra e premi Invio.
3. Aspetta che dica che freevibe è installato. Apri una nuova finestra di Terminal, scrivi `freevibe` e premi Invio.

Se lo avvii con `npx freevibe`, npm può chiedere `Ok to proceed? (y)` la prima volta. Scrivi `y` e premi Invio.

</details>

<details>
<summary>Cosa fa l'installatore, come aggiornare e come disinstallare</summary>

- **Cosa fa.** Tutto finisce nella cartella `.freevibe` della tua cartella personale. Se il computer non ha Node.js 22 o più recente, l'installatore scarica quello ufficiale da nodejs.org (circa 50 MB, con la somma di controllo verificata) solo per freevibe. Un Node.js tuo non viene mai toccato.
- **Aggiornare.** Esegui di nuovo la stessa riga, oppure `npm install -g freevibe` di nuovo se l'hai installato con npm. freevibe ti avvisa quando esce una versione più nuova e ti dice quale delle due usare. Non si aggiorna mai da solo. Eseguire di nuovo la riga aggiorna anche il Node.js di freevibe quando è vecchio; se il download fallisce, resta il precedente e continua a funzionare.
- **Disinstallare dopo l'installatore.** Cancella `~/.freevibe/bin`, `~/.freevibe/pkg` e `~/.freevibe/runtime`, poi cancella la riga `# freevibe` e quella sotto nel file di avvio della tua shell (per esempio `~/.zshrc`).
- **Disinstallare dopo npm.** Esegui `npm uninstall -g freevibe`.
- Le tue impostazioni e le chiavi sono gli altri file di `~/.freevibe`. Cancella anche quella cartella solo se le vuoi via.

</details>

<p align="center">
  <a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg" width="100%" alt="Registrazione del terminale: freevibe si apre con il capibara a pixel, gli chiedi di correggere il totale di una fattura, legge il codice, esegue i test che falliscono, chiede prima di cambiare una riga e i test passano, tutto con un modello gratis"></a>
  <br><sub>Una sessione vera con un modello gratis di Kilo, senza account. Pause accorciate ×8. Tocca per aprirla grande.</sub>
</p>

> [!NOTE]
> **Anteprima v0.6.** I comandi che approvi girano sul tuo computer, salvo che tu usi il sandbox (Mac Apple silicon con Colima).

## Novità della v0.6

- **Un solo modello per tutto, di default.** La prima volta che apri una cartella, freevibe sceglie il miglior modello gratis pronto, lo usa per tutto il lavoro e ti dice quale nel benvenuto. `/model` lo cambia, e quello che scegli resta il modello di quel progetto.
- **Un nuovo `/model`.** Una sola schermata, una riga chiara per modello: quello attuale, i recenti, *Free and ready* e *On your computer*, poi *More models…* (tutti, con i prezzi in tempo reale), *Connect another provider…* e *Advanced…*. Ogni modello dice "free", "paid" o "local", una volta sola.
- **I tuoi modelli locali, e perché uno non si può usare.** `/model` elenca tutti i tuoi modelli Ollama con il nome completo, e quelli che non sanno usare gli strumenti o non entrano in memoria dicono perché. LM Studio, llama-server o qualsiasi server locale compatibile con OpenAI compaiono nella stessa lista.
- **Chiede prima di cambiare modello.** Se il modello è ancora occupato o continua a fallire dopo i tentativi, una scheda ti fa riprovare, scegliere un altro modello o usarne uno del tuo computer. Non cambia mai da solo. Con `-p` nomina il modello, spiega come cambiarlo ed esce con 1.
- **Tre modalità di base.** `/mode` mostra *Ask* (chiedi), *Edit without asking* (modifica senza chiedere) e *Plan only* (solo pianificare), e Maiusc+Tab passa solo per queste tre. *Auto*, *Full permissions* e la nuova *Accept all* sono in *More modes…*; le ultime due ti chiedono prima conferma.
- **Nuova modalità *Accept all*.** Solo sul tuo computer e solo per questa sessione, l'IA esegue senza chiedere qualsiasi comando che non sia rosso (installazioni, rete, `git commit`, script). Chiede ancora per quelli rossi, come `rm -rf`, `git push` o `sudo`, e i modelli a pagamento chiedono ancora prima. Si attiva con `/mode accept-all` o `freevibe --accept-all`, sempre dopo una scheda di avviso in rosso. È un dosso, non una barriera: per isolare davvero l'IA, usa il sandbox.
- **Dodici comandi di base e uno schermo più calmo.** La palette `/` e `/help` ne mostrano dodici; gli altri funzionano ancora se li scrivi e sono in `/help all`. `/settings` si apre con cinque impostazioni di base, e la barra di stato dice sempre `mode · model · /help`.
- **Model team, se lo vuoi.** I ruoli, le rotte automatiche e il passaggio al modello successivo quando uno si esaurisce ci sono ancora: attiva **Model team** in `/settings` → Advanced. Se avevi già un team su misura, resta attivo dopo l'aggiornamento e freevibe te lo dice una volta.
- **L'app web tiene il passo**, con lo stesso modello unico di default, la stessa impostazione Model team e la stessa lista di modelli locali.

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases">Note di ogni versione</a></p>

<details>
<summary>Novità della v0.4</summary>

- **Si installa con una riga.** Un [installatore](#installare) nuovo per macOS e Linux che non ha bisogno di Node.js. Se il tuo Node.js è troppo vecchio, freevibe lo dice con parole chiare e mostra la riga da incollare.
- **Parti dal compito.** `freevibe "add a contact form"` apre l'app e ci si mette. In uno script, `freevibe -p "compito" --trust` funziona anche in una cartella che freevibe non ha mai aperto.
- **Temi, e una modalità testo vera.** `/theme` passa da scuro a chiaro, ad alto contrasto e a senza colori. `freevibe --plain` è fatto per i lettori di schermo: niente viene ridisegnato e i menu sono elenchi numerati. Vedi la [guida all'accessibilità](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md).
- **I tuoi comandi e le tue regole.** Un file Markdown in `~/.freevibe/commands/` diventa un comando tuo, e `~/.freevibe/AGENTS.md` tiene le tue regole per ogni progetto. Vedi [Fai freevibe a modo tuo](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md).
- **`/settings` mostra cosa è impostato.** Ogni preferenza arriva con il suo valore attuale.
- **Menu che stanno nei terminali piccoli.** Un menu più alto della finestra scorre e dice quante righe restano nascoste.
- **Aiuti anche con `-p`.** Con **Model team** e con `/advisor` e `/subtasks` accesi, un giro `-p` può usarli (non con `--max-requests`, così quel tetto conta ogni richiesta). Una sessione che ha usato solo modelli gratis mostra 0,00 $ in `/stats`.
- **Una lingua per schermata.** Le schermate inglesi mostrano i nomi dei comandi in inglese e quelle spagnole in spagnolo. I nomi vecchi funzionano ancora. `freevibe help <comando>` spiega ogni opzione con esempi.
- **Un'app web più accessibile.** I lettori di schermo sentono "Working" e "Finished" una volta invece di un timer, riquadri e pulsanti hanno bordi visibili, e Impostazioni sta in un telefono da 320 px.
- **Un avviso quando esce una versione nuova.** freevibe te lo dice e mostra il comando per aggiornare. Per questo chiede a `registry.npmjs.org` qual è l'ultima versione, al massimo una volta al giorno, e non manda niente su di te. Spegnilo con `FREEVIBE_NO_UPDATE_CHECK=1`.

</details>

<details>
<summary>Novità della v0.3</summary>

<table>
<tr>
<td valign="top" width="50%"><b>L'agente nel browser</b><br><code>freevibe web</code> apre un'app locale: i tuoi progetti, le stesse schede di approvazione, e Modalità, Sforzo, Modello e dove gira, sempre in vista. Sta anche su un telefono.</td>
<td valign="top" width="50%"><b>Rivedi il sandbox prima che arrivi</b><br>Vedi cosa è cambiato nella copia isolata, file per file, prima che entri nel tuo progetto. I file che un hook git o una config possono eseguire arrivano segnalati e non spuntati.</td>
</tr>
<tr>
<td valign="top"><b>Scrivi solo <code>freevibe</code></b><br>Installalo con <code>npm install -g freevibe</code>. Se il terminale dice <i>command not found</i>, <code>npx freevibe doctor</code> ti dà la riga esatta da incollare.</td>
<td valign="top"><b>Le tue chiavi restano tue</b><br>L'app web ascolta solo su questo computer (127.0.0.1 e ::1) e tiene le chiavi sul tuo computer. Una chiave spezzata da caratteri invisibili o incollata a un'altra resta nascosta per intero nell'output dei comandi.</td>
</tr>
</table>

</details>

<details>
<summary>Novità della v0.2</summary>

<table>
<tr>
<td valign="top" width="50%"><b>Un agente di codice vero</b><br>Legge il tuo progetto, modifica file ed esegue comandi, ognuno dietro una scheda di approvazione. Modalità di permesso, da <i>solo piano</i> a <i>permessi completi</i>.</td>
<td valign="top" width="50%"><b>Ogni modello, con i prezzi di oggi</b><br><code>/model</code> mostra prima il tuo modello, quelli gratis che già funzionano e quelli del tuo computer; in <i>More models…</i> ci sono tutti, con i prezzi dal vivo. <code>/plan</code> ne sceglie uno per ruolo dentro il tuo budget e accende <b>Model team</b>.</td>
</tr>
<tr>
<td valign="top"><b>Modelli premium per meno</b><br>Cache dei prompt, una finestra di contesto misurata sul costo, e una pausa ogni 5 $ salvo che tu imposti <code>/maxcost</code>.</td>
<td valign="top"><b>Sicuro per default</b><br><code>web_fetch</code> chiede per sito, git chiede prima anche in modalità Full, e <code>/sandbox</code> fa girare l'agente in una VM lontano dai tuoi file.</td>
</tr>
</table>

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">Note complete della versione</a></p>

</details>

## Perché freevibe

<table>
<tr>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/free.svg" width="48" height="48" alt=""><br><b>Gratis dal primo minuto</b><br>I modelli gratis di Kilo rispondono senza account e senza chiave.</td>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/fallback.svg" width="48" height="48" alt=""><br><b>Un modello, e decidi tu</b><br>Un solo modello fa tutto. Se si esaurisce, freevibe te lo dice e scegli: aspettare, un altro modello o uno del tuo computer.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/asks.svg" width="48" height="48" alt=""><br><b>Chiede prima di agire</b><br>Le modifiche ai file e i comandi aspettano il tuo OK, salvo che tu scelga una modalità più veloce.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/cap.svg" width="48" height="48" alt=""><br><b>Una spesa che puoi limitare</b><br><code>/maxcost 20</code> si ferma prima di 20 $. I modelli gratis non contano.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/private.svg" width="48" height="48" alt=""><br><b>Privato quando ti serve</b><br>Tieni le chiamate al modello sul tuo computer con Ollama.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/editor.svg" width="48" height="48" alt=""><br><b>Anche nel tuo editor</b><br>Un indirizzo locale per VS Code, Cline, Continue, Aider, OpenCode e altri.</td>
</tr>
</table>

### Da solo, o con freevibe

| | Da solo | Con freevibe |
| --- | --- | --- |
| Account | Un sito e un'app per fornitore | Un programma. `/connect` ti dà il link di ogni pagina delle chiavi e controlla la chiave |
| Un limite gratis si esaurisce | Cambi a mano | Ti avvisa e scegli un altro modello; con **Model team** risponde il successivo |
| Quale IA ha risposto | Dipende dall'app | Si vede su ogni risposta |
| Spesa | Una dashboard per fornitore | Tetto `/maxcost` e `/stats` per modello |
| Codice privato | Dipende da te | `/local` con Ollama |
| Il tuo editor | Configuri ogni strumento | `freevibe configure` |


## Guarda il tutorial

<a href="https://youtu.be/vQvg_Nw3i9c">
  <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/arena-card-en.webp" width="100%" alt="Miniatura YouTube dello spot di freevibe arena (1:19, in inglese): quattro IA, un compito, chi vince? Apre il video su YouTube.">
</a>

<sub>Lo spot di freevibe arena, 1:19, audio acceso, in inglese: quattro modelli di IA ricevono lo stesso compito, vedi in diretta quanto costa ciascuno e un giudice IA legge il codice e sceglie il migliore. MP4 a qualità piena sulla <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.5.0">pagina&nbsp;della&nbsp;v0.5.0</a> · <a href="https://youtu.be/Yo1Mlb0lBrk">versione&nbsp;spagnola</a> · <a href="https://youtu.be/1zPMbdu6cRk">promo&nbsp;della&nbsp;v0.3</a></sub>

https://github.com/user-attachments/assets/823e9dc4-e649-4e4f-8a15-68e099f1527d

<sub>Questa clip dura 1:00, audio acceso.</sub>

<a href="https://youtu.be/KeApv_OvuEQ">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-dark-en.png">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-light-en.png" width="100%" alt="Miniatura YouTube del tutorial completo di freevibe (3:58, 7 capitoli, voce inglese). Apre il video su YouTube.">
  </picture>
</a>

<sub>Capitoli: <a href="https://youtu.be/KeApv_OvuEQ?t=15">0:15&nbsp;Installare</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=43">0:43&nbsp;La&nbsp;tua&nbsp;prima&nbsp;app</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=102">1:42&nbsp;Scegli&nbsp;l'IA</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=141">2:21&nbsp;Lavora&nbsp;in&nbsp;sicurezza</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=167">2:47&nbsp;Costo</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=182">3:02&nbsp;Nel&nbsp;browser</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=208">3:28&nbsp;Nel&nbsp;tuo&nbsp;editor</a> · <a href="https://youtu.be/wOt-kT0huo8">Versione&nbsp;spagnola</a> · MP4 sulla <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">pagina&nbsp;della&nbsp;v0.2.0</a></sub>

<sub>Esempio vero: <a href="https://youtu.be/6awlkdtrnnU">installare AbueloOS chiedendolo a freevibe</a>, in spagnolo, fatto con freevibe 0.3.0 · <a href="https://youtube.com/shorts/R6EomOn8PAM">Short</a> · <a href="https://github.com/htsecurity/movil-abuelos#instalar-abueloos-gratis-pidi%C3%A9ndoselo-a-una-ia">guida passo passo</a></sub>

## Partenza rapida

[Installa freevibe](#installare) prima. Ci vuole una riga.

Nuovo del terminale? Il [tutorial di 4 minuti](#guarda-il-tutorial) mostra ogni passo, dall'installazione alla tua prima app.

1. Apri un terminale nella cartella del tuo progetto ed esegui:
   ```bash
   freevibe
   ```
2. La prima volta, scegli la lingua e lascia che freevibe lavori in questa cartella.
3. Scrivi quello che vuoi con le tue parole, per esempio `add a contact form`. Puoi anche dare il compito all'avvio: `freevibe "add a contact form"`.
4. Per altre IA gratis, scrivi `/connect`. freevibe ti dà il link della pagina della chiave, controlla la chiave che incolli e la salva.

I modelli gratis possono rispondere in pochi secondi o metterci un minuto o due quando sono occupati (nelle mie prove una risposta ha impiegato 112 secondi). Premi Esc per fermare, o scrivi `/model` per sceglierne un altro.

> [!WARNING]
> I modelli gratis di Kilo possono tenere e usare quello che invii. Per codice privato, vedi [Privacy e il sandbox](#privacy-e-il-sandbox).

### Se qualcosa va storto

`npx freevibe` esegue freevibe senza installarlo, quindi dopo `freevibe` da solo non è ancora un comando. [Installalo](#installare) una volta e lo diventa.

- `command not found: npx` (o `npm`)? Il tuo computer non ha Node.js. Usa l'installatore da una riga: porta il suo.
- Dice <i>freevibe needs Node.js 22 or newer</i>? Incolla la riga dell'installatore che mostra. freevibe ha la sua copia e il tuo Node.js resta com'è.
- `command not found` quando scrivi `freevibe` subito dopo l'installazione? Apri una finestra nuova del terminale. Se fallisce ancora, esegui `~/.freevibe/bin/freevibe doctor` (dopo l'installatore) o `npx freevibe doctor` (dopo npm): ti dà la riga esatta da incollare per il tuo terminale.
- `permission denied` quando scrivi `freevibe`, o l'avevi installato prima con `npm install -g github:…`? Esegui di nuovo `npm install -g freevibe`.
- `EACCES` (permesso negato) mentre installi con npm? Non usare `sudo`. Usa l'installatore da una riga, che installa nella tua cartella personale, o segui la guida npm per [installare i pacchetti globali nella tua cartella personale](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

<details>
<summary>Tenere le chiamate al modello sul tuo computer (Ollama)</summary>

Installa [Ollama](https://ollama.com) e apri `/model`: in **On your computer** ci sono tutti i tuoi modelli, e quelli che freevibe non può usare dicono perché (per esempio, non sa usare gli strumenti o non entra in memoria). `/local` porta dritto a quella lista. Scegline uno, poi `/privacy` → **Use Ollama only**. La ricerca web e le pagine web usano ancora internet.

LM Studio, llama-server o qualsiasi server locale compatibile con OpenAI si collega con `/connect` → See all… → Custom API → Local server, e i suoi modelli compaiono nella stessa lista.

</details>

## App web

Lo stesso agente nel browser: i tuoi progetti, le schede di approvazione, e Modalità, Sforzo, Modello e dove gira, sempre in vista. Ascolta solo su questo computer (127.0.0.1 e ::1), e le tue chiavi restano sul tuo computer.

```bash
npx freevibe web
```

**Prova Guardian in locale**

Da questa copia del progetto avvia `node bin/freevibe.cjs web` e apri **Guardian**. Cosa succede a un ordine di 50 € se la spedizione è gratuita solo sopra i 50 €? Incolla una patch o osserva la cartella in cui lavora il tuo agente. I controlli locali funzionano senza chiavi. Confronta due modifiche alla cieca oppure apri **Team** per seguire più progetti.

Con **Connect two agents**, Codex scrive e Claude Code controlla le modifiche salvate, o viceversa. Puoi autorizzare 1, 3 o 5 tentativi in 30 minuti. Il controllo automatico condivide i percorsi e le righe modificate. Per confrontare due soluzioni, entrambi ricevono il file scelto dopo una conferma separata. Le richieste possono comportare costi. La guida in spagnolo è nel file `docs/guardian.md` del repository.

**My accounts.** Usa il tuo accesso a ChatGPT in Codex o a Claude in Claude Code. Chiedi un’app HTML, una revisione o una modifica a un file del progetto. La chat diretta usa la quota del tuo piano, blocca gli accessi API e non inoltra le richieste a OpenRouter.

**Usage.** Confronta i limiti di sessione e settimanali, i tempi di rinnovo e il costo stimato delle risposte registrate in Freevibe. Un trattino indica un dato mancante. Prova l’esempio senza collegare un account.

**Crea un’app gratis.** Apri **Create app** in questa versione e scegli una ruota, la divisione di un conto o un timer. Puoi provare l’app, scaricarla come file HTML e modificarla con **Open my HTML**. I modelli locali funzionano senza chiavi API.

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" width="100%" alt="L'app web di freevibe: un progetto aperto, con modalità, modello, sforzo e dove gira sopra la casella del compito"></a></p>

## Così si vede

<table>
<tr><th width="50%">Avvio</th><th width="50%">Scegli il modello in una sola schermata</th></tr>
<tr><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg" alt="La scheda di benvenuto con il capibara a pixel, la cartella, il modello gratis e la modalità"></a></td><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg" alt="Il selettore /model: il modello attuale, i modelli gratis pronti, More models… e Connect another provider…"></a></td></tr>
<tr><th>Questa sessione è isolata? <code>/security</code></th><th>L'app web</th></tr>
<tr><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg" alt="La scheda /security: modalità host, cosa può uscire dal computer e come usare il sandbox"></a></td><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" alt="L'app web di freevibe con un progetto aperto"></a></td></tr>
</table>

## Modelli gratis, e cosa succede quando uno si esaurisce

freevibe parte dal miglior modello gratis pronto e lo usa per tutto: il benvenuto ti dice quale e `/model` lo cambia. Se arriva al limite o fallisce, freevibe riprova e, se ancora non risponde, te lo dice in una scheda: riprovare, scegliere un altro modello o usarne uno del tuo computer. Non cambia mai modello senza chiedertelo. Quello che scegli resta il modello di questo progetto.

Se preferisci che cambi da solo, accendi **Model team** in `/settings` → Advanced (o `/settings team on`). Allora ogni ruolo può usare un altro modello e, quando uno riposa dopo il suo limite, risponde il successivo in coda; freevibe chiede prima di passare a un modello a pagamento.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-light.png" width="640" alt="Con Model team, una scala di modelli gratis: il primo riposa dopo un limite, così risponde il successivo e la risposta dice quale fornitore era"></picture></p>

10 fonti gratis, controllate sulle pagine ufficiali di ogni fornitore (verificato il 2026-12-04):

| Fornitore | Chiave | Carta | Si allena su quello che invii (piano gratis) |
| --- | --- | --- | --- |
| **Gemini** | [chiave gratis](https://aistudio.google.com/apikey) | no | sì |
| **NVIDIA** | [chiave gratis](https://build.nvidia.com) | no | sì |
| **Groq** | [chiave gratis](https://console.groq.com/keys) | no | sconosciuto |
| **Kilo** | non serve | no | sì |
| **OpenRouter** | [chiave gratis](https://openrouter.ai/settings/keys) | no | puoi rifiutare |
| **Cloudflare** | [chiave gratis](https://dash.cloudflare.com/profile/api-tokens) | no | no |
| **Z.ai** | [chiave gratis](https://z.ai/manage-apikey/apikey-list) | sconosciuto | sconosciuto |
| **Cohere** | [chiave gratis](https://dashboard.cohere.com/api-keys) | no | sconosciuto |
| **Requesty** | [chiave gratis](https://app.requesty.ai) | sconosciuto | sì |
| **Ollama** | sul tuo computer | no | no |

Con una chiave [OpenRouter](https://openrouter.ai), una chiave raggiunge anche modelli a pagamento come Claude, GPT e Gemini, con prezzi dal vivo. Qualsiasi altro server compatibile con OpenAI si collega con `/connect` → API personalizzata.

## Usalo dal tuo editor

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-light.png" width="640" alt="Editor e agenti di codice si collegano a un indirizzo locale, 127.0.0.1:4141, che instrada ogni richiesta verso fornitori di IA gratis o il tuo Ollama"></picture></p>

freevibe può anche girare in background come gateway locale: un indirizzo sul tuo computer per qualsiasi app che parli l'API OpenAI, con le stesse IA gratis e lo stesso passaggio quando un limite si esaurisce.

```bash
freevibe start
freevibe configure
```

`freevibe configure` prepara 15 strumenti: OpenCode, GitHub Copilot CLI, Pi coding agent, Qwen Code, Crush, Aider, goose, Hermes Agent, Mistral Vibe CLI, OpenAI Codex CLI, VS Code + GitHub Copilot Free, Zed, Kilo Code, Cline e Continue. `freevibe web` apre l'app web nel browser.

<details>
<summary>Impostazioni per qualsiasi altra app</summary>

| Impostazione | Valore |
| --- | --- |
| Base URL | `http://127.0.0.1:4141/v1` |
| API key | la tua chiave locale: `freevibe token` |
| Model | `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` o `freevibe/local` |

| Modello | Per | Prova, in ordine |
| --- | --- | --- |
| `freevibe/coder` | Prima i migliori modelli gratis per il codice, poi il fornitore gratis successivo quando uno si esaurisce. Usalo per agenti e chat. | Gemini, NVIDIA, Groq, OpenRouter, Kilo e altri |
| `freevibe/fast` | Risposte rapide e completamento: modelli gratis piccoli e veloci. | Groq, Gemini, Cloudflare, NVIDIA, OpenRouter e altri |
| `freevibe/reasoning` | Problemi difficili, pianificazione e debug: modelli grandi che pensano prima di rispondere. Più lenti. | NVIDIA, Gemini, Groq, OpenRouter, Kilo e altri |
| `freevibe/local` | Solo il tuo computer (Ollama). Le chiamate al modello restano lì, senza limiti. | Ollama |

</details>

<details>
<summary>Come decide</summary>

1. Risolve il nome del modello in una catena di candidati, saltando i fornitori senza chiave o che hai spento.
2. Salta i candidati che riposano dopo un errore recente.
3. Su un limite di richieste, un errore di quota, una chiave morta, un timeout o una connessione caduta, mette da parte quel modello (o tutto il fornitore, quando il limite è condiviso) e prova il successivo.
4. Cambia solo prima che il primo byte arrivi al tuo strumento, così una risposta in streaming non mescola mai due modelli. Ogni risposta dice chi ha risposto nelle intestazioni `x-freevibe-provider` e `x-freevibe-model`.
5. Se ogni candidato è al limite, il tuo strumento riceve un 429 normale con `Retry-After`.

</details>

## Privacy e il sandbox

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-dark-en.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-light-en.png" width="640" alt="Cosa resta sul tuo computer, cosa gira nella VM del sandbox e quali IA cloud possono allenarsi su quello che invii"></picture></p>

<sub>Punti: pieno = si allena su quello che invii, mezzo = puoi rifiutare, anello = non si allena, ? = non confermato.</sub>

- I file `.env`, le chiavi e `.git` sono protetti dagli strumenti sui file. **Un comando che approvi gira con il tuo account e non è isolato**: per quello c'è il sandbox.
- Le chiavi vivono in `~/.freevibe/keys.env` (0600). Il gateway ascolta solo su questo computer (`127.0.0.1` e `::1`).
- `/privacy` mostra cosa fa ogni fornitore con i tuoi dati e come rifiutare.
- Al primo utilizzo interattivo riuscito, Freevibe ti chiede una sola volta una stella su GitHub. L’app web e il terminale condividono un indicatore locale in `~/.freevibe/star-prompt.json`. Nessuna telemetria. Per disattivare l’invito usa `FREEVIBE_NO_STAR_PROMPT=1`. La guida, la CI, le pipeline e `-p` non mostrano l’invito.

```bash
freevibe -p "Fix the build error and verify the result" --sandbox
```

> [!TIP]
> `/sandbox diff` mostra cosa è cambiato nella copia. `/sandbox apply` lo riporta nel tuo progetto.

## Sapere quanto spendi

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg" width="100%" alt="La scheda del piano d'uso con un modello per ruolo e il costo previsto, sopra la barra del budget e il dettaglio per modello di /stats"></a></p>

`/plan all afternoon, best results, under $20` sceglie un modello per ogni ruolo e, quando lo applichi, mette il tetto e accende **Model team**. `/maxcost 20` è un tetto duro. `/stats` mostra costo, token e velocità per modello.

## Comandi

<details><summary>Dentro l'app (i nomi inglesi e spagnoli funzionano entrambi)</summary>

| Inglese | Spagnolo | Cosa fa |
| --- | --- | --- |
| `/connect` | `/conectar` | Collegare un fornitore di IA: gratis, a pagamento o il tuo server |
| `/model` | `/modelo` | Scegliere quale IA risponde: gratis, a pagamento o sul tuo computer |
| `/plan` | `/plan-uso` | Piano IA su misura per il tuo stile e il budget (es. /plan best quality < $20) |
| `/roles` | `/roles` | Assegnare modelli per ruolo (architetto, programmatore, consulente, sottocompiti) |
| `/maxcost` | `/presupuesto` | Limite di spesa in dollari: l'IA a pagamento si ferma quando lo raggiunge |
| `/stats` | `/estadisticas` | Cosa ha usato questa sessione: costo, token, velocità e risparmio |
| `/usage` | `/uso` | Quote, limiti e orari di reset per fornitore |
| `/mode` | `/modo` | Modalità di permesso: Chiedi, Modifica senza chiedere o Solo pianificare (Maiusc+Tab); il resto in More modes… |
| `/continue` | `/continuar` | Continuare l'ultima sessione di questo progetto |
| `/undo` | `/deshacer` | Ripristinare i file modificati nell'ultimo turno |
| `/security` | `/seguridad` | Questa sessione è isolata? Cosa può uscire dal computer |
| `/privacy` | `/privacidad` | Cosa fa ogni fornitore con i tuoi dati, e come rifiutare |
| `/local` | `/local` | Usare un modello Ollama privato sul tuo computer |
| `/sandbox` | `/sandbox` | Far girare l'IA in una scatola sicura: lavora su una copia, lontano dai tuoi file |
| `/theme` | `/tema` | Colori: scuro, chiaro, alto contrasto o nessuno |
| `/settings` | `/ajustes` | Modello, modalità, lingua, colori, tetto di spesa e Advanced |
| `/help` | `/ayuda` | Mostrare i comandi (/help <cmd> per il dettaglio) |

Scrivi `/` per vederli tutti, e `/help all` per l'elenco completo. Premi Invio per mettere un messaggio in coda mentre l'IA risponde, Esc per interrompere.

</details>

<details><summary>Dalla tua shell</summary>

| Comando | Cosa fa |
| --- | --- |
| `freevibe app` | Apre l'app da terminale |
| `freevibe setup` | Imposta passo passo i fornitori di IA gratis |
| `freevibe connect` | Collega qualsiasi API di IA (Anthropic, OpenAI, Gemini, Groq, personalizzata...) |
| `freevibe web` | Apre il pannello web nel browser |
| `freevibe guardian` | Segnala le modifiche inattese nella cartella corrente |
| `freevibe guardian --diff` | Controlla una patch dallo standard input senza eseguirne il codice |
| `freevibe challenge FV-001` | Leggi una sfida Arena senza avviare alcun modello |
| `freevibe start` | Avvia il gateway in background |
| `freevibe stop` | Ferma il gateway in background |
| `freevibe status` | Mostra quali fornitori gratis sono pronti e l'uso di oggi |
| `freevibe serve` | Fa girare il gateway locale in questo terminale (Ctrl+C lo ferma) |
| `freevibe configure` | Scrive la config di un IDE o di un agente di codice |
| `freevibe ide` | Prepara VS Code o VSCodium con IA gratis |
| `freevibe keys` | Elenca, aggiunge o toglie chiavi dei fornitori |
| `freevibe test` | Controlla che ogni chiave salvata funzioni |
| `freevibe models` | Elenca i modelli gratis che puoi usare adesso |
| `freevibe tools` | Sfoglia il catalogo di strumenti gratis |
| `freevibe doctor` | Controlla che il tuo computer sia pronto per il vibecoding |
| `freevibe token` | Stampa l'URL di base e la chiave API per qualsiasi strumento compatibile con OpenAI |
| `freevibe update` | Scarica il catalogo gratis più recente (l'elenco dei modelli gratis, non l'app) |

`freevibe` da solo apre l'app, e `freevibe "compito"` la apre e parte da quel compito. `-c` continua l'ultima sessione e `-p "compito"` esegue un compito senza l'interfaccia. La prima volta che usi `-p` in una cartella, aggiungi `--trust`: è come rispondere sì alla domanda di fiducia nell'app. `freevibe help <comando>` spiega ogni opzione e dà esempi. Ogni comando parla inglese e spagnolo (`--lang en|es`). Per `freevibe web`, `--lang` apre anche il pannello in quella lingua, solo per quell'avvio; la lingua salvata nel pannello (Settings, General, Language) non cambia.

`freevibe arena "compito"` dà lo stesso compito a più modelli insieme (fino a 6 con `--models`). Senza `--models`, ne sceglie fino a 3 di fornitori diversi, prima i gratuiti, e almeno 2 quando 2 gratuiti possono gareggiare (non aggiunge mai un modello a pagamento per arrivare a 2, né un modello locale); se ne può gareggiare uno solo, fa correre quello e ti dice come aggiungerne altri (`freevibe setup` o `--models`). Ognuno lavora nella sua copia della cartella, in `~/freevibe-arena`, quindi il tuo progetto non cambia mai. In un terminale, una cartella che freevibe non ha mai aperto riceve prima una domanda di fiducia (No per impostazione predefinita); in una pipe, in CI o con `--json`, aggiungi `--trust`. Un pannello dal vivo mostra il costo, i token e cosa fa ogni modello, e alla fine i risultati sono affiancati. I modelli a pagamento chiedono prima di partire e `--max-cost` (1 $ predefinito) limita tutta la gara. `freevibe arena judge <gara> [modello]` chiede a un modello di IA di leggere il codice di ogni risultato senza sapere da quale modello viene e di scegliere il migliore; `--max-cost` (0,25 $ predefinito) lo limita. `freevibe arena vote` sceglie un vincitore per la tua classifica (`freevibe arena history`). L'app web ha la stessa gara nella sua pagina Arena.

</details>

## Domande frequenti

<details><summary>È davvero gratis?</summary>

I modelli gratis di Kilo rispondono senza account e senza chiave. Gemini, NVIDIA, Groq, OpenRouter, Cloudflare, Cohere, Z.ai e Requesty danno chiavi gratis, quasi tutte senza carta (vedi la tabella sopra). `/usage` mostra il limite di ogni fornitore e quando si azzera. I modelli a pagamento si usano solo se li scegli tu, e `/maxcost` mette un tetto alla spesa.

</details>

<details><summary>Che succede al mio codice?</summary>

Va all'IA che risponde. Alcuni piani gratis tengono e usano quello che invii (Gemini, NVIDIA, Kilo e Requesty lo dicono); Cloudflare dice di no; OpenRouter ti lascia rifiutare. `/privacy` mostra ognuno. I file `.env`, le chiavi e `.git` sono protetti dagli strumenti sui file, ma un comando che approvi non è isolato: usa il sandbox. Per tenere le chiamate al modello sul tuo computer, usa `/local` con Ollama.

</details>

<details><summary>Funziona su Windows e Linux?</summary>

macOS, Linux e Windows: sì. La CI esegue l'intera suite di test su tutti e tre con Node 22 e 24 a ogni modifica, e la main attuale passa. Il supporto Windows è il più recente, quindi se qualcosa lì non va, apri una issue. L'installatore da una riga è per macOS e Linux; su Windows si installa con npm. Il sandbox ha bisogno di un Mac Apple silicon con Colima.

</details>

<details><summary>Claude Code o Cursor possono usarlo?</summary>

Claude Code, Grok Build (prima Cursor), Devin Desktop (prima Windsurf), Kiro e Antigravity non possono puntare l'agente integrato a un indirizzo compatibile con OpenAI tuo. In quelli basati su VS Code puoi comunque installare un'estensione di IA gratis con `freevibe ide`.

</details>

<details><summary>Posso usare la mia API?</summary>

Scrivi `/connect` e scegli un'API personalizzata: inserisci qualsiasi indirizzo compatibile con OpenAI o Anthropic.

</details>

<details><summary>freevibe fa parte di Kilo, OpenRouter o Google?</summary>

No. freevibe è indipendente. Usa l'API ufficiale di ogni fornitore con una chiave per fornitore, e non ruota mai account né riusa gli accessi di altre app.

</details>

<details><summary>Come lo fermo o lo tolgo?</summary>

`freevibe stop` ferma il gateway in background. `npm uninstall -g freevibe` toglie un'installazione npm. Se hai usato l'installatore da una riga, cancella `~/.freevibe/bin`, `~/.freevibe/pkg` e `~/.freevibe/runtime`, e la riga `# freevibe` e quella sotto nel file di avvio della tua shell (per esempio `~/.zshrc`). Le tue impostazioni e le chiavi stanno in `~/.freevibe`.

</details>

## Altro

[Catalogo](https://github.com/htsecurity/freevibe/blob/main/docs/catalog.md) | [Buone pratiche](https://github.com/htsecurity/freevibe/blob/main/docs/best-practices.md) | [Guida per principianti](https://github.com/htsecurity/freevibe/blob/main/docs/beginners-guide.md) | [Accessibilità](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md) | [Fai freevibe a modo tuo](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md) | [Eseguire e sviluppare](https://github.com/htsecurity/freevibe/blob/main/RUN.md) | [Contribuire](https://github.com/htsecurity/freevibe/blob/main/CONTRIBUTING.md) | [Sicurezza](https://github.com/htsecurity/freevibe/blob/main/SECURITY.md)

## Sostieni il progetto

freevibe è gratis e lo faccio da solo. Se ti ha risparmiato un abbonamento, [lascia una stella](https://github.com/htsecurity/freevibe) così lo trova più gente. I bug e le idee vanno nelle [Discussioni](https://github.com/htsecurity/freevibe/discussions).

MIT © htsecurity
<p align="right"><a href="https://github.com/htsecurity/freevibe/blob/main/README.md">English</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.es.md">Español</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.pt.md">Português</a> | <b>Français</b> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.it.md">Italiano</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-dark.svg">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-light.svg" width="100%" alt="freevibe">
  </picture>
</p>

<h3 align="center">Ouvrez un dossier et décrivez l’application que vous imaginez.</h3>
<p align="center">Utilisez Claude Code, Codex, Gemini via Google Antigravity ou Grok Build. Suivez les fichiers modifiés et les tests, puis choisissez les changements à garder.</p>

<p align="center">
  <strong><a href="https://htsecurity.github.io/freevibe/en.html#descarga">Télécharger pour Mac ou Windows</a></strong> · <a href="https://htsecurity.github.io/freevibe/en.html#historia">Voir FreeVibe en vidéo</a> · <a href="https://htsecurity.github.io/freevibe/en.html#demo">Essayer la démo</a> · <a href="https://htsecurity.github.io/freevibe/guide.html">Guide en anglais</a> · <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.7.2">v0.7.2</a>
</p>

<p align="center"><a href="https://htsecurity.github.io/freevibe/en.html#chat"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/chat-071.png" width="100%" alt="Lecture des fichiers, échec d’un test et correction dans le chat de FreeVibe."></a><br>
<sub><a href="https://htsecurity.github.io/freevibe/en.html#chat">Voir le chat en action</a> · Client simulé · 17 secondes · En espagnol</sub></p>

<p align="center"><a href="#installer">Installer</a> | <a href="#démarrage-rapide">Démarrage</a> | <a href="#regarder-le-tutoriel">Vidéo</a> | <a href="#nouveautés-de-la-v06">Nouveautés</a> | <a href="#captures">Captures</a> | <a href="#questions-fréquentes">Questions fréquentes</a></p>

## FreeVibe 0.7.2 · Application de bureau

**Arena** · Comparez de deux à six modèles et votez avant de voir leurs noms. Filtrez les API haut de gamme avec **Premium**. Si les outils locaux sont activés, vous pouvez aussi choisir des modèles de vos sessions Claude Code et Codex. Vous pouvez combiner les deux sources. Vérifiez le quota de votre abonnement et le coût des API avant de commencer.

Créez une page de réservation hors ligne avec les modèles sans compte, ou ouvrez un dossier de confiance pour travailler avec un agent. Les abonnements compatibles utilisent votre quota. Les API peuvent entraîner des frais.

**Nouveautés** · Collez des captures, recherchez des fichiers avec <code>@</code> et suivez le travail dans le chat. Le mode simplifié reste disponible dans les réglages. Grok Build permet de transmettre une consigne en cours de tâche si la session le permet.

**[macOS · Apple Silicon](https://htsecurity.github.io/freevibe/en.html#mac)** &nbsp; · &nbsp; **[Windows · x64](https://htsecurity.github.io/freevibe/en.html#win)** &nbsp; · &nbsp; [SHA-256](https://htsecurity.github.io/freevibe/SHA256SUMS)

Le DMG Apple Silicon possède une signature ad hoc sans notarisation. L’EXE Windows x64 est sans signature. Conservez les protections du système.

<p align="center">⭐ <a href="https://github.com/htsecurity/freevibe">Mets une étoile à freevibe sur GitHub</a> si ça te plaît</p>

## Installer

**Terminal · Node.js 22 ou plus**

Installez cette version depuis GitHub. Ces commandes sont facultatives pour l’application de bureau.

```bash
npm install -g https://github.com/htsecurity/freevibe/releases/download/v0.7.2/freevibe-0.7.2.tgz
```

> Les autres options du terminal installent la version publiée sur npm, parfois plus ancienne.

**macOS et Linux :** colle une ligne. Pas besoin de Node.js, ni de `sudo`, ni de mot de passe.

```bash
curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh
```

**Windows, ou tu as déjà [Node.js 22 ou plus récent](https://nodejs.org) :**

```bash
npm install -g freevibe
```

Ensuite ouvre un nouveau terminal et tape `freevibe`. Pour l'essayer sans l'installer, lance `npx freevibe`.

<details>
<summary>Tu n'as jamais utilisé un terminal ?</summary>

1. Sur un Mac, appuie sur Cmd+Espace, tape `Terminal` et appuie sur Entrée. Une fenêtre s'ouvre, où tu peux taper.
2. Copie la première ligne ci-dessus (celle qui commence par `curl`), colle-la dans cette fenêtre et appuie sur Entrée.
3. Attends qu'il dise que freevibe est installé. Ouvre une nouvelle fenêtre de Terminal, tape `freevibe` et appuie sur Entrée.

Si tu le lances avec `npx freevibe`, npm peut demander `Ok to proceed? (y)` la première fois. Tape `y` et appuie sur Entrée.

</details>

<details>
<summary>Ce que fait l'installateur, comment mettre à jour et comment désinstaller</summary>

- **Ce qu'il fait.** Tout va dans le dossier `.freevibe` de ton dossier personnel. Si ton ordinateur n'a pas Node.js 22 ou plus récent, l'installateur télécharge l'officiel depuis nodejs.org (environ 50 Mo, somme de contrôle vérifiée) pour freevibe seulement. Un Node.js à toi n'est jamais modifié.
- **Mettre à jour.** Relance la même ligne, ou `npm install -g freevibe` encore une fois si tu l'as installé avec npm. freevibe te dit quand une version plus récente sort et laquelle des deux utiliser. Il ne se met jamais à jour tout seul. Relancer la ligne met aussi à jour le Node.js propre à freevibe quand il est trop vieux ; si le téléchargement échoue, l'ancien reste et continue de marcher.
- **Désinstaller après l'installateur.** Supprime `~/.freevibe/bin`, `~/.freevibe/pkg` et `~/.freevibe/runtime`, puis supprime la ligne `# freevibe` et celle en dessous dans le fichier de démarrage de ton shell (par exemple `~/.zshrc`).
- **Désinstaller après npm.** Lance `npm uninstall -g freevibe`.
- Tes réglages et tes clés sont les autres fichiers de `~/.freevibe`. Supprime ce dossier aussi seulement si tu veux qu'ils disparaissent.

</details>

<p align="center">
  <a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg" width="100%" alt="Enregistrement du terminal : freevibe s'ouvre avec son capybara en pixels, on lui demande de corriger le total d'une facture, il lit le code, lance les tests qui échouent, demande avant de changer une ligne, et les tests passent, le tout sur un modèle gratuit"></a>
  <br><sub>Une vraie session sur un modèle gratuit de Kilo, sans compte. Pauses raccourcies ×8. Touche pour ouvrir en grand.</sub>
</p>

> [!NOTE]
> **Aperçu v0.6.** Les commandes que tu approuves tournent sur ton ordinateur, sauf si tu utilises le sandbox (Mac Apple silicon avec Colima).

## Nouveautés de la v0.6

- **Un seul modèle pour tout, par défaut.** La première fois que tu ouvres un dossier, freevibe prend le meilleur modèle gratuit prêt, l'utilise pour tout le travail et te dit lequel à l'accueil. `/model` le change, et celui que tu choisis reste le modèle de ce projet.
- **Un nouveau `/model`.** Un seul écran, une ligne claire par modèle : l'actuel, les récents, *Free and ready* et *On your computer*, puis *More models…* (tous, avec les prix en direct), *Connect another provider…* et *Advanced…*. Chaque modèle dit « free », « paid » ou « local », une seule fois.
- **Tes modèles locaux, et pourquoi l'un d'eux ne peut pas servir.** `/model` liste tous tes modèles Ollama avec leur nom complet, et ceux qui ne savent pas utiliser d'outils ou ne tiennent pas en mémoire disent pourquoi. LM Studio, llama-server ou tout serveur local compatible OpenAI apparaissent dans la même liste.
- **Il demande avant de changer de modèle.** Si le modèle est toujours occupé ou en échec après ses nouvelles tentatives, une carte te propose de réessayer, de choisir un autre modèle ou d'en utiliser un de ton ordinateur. Il ne change jamais tout seul. Avec `-p`, il nomme le modèle, explique comment le changer et quitte avec 1.
- **Trois modes de base.** `/mode` affiche *Ask* (demander), *Edit without asking* (modifier sans demander) et *Plan only* (planifier seulement), et Maj+Tab passe seulement par ces trois-là. *Auto*, *Full permissions* et le nouveau *Accept all* sont dans *More modes…* ; les deux derniers te demandent de confirmer avant.
- **Nouveau mode *Accept all*.** Sur ton ordinateur et pour cette session seulement, l'IA lance sans demander toute commande qui n'est pas rouge (installations, réseau, `git commit`, scripts). Elle demande toujours pour les rouges, comme `rm -rf`, `git push` ou `sudo`, et les modèles payants demandent toujours avant. Il s'active avec `/mode accept-all` ou `freevibe --accept-all`, toujours après une carte d'avertissement en rouge. C'est un ralentisseur, pas une barrière : pour vraiment isoler l'IA, utilise le sandbox.
- **Douze commandes de base et un écran plus calme.** La palette `/` et `/help` en montrent douze ; les autres marchent toujours si tu les tapes et sont dans `/help all`. `/settings` s'ouvre sur cinq réglages de base, et la barre d'état affiche toujours `mode · model · /help`.
- **Model team, si tu le veux.** Les rôles, les routes automatiques et le passage au modèle suivant quand l'un est épuisé sont toujours là : active **Model team** dans `/settings` → Advanced. Si tu avais une équipe sur mesure, elle reste activée après la mise à jour et freevibe te le dit une fois.
- **L'app web suit**, avec le même modèle unique par défaut, le même réglage Model team et la même liste de modèles locaux.

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases">Notes de chaque version</a></p>

<details>
<summary>Nouveautés de la v0.4</summary>

- **Installation en une ligne.** Un nouvel [installateur](#installer) pour macOS et Linux qui n'a pas besoin de Node.js. Si ton Node.js est trop vieux, freevibe le dit en mots simples et montre la ligne à coller.
- **Commencer par la tâche.** `freevibe "add a contact form"` ouvre l'app et s'y met. Dans un script, `freevibe -p "tâche" --trust` marche aussi dans un dossier que freevibe n'a jamais ouvert.
- **Des thèmes, et un vrai mode texte.** `/theme` passe du sombre au clair, au contraste élevé et à sans couleurs. `freevibe --plain` est fait pour les lecteurs d'écran : rien n'est redessiné et les menus sont des listes numérotées. Vois le [guide d'accessibilité](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md).
- **Tes commandes et tes règles.** Un fichier Markdown dans `~/.freevibe/commands/` devient une commande à toi, et `~/.freevibe/AGENTS.md` garde tes règles pour chaque projet. Vois [Fais freevibe à ta mesure](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md).
- **`/settings` montre ce qui est réglé.** Chaque préférence vient avec sa valeur actuelle.
- **Des menus qui tiennent dans un petit terminal.** Un menu plus haut que ta fenêtre défile et dit combien de lignes sont cachées.
- **Les aides aussi avec `-p`.** Avec **Model team** et avec `/advisor` et `/subtasks` activés, un tour `-p` peut s'en servir (pas avec `--max-requests`, pour que ce plafond compte chaque requête). Une session qui n'a utilisé que des modèles gratuits affiche 0,00 $ dans `/stats`.
- **Une langue par écran.** Les écrans anglais montrent les noms de commandes en anglais et les écrans espagnols les montrent en espagnol. Les anciens noms marchent encore. `freevibe help <commande>` explique chaque option avec des exemples.
- **Une app web plus accessible.** Les lecteurs d'écran entendent « Working » et « Finished » une fois au lieu d'un minuteur, les boîtes et les boutons ont des bords visibles, et Réglages tient sur un téléphone de 320 px.
- **Un avis quand une nouvelle version sort.** freevibe te le dit et montre la commande pour mettre à jour. Pour ça il demande à `registry.npmjs.org` quelle version est la dernière, au plus une fois par jour, et n'envoie rien sur toi. Coupe-le avec `FREEVIBE_NO_UPDATE_CHECK=1`.

</details>

<details>
<summary>Nouveau dans la v0.3</summary>

<table>
<tr>
<td valign="top" width="50%"><b>L'agent dans le navigateur</b><br><code>freevibe web</code> ouvre une app locale : tes projets, les mêmes cartes d'approbation, et Mode, Effort, Modèle et où ça tourne, toujours en vue. Ça tient aussi sur un téléphone.</td>
<td valign="top" width="50%"><b>Relis le sandbox avant qu'il n'atterrisse</b><br>Vois ce qui a changé dans la copie isolée, fichier par fichier, avant que ça n'entre dans ton projet. Les fichiers qu'un hook git ou une config peut lancer arrivent signalés et décochés.</td>
</tr>
<tr>
<td valign="top"><b>Tape juste <code>freevibe</code></b><br>Installe-le avec <code>npm install -g freevibe</code>. Si le terminal dit <i>command not found</i>, <code>npx freevibe doctor</code> te donne la ligne exacte à coller.</td>
<td valign="top"><b>Tes clés restent à toi</b><br>L'app web n'écoute que sur cet ordinateur (127.0.0.1 et ::1) et garde tes clés sur ton ordinateur. Une clé coupée par des caractères invisibles ou collée à une autre est cachée en entier dans la sortie des commandes.</td>
</tr>
</table>

</details>

<details>
<summary>Nouveau dans la v0.2</summary>

<table>
<tr>
<td valign="top" width="50%"><b>Un vrai agent de code</b><br>Il lit ton projet, modifie des fichiers et lance des commandes, chacune derrière une carte d'approbation. Des modes de permission, de <i>plan seulement</i> à <i>permissions complètes</i>.</td>
<td valign="top" width="50%"><b>Chaque modèle, avec les prix du jour</b><br><code>/model</code> montre d'abord ton modèle, les gratuits qui marchent déjà et ceux de ton ordinateur ; <i>More models…</i> les a tous, avec les prix en direct. <code>/plan</code> en choisit un par rôle dans ton budget et active <b>Model team</b>.</td>
</tr>
<tr>
<td valign="top"><b>Des modèles premium pour moins cher</b><br>Cache des prompts, une fenêtre de contexte taillée par le coût, et une pause tous les 5 $ sauf si tu règles <code>/maxcost</code>.</td>
<td valign="top"><b>Sûr par défaut</b><br><code>web_fetch</code> demande par site, git demande d'abord même en mode Full, et <code>/sandbox</code> fait tourner l'agent dans une VM loin de tes fichiers.</td>
</tr>
</table>

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">Notes complètes de la version</a></p>

</details>

## Pourquoi freevibe

<table>
<tr>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/free.svg" width="48" height="48" alt=""><br><b>Gratuit dès la première minute</b><br>Les modèles gratuits de Kilo répondent sans compte et sans clé.</td>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/fallback.svg" width="48" height="48" alt=""><br><b>Un modèle, et c'est toi qui décides</b><br>Un seul modèle fait tout. S'il est épuisé, freevibe te le dit et tu choisis : attendre, un autre modèle ou un modèle de ton ordinateur.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/asks.svg" width="48" height="48" alt=""><br><b>Il demande avant d'agir</b><br>Les modifications de fichiers et les commandes attendent ton OK, sauf si tu choisis un mode plus rapide.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/cap.svg" width="48" height="48" alt=""><br><b>Une dépense que tu peux plafonner</b><br><code>/maxcost 20</code> s'arrête avant 20 $. Les modèles gratuits ne comptent pas.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/private.svg" width="48" height="48" alt=""><br><b>Privé quand tu en as besoin</b><br>Garde les appels de modèle sur ton ordinateur avec Ollama.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/editor.svg" width="48" height="48" alt=""><br><b>Aussi dans ton éditeur</b><br>Une adresse locale pour VS Code, Cline, Continue, Aider, OpenCode et d'autres.</td>
</tr>
</table>

### Tout seul, ou avec freevibe

| | Tout seul | Avec freevibe |
| --- | --- | --- |
| Comptes | Un site et une app par fournisseur | Un programme. `/connect` te donne le lien de chaque page de clés et vérifie la clé |
| Une limite gratuite est atteinte | Tu changes à la main | Il te prévient et tu choisis un autre modèle ; avec **Model team** le suivant répond |
| Quelle IA a répondu | Ça dépend de l'app | Affiché sur chaque réponse |
| Dépense | Un tableau de bord par fournisseur | Plafond `/maxcost` et `/stats` par modèle |
| Code privé | À toi de voir | `/local` avec Ollama |
| Ton éditeur | Configurer chaque outil | `freevibe configure` |


## Regarder le tutoriel

<a href="https://youtu.be/vQvg_Nw3i9c">
  <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/arena-card-en.webp" width="100%" alt="Miniature YouTube du spot de freevibe arena (1:19, en anglais) : quatre IA, une tâche, laquelle gagne ? Ouvre la vidéo sur YouTube.">
</a>

<sub>Le spot de freevibe arena, 1:19, son activé, en anglais : quatre modèles d'IA reçoivent la même tâche, tu vois en direct ce que coûte chacun, et un juge IA lit le code et choisit le meilleur. MP4 pleine qualité sur la <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.5.0">page&nbsp;de&nbsp;la&nbsp;v0.5.0</a> · <a href="https://youtu.be/Yo1Mlb0lBrk">version&nbsp;espagnole</a> · <a href="https://youtu.be/1zPMbdu6cRk">promo&nbsp;de&nbsp;la&nbsp;v0.3</a></sub>

https://github.com/user-attachments/assets/823e9dc4-e649-4e4f-8a15-68e099f1527d

<sub>Cet extrait dure 1:00, son activé.</sub>

<a href="https://youtu.be/KeApv_OvuEQ">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-dark-en.png">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-light-en.png" width="100%" alt="Miniature YouTube du tutoriel complet de freevibe (3:58, 7 chapitres, voix anglaise). Ouvre la vidéo sur YouTube.">
  </picture>
</a>

<sub>Chapitres : <a href="https://youtu.be/KeApv_OvuEQ?t=15">0:15&nbsp;Installer</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=43">0:43&nbsp;Ta&nbsp;première&nbsp;app</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=102">1:42&nbsp;Choisis&nbsp;ton&nbsp;IA</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=141">2:21&nbsp;Travaille&nbsp;en&nbsp;sûreté</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=167">2:47&nbsp;Coût</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=182">3:02&nbsp;Dans&nbsp;le&nbsp;navigateur</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=208">3:28&nbsp;Dans&nbsp;ton&nbsp;éditeur</a> · <a href="https://youtu.be/wOt-kT0huo8">Version&nbsp;espagnole</a> · MP4 sur la <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">page&nbsp;de&nbsp;la&nbsp;v0.2.0</a></sub>

<sub>Exemple réel : <a href="https://youtu.be/6awlkdtrnnU">installer AbueloOS en le demandant à freevibe</a>, en espagnol, fait avec freevibe 0.3.0 · <a href="https://youtube.com/shorts/R6EomOn8PAM">Short</a> · <a href="https://github.com/htsecurity/movil-abuelos#instalar-abueloos-gratis-pidi%C3%A9ndoselo-a-una-ia">guide pas à pas</a></sub>

## Démarrage rapide

[Installe freevibe](#installer) d'abord. Ça tient en une ligne.

Nouveau dans le terminal ? Le [tutoriel de 4 minutes](#regarder-le-tutoriel) montre chaque étape, de l'installation à ta première app.

1. Ouvre un terminal dans le dossier de ton projet et lance :
   ```bash
   freevibe
   ```
2. La première fois, choisis ta langue et laisse freevibe travailler dans ce dossier.
3. Tape ce que tu veux avec tes mots, par exemple `add a contact form`. Tu peux aussi donner la tâche au démarrage : `freevibe "add a contact form"`.
4. Pour d'autres IA gratuites, tape `/connect`. freevibe te donne le lien de la page de clé, vérifie la clé que tu colles et l'enregistre.

Les modèles gratuits peuvent répondre en quelques secondes ou prendre une minute ou deux quand ils sont occupés (une réponse a pris 112 secondes dans mes essais). Appuie sur Échap pour arrêter, ou tape `/model` pour en choisir un autre.

> [!WARNING]
> Les modèles gratuits de Kilo peuvent garder et utiliser ce que tu envoies. Pour du code privé, vois [Confidentialité et le sandbox](#confidentialité-et-le-sandbox).

### Si quelque chose cloche

`npx freevibe` lance freevibe sans l'installer, donc après ça `freevibe` tout seul n'est pas encore une commande. [Installe-le](#installer) une fois et il l'est.

- `command not found: npx` (ou `npm`) ? Ton ordinateur n'a pas Node.js. Utilise l'installateur en une ligne : il apporte le sien.
- Il dit <i>freevibe needs Node.js 22 or newer</i> ? Colle la ligne d'installateur qu'il montre. freevibe a sa propre copie et ton Node.js reste comme il est.
- `command not found` quand tu tapes `freevibe` juste après l'installation ? Ouvre une nouvelle fenêtre de terminal. Si ça échoue encore, lance `~/.freevibe/bin/freevibe doctor` (après l'installateur) ou `npx freevibe doctor` (après npm) : il te donne la ligne exacte à coller pour ton terminal.
- `permission denied` quand tu tapes `freevibe`, ou tu l'avais installé avant avec `npm install -g github:…` ? Relance `npm install -g freevibe`.
- `EACCES` (permission refusée) pendant l'installation avec npm ? N'utilise pas `sudo`. Utilise l'installateur en une ligne, qui installe dans ton dossier personnel, ou suis le guide npm pour [installer les paquets globaux dans ton dossier personnel](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

<details>
<summary>Garder les appels de modèle sur ton ordinateur (Ollama)</summary>

Installe [Ollama](https://ollama.com) et ouvre `/model` : **On your computer** liste tous tes modèles, et ceux que freevibe ne peut pas utiliser disent pourquoi (par exemple, il ne sait pas utiliser les outils ou il ne tient pas en mémoire). `/local` va droit à cette liste. Choisis-en un, puis `/privacy` → **Use Ollama only**. La recherche web et les pages web utilisent encore internet.

LM Studio, llama-server ou tout serveur local compatible OpenAI se branche avec `/connect` → See all… → Custom API → Local server, et ses modèles apparaissent dans la même liste.

</details>

## App web

Le même agent dans ton navigateur : tes projets, les cartes d'approbation, et Mode, Effort, Modèle et où ça tourne, toujours en vue. Il n'écoute que sur cet ordinateur (127.0.0.1 et ::1), et tes clés restent sur ton ordinateur.

```bash
npx freevibe web
```

**Essayer Guardian en local**

Depuis ce dépôt, lance `node bin/freevibe.cjs web` et ouvre **Guardian**. Que devient une commande de 50 € si la livraison gratuite commence au-dessus de 50 € ? Colle un correctif ou surveille le dossier de ton agent. Les vérifications locales fonctionnent sans clé. Compare deux modifications à l’aveugle ou ouvre **Team** pour suivre plusieurs projets.

Avec **Connect two agents**, Codex programme pendant que Claude Code relit les modifications enregistrées, ou inversement. Tu peux autoriser 1, 3 ou 5 tentatives en 30 minutes. La relecture automatique partage les chemins et les lignes modifiées. Pour comparer deux solutions, les deux outils reçoivent le fichier choisi après une confirmation distincte. Ces requêtes peuvent être payantes. Le guide en espagnol se trouve dans `docs/guardian.md` dans le dépôt.

**My accounts.** Utilisez votre session ChatGPT dans Codex ou votre session Claude dans Claude Code. Demandez une appli HTML, une relecture ou une modification sur un fichier du projet. Ce chat utilise le quota de votre offre, bloque les connexions par clé API et ne bascule pas sur OpenRouter.

**Usage.** Comparez les limites de session et de semaine, les délais de réinitialisation et le coût estimé des réponses enregistrées dans Freevibe. Un tiret indique une valeur inconnue. Essayez l’exemple sans connecter de compte.

**Créez une appli gratuite.** Dans cette version, ouvrez **Create app** et choisissez une roue, un partage de l’addition ou un minuteur. Testez le résultat, téléchargez le fichier HTML et modifiez les réglages avec **Open my HTML**. Ces modèles locaux fonctionnent sans clé API.

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" width="100%" alt="L'app web de freevibe : un projet ouvert, avec son mode, son modèle, l'effort et où ça tourne au-dessus de la boîte de tâche"></a></p>

## Captures

<table>
<tr><th width="50%">Démarrage</th><th width="50%">Choisis ton modèle sur un seul écran</th></tr>
<tr><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg" alt="La carte d'accueil avec le capybara en pixels, le dossier, le modèle gratuit et le mode"></a></td><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg" alt="Le sélecteur /model : le modèle actuel, les modèles gratuits prêts, More models… et Connect another provider…"></a></td></tr>
<tr><th>Cette session est-elle isolée ? <code>/security</code></th><th>L'app web</th></tr>
<tr><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg" alt="La carte /security : mode hôte, ce qui peut quitter l'ordinateur, et comment utiliser le sandbox"></a></td><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" alt="L'app web de freevibe avec un projet ouvert"></a></td></tr>
</table>

## Modèles gratuits, et ce qui se passe quand l'un est épuisé

freevibe commence sur le meilleur modèle gratuit prêt et s'en sert pour tout : l'accueil te dit lequel et `/model` le change. S'il atteint sa limite ou échoue, freevibe réessaie et, s'il n'a toujours pas de réponse, te le dit sur une carte : réessayer, choisir un autre modèle ou utiliser un modèle de ton ordinateur. Il ne change jamais de modèle sans te demander. Celui que tu choisis reste le modèle de ce projet.

Si tu préfères qu'il change tout seul, active **Model team** dans `/settings` → Advanced (ou `/settings team on`). Chaque rôle peut alors utiliser un autre modèle et, quand l'un se repose après sa limite, le suivant dans la file répond ; freevibe demande avant de passer à un modèle payant.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-light.png" width="640" alt="Avec Model team, un escalier de modèles gratuits : le premier se repose après une limite, donc le suivant répond et la réponse dit quel fournisseur c'était"></picture></p>

10 sources gratuites, vérifiées sur les pages officielles de chaque fournisseur (vérifié le 2026-12-04) :

| Fournisseur | Clé | Carte | Entraîne sur ce que tu envoies (offre gratuite) |
| --- | --- | --- | --- |
| **Gemini** | [clé gratuite](https://aistudio.google.com/apikey) | non | oui |
| **NVIDIA** | [clé gratuite](https://build.nvidia.com) | non | oui |
| **Groq** | [clé gratuite](https://console.groq.com/keys) | non | inconnu |
| **Kilo** | pas besoin | non | oui |
| **OpenRouter** | [clé gratuite](https://openrouter.ai/settings/keys) | non | tu peux refuser |
| **Cloudflare** | [clé gratuite](https://dash.cloudflare.com/profile/api-tokens) | non | non |
| **Z.ai** | [clé gratuite](https://z.ai/manage-apikey/apikey-list) | inconnu | inconnu |
| **Cohere** | [clé gratuite](https://dashboard.cohere.com/api-keys) | non | inconnu |
| **Requesty** | [clé gratuite](https://app.requesty.ai) | inconnu | oui |
| **Ollama** | sur ton ordinateur | non | non |

Avec une clé [OpenRouter](https://openrouter.ai), une clé atteint aussi des modèles payants comme Claude, GPT et Gemini, avec les prix en direct. Tout autre serveur compatible OpenAI se branche avec `/connect` → API personnalisée.

## L'utiliser depuis ton éditeur

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-light.png" width="640" alt="Les éditeurs et les agents de code se branchent sur une adresse locale, 127.0.0.1:4141, qui envoie chaque requête vers des fournisseurs d'IA gratuits ou ton Ollama"></picture></p>

freevibe peut aussi tourner en arrière-plan comme passerelle locale : une adresse sur ton ordinateur pour toute app qui parle l'API OpenAI, avec les mêmes IA gratuites et le même basculement quand une limite est atteinte.

```bash
freevibe start
freevibe configure
```

`freevibe configure` règle 15 outils : OpenCode, GitHub Copilot CLI, Pi coding agent, Qwen Code, Crush, Aider, goose, Hermes Agent, Mistral Vibe CLI, OpenAI Codex CLI, VS Code + GitHub Copilot Free, Zed, Kilo Code, Cline et Continue. `freevibe web` ouvre l'app web dans ton navigateur.

<details>
<summary>Réglages pour n'importe quelle autre app</summary>

| Réglage | Valeur |
| --- | --- |
| Base URL | `http://127.0.0.1:4141/v1` |
| API key | ta clé locale : `freevibe token` |
| Model | `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` ou `freevibe/local` |

| Modèle | Pour | Essaie, dans l'ordre |
| --- | --- | --- |
| `freevibe/coder` | D'abord les meilleurs modèles de code gratuits, puis le fournisseur gratuit suivant quand l'un est épuisé. Utilise celui-ci pour les agents et le chat. | Gemini, NVIDIA, Groq, OpenRouter, Kilo et d'autres |
| `freevibe/fast` | Réponses rapides et autocomplétion : petits modèles gratuits et rapides. | Groq, Gemini, Cloudflare, NVIDIA, OpenRouter et d'autres |
| `freevibe/reasoning` | Problèmes difficiles, planification et débogage : grands modèles qui réfléchissent avant de répondre. Plus lents. | NVIDIA, Gemini, Groq, OpenRouter, Kilo et d'autres |
| `freevibe/local` | Seulement ton ordinateur (Ollama). Les appels de modèle y restent, sans limites. | Ollama |

</details>

<details>
<summary>Comment il décide</summary>

1. Il résout le nom du modèle en une chaîne de candidats, en sautant les fournisseurs sans clé ou que tu as coupés.
2. Il saute les candidats qui se reposent après un échec récent.
3. Sur une limite de débit, une erreur de quota, une clé morte, un délai ou une connexion coupée, il met ce modèle de côté (ou tout le fournisseur, quand la limite est partagée) et essaie le suivant.
4. Il ne bascule qu'avant que le premier octet n'atteigne ton outil, donc une réponse en flux ne mélange jamais deux modèles. Chaque réponse dit qui a répondu dans les en-têtes `x-freevibe-provider` et `x-freevibe-model`.
5. Si chaque candidat est à sa limite, ton outil reçoit un 429 normal avec `Retry-After`.

</details>

## Confidentialité et le sandbox

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-dark-en.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-light-en.png" width="640" alt="Ce qui reste sur ton ordinateur, ce qui tourne dans la VM du sandbox, et quelles IA cloud peuvent s'entraîner sur ce que tu envoies"></picture></p>

<sub>Points : plein = s'entraîne sur ce que tu envoies, à moitié = tu peux refuser, anneau = ne s'entraîne pas, ? = pas confirmé.</sub>

- Les fichiers `.env`, les clés et `.git` sont protégés des outils de fichiers. **Une commande que tu approuves tourne avec ton compte et n'est pas isolée** : sers-toi du sandbox pour ça.
- Les clés vivent dans `~/.freevibe/keys.env` (0600). La passerelle n'écoute que sur cet ordinateur (`127.0.0.1` et `::1`).
- `/privacy` montre ce que chaque fournisseur fait de tes données et comment refuser.
- Après la première utilisation interactive réussie, Freevibe propose une seule fois de laisser une étoile sur GitHub. Le navigateur et le terminal partagent un indicateur local dans `~/.freevibe/star-prompt.json`. Aucune télémétrie. Pour désactiver cette invitation, utilisez `FREEVIBE_NO_STAR_PROMPT=1`. L’aide, la CI, les pipelines et `-p` restent silencieux.

```bash
freevibe -p "Fix the build error and verify the result" --sandbox
```

> [!TIP]
> `/sandbox diff` montre ce qui a changé dans la copie. `/sandbox apply` le ramène dans ton projet.

## Savoir ce que tu dépenses

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg" width="100%" alt="La carte du plan d'usage avec un modèle par rôle et son coût prévu, au-dessus de la barre de budget et du détail par modèle de /stats"></a></p>

`/plan all afternoon, best results, under $20` choisit un modèle pour chaque rôle et, quand tu l'appliques, pose le plafond et active **Model team**. `/maxcost 20` est un plafond dur. `/stats` montre le coût, les jetons et la vitesse par modèle.

## Commandes

<details><summary>Dans l'app (les noms anglais et espagnols marchent tous les deux)</summary>

| Anglais | Espagnol | Ce que ça fait |
| --- | --- | --- |
| `/connect` | `/conectar` | Brancher un fournisseur d'IA : gratuit, payant ou ton propre serveur |
| `/model` | `/modelo` | Choisir quelle IA répond : gratuite, payante ou sur ton ordinateur |
| `/plan` | `/plan-uso` | Plan d'IA sur mesure pour ton style et ton budget (ex. /plan best quality < $20) |
| `/roles` | `/roles` | Assigner des modèles par rôle (architecte, codeur, conseiller, sous-tâches) |
| `/maxcost` | `/presupuesto` | Limite de dépense en dollars : l'IA payante s'arrête quand elle est atteinte |
| `/stats` | `/estadisticas` | Ce que cette session a utilisé : coût, jetons, vitesse et économies |
| `/usage` | `/uso` | Quotas, limites et heures de remise à zéro par fournisseur |
| `/mode` | `/modo` | Mode de permission : Demander, Modifier sans demander ou Planifier seulement (Maj+Tab) ; le reste dans More modes… |
| `/continue` | `/continuar` | Continuer la dernière session de ce projet |
| `/undo` | `/deshacer` | Restaurer les fichiers modifiés au dernier tour |
| `/security` | `/seguridad` | Cette session est-elle isolée ? Ce qui peut quitter l'ordinateur |
| `/privacy` | `/privacidad` | Ce que chaque fournisseur fait de tes données, et comment refuser |
| `/local` | `/local` | Utiliser un modèle Ollama privé sur ton ordinateur |
| `/sandbox` | `/sandbox` | Faire tourner l'IA dans une boîte sûre : elle travaille sur une copie, loin de tes fichiers |
| `/theme` | `/tema` | Couleurs : sombre, clair, contraste élevé ou aucune |
| `/settings` | `/ajustes` | Modèle, mode, langue, couleurs, plafond de dépense et Advanced |
| `/help` | `/ayuda` | Montrer les commandes (/help <cmd> pour le détail) |

Tape `/` pour les voir toutes, et `/help all` pour la liste complète. Appuie sur Entrée pour mettre un message en file pendant que l'IA répond, Échap pour interrompre.

</details>

<details><summary>Depuis ton shell</summary>

| Commande | Ce que ça fait |
| --- | --- |
| `freevibe app` | Ouvre l'app de terminal |
| `freevibe setup` | Règle les fournisseurs d'IA gratuits pas à pas |
| `freevibe connect` | Branche n'importe quelle API d'IA (Anthropic, OpenAI, Gemini, Groq, perso...) |
| `freevibe web` | Ouvre le panneau web dans ton navigateur |
| `freevibe guardian` | Signale les changements inattendus dans le dossier courant |
| `freevibe guardian --diff` | Analyse un correctif sur l’entrée standard sans exécuter son code |
| `freevibe challenge FV-001` | Lis un défi Arena sans lancer de modèle |
| `freevibe start` | Démarre la passerelle en arrière-plan |
| `freevibe stop` | Arrête la passerelle en arrière-plan |
| `freevibe status` | Montre quels fournisseurs gratuits sont prêts et l'usage du jour |
| `freevibe serve` | Fait tourner la passerelle locale dans ce terminal (Ctrl+C l'arrête) |
| `freevibe configure` | Écrit la config d'un IDE ou d'un agent de code |
| `freevibe ide` | Prépare VS Code ou VSCodium avec une IA gratuite |
| `freevibe keys` | Liste, ajoute ou retire des clés de fournisseurs |
| `freevibe test` | Vérifie que chaque clé enregistrée marche |
| `freevibe models` | Liste les modèles gratuits que tu peux utiliser maintenant |
| `freevibe tools` | Parcourt le catalogue d'outils gratuits |
| `freevibe doctor` | Vérifie que ton ordinateur est prêt pour le vibecoding |
| `freevibe token` | Affiche l'URL de base et la clé d'API pour tout outil compatible OpenAI |
| `freevibe update` | Télécharge le dernier catalogue d'offres gratuites (la liste des modèles gratuits, pas l'app) |

`freevibe` seul ouvre l'app, et `freevibe "tâche"` l'ouvre et commence sur cette tâche. `-c` continue la dernière session et `-p "tâche"` lance une tâche sans l'interface. La première fois que tu utilises `-p` dans un dossier, ajoute `--trust` : c'est la même chose que répondre oui à la question de confiance dans l'app. `freevibe help <commande>` explique chaque option et donne des exemples. Chaque commande parle anglais et espagnol (`--lang en|es`). Pour `freevibe web`, `--lang` ouvre aussi le panneau dans cette langue, pour ce lancement seulement ; la langue enregistrée dans le panneau (Settings, General, Language) ne change pas.

`freevibe arena "tâche"` donne la même tâche à plusieurs modèles à la fois (jusqu'à 6 avec `--models`). Sans `--models`, il en choisit jusqu'à 3 chez des fournisseurs différents, les gratuits d'abord, et au moins 2 quand 2 gratuits peuvent concourir (il n'ajoute jamais un modèle payant pour arriver à 2, ni un modèle local) ; si un seul le peut, il lance celui-là et te dit comment en ajouter d'autres (`freevibe setup` ou `--models`). Chacun travaille dans sa propre copie du dossier, dans `~/freevibe-arena`, donc ton projet ne change jamais. Dans un terminal, un dossier que freevibe n'a jamais ouvert reçoit d'abord une question de confiance (Non par défaut) ; dans un pipe, en CI ou avec `--json`, ajoute `--trust`. Un tableau en direct montre le coût, les tokens et ce que fait chaque modèle, et à la fin les résultats sont côte à côte. Les modèles payants demandent avant de commencer et `--max-cost` (1 $ par défaut) plafonne toute la course. `freevibe arena judge <course> [modèle]` demande à un modèle d'IA de lire le code de chaque résultat sans savoir de quel modèle il vient et de choisir le meilleur ; `--max-cost` (0,25 $ par défaut) le plafonne. `freevibe arena vote` choisit un gagnant pour ton classement (`freevibe arena history`). L'app web a la même course sur sa page Arena.

</details>

## Questions fréquentes

<details><summary>C'est vraiment gratuit ?</summary>

Les modèles gratuits de Kilo répondent sans compte et sans clé. Gemini, NVIDIA, Groq, OpenRouter, Cloudflare, Cohere, Z.ai et Requesty donnent des clés gratuites, la plupart sans carte (vois le tableau plus haut). `/usage` montre la limite de chaque fournisseur et quand elle se remet à zéro. Les modèles payants ne sont utilisés que si tu les choisis, et `/maxcost` plafonne la dépense.

</details>

<details><summary>Qu'arrive-t-il à mon code ?</summary>

Il va à l'IA qui répond. Certaines offres gratuites gardent et utilisent ce que tu envoies (Gemini, NVIDIA, Kilo et Requesty le disent) ; Cloudflare dit que non ; OpenRouter te laisse refuser. `/privacy` montre chacun. Les fichiers `.env`, les clés et `.git` sont protégés des outils de fichiers, mais une commande que tu approuves n'est pas isolée : utilise le sandbox. Pour garder les appels de modèle sur ton ordinateur, utilise `/local` avec Ollama.

</details>

<details><summary>Ça marche sous Windows et Linux ?</summary>

macOS, Linux et Windows : oui. La CI lance toute la suite de tests sur les trois avec Node 22 et 24 à chaque changement, et la main actuelle passe. Le support Windows est le plus récent, donc si quelque chose se comporte mal là, ouvre un ticket. L'installateur en une ligne est pour macOS et Linux ; sous Windows, installe avec npm. Le sandbox a besoin d'un Mac Apple silicon avec Colima.

</details>

<details><summary>Claude Code ou Cursor peuvent-ils s'en servir ?</summary>

Claude Code, Grok Build (autrefois Cursor), Devin Desktop (autrefois Windsurf), Kiro et Antigravity ne peuvent pas pointer leur agent intégré vers une adresse compatible OpenAI à toi. Dans ceux basés sur VS Code tu peux quand même installer une extension d'IA gratuite avec `freevibe ide`.

</details>

<details><summary>Puis-je utiliser ma propre API ?</summary>

Tape `/connect` et choisis une API personnalisée : entre n'importe quelle adresse compatible OpenAI ou Anthropic.

</details>

<details><summary>freevibe fait-il partie de Kilo, OpenRouter ou Google ?</summary>

Non. freevibe est indépendant. Il utilise l'API officielle de chaque fournisseur avec une clé par fournisseur, et ne fait jamais tourner des comptes ni réutiliser les connexions d'autres apps.

</details>

<details><summary>Comment l'arrêter ou le retirer ?</summary>

`freevibe stop` arrête la passerelle en arrière-plan. `npm uninstall -g freevibe` retire une installation npm. Si tu as utilisé l'installateur en une ligne, supprime `~/.freevibe/bin`, `~/.freevibe/pkg` et `~/.freevibe/runtime`, et la ligne `# freevibe` et celle en dessous dans le fichier de démarrage de ton shell (par exemple `~/.zshrc`). Tes réglages et tes clés vivent dans `~/.freevibe`.

</details>

## Pour aller plus loin

[Catalogue](https://github.com/htsecurity/freevibe/blob/main/docs/catalog.md) | [Bonnes pratiques](https://github.com/htsecurity/freevibe/blob/main/docs/best-practices.md) | [Guide du débutant](https://github.com/htsecurity/freevibe/blob/main/docs/beginners-guide.md) | [Accessibilité](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md) | [Fais freevibe à ta mesure](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md) | [Lancer et développer](https://github.com/htsecurity/freevibe/blob/main/RUN.md) | [Contribuer](https://github.com/htsecurity/freevibe/blob/main/CONTRIBUTING.md) | [Sécurité](https://github.com/htsecurity/freevibe/blob/main/SECURITY.md)

## Soutiens le projet

freevibe est gratuit et je le fais tout seul. S'il t'a évité un abonnement, [laisse une étoile](https://github.com/htsecurity/freevibe) pour que plus de gens le trouvent. Les bugs et les idées vont dans les [Discussions](https://github.com/htsecurity/freevibe/discussions).

MIT © htsecurity
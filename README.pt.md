<p align="right"><a href="https://github.com/htsecurity/freevibe/blob/main/README.md">English</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.es.md">Español</a> | <b>Português</b> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.fr.md">Français</a> | <a href="https://github.com/htsecurity/freevibe/blob/main/README.it.md">Italiano</a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-dark.svg">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/freevibe-light.svg" width="100%" alt="freevibe">
  </picture>
</p>

<h3 align="center">Abre uma pasta e descreve a app que queres criar.</h3>
<p align="center">Trabalha com Claude Code, Codex, Gemini através do Google Antigravity ou Grok Build. Acompanha os ficheiros alterados, verifica os testes e escolhe o que guardar.</p>

<p align="center">
  <strong><a href="https://htsecurity.github.io/freevibe/en.html#descarga">Descarregar para Mac ou Windows</a></strong> · <a href="https://htsecurity.github.io/freevibe/en.html#historia">Ver o FreeVibe em ação</a> · <a href="https://htsecurity.github.io/freevibe/en.html#demo">Experimentar a demonstração</a> · <a href="https://htsecurity.github.io/freevibe/guide.html">Guia em inglês</a> · <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.7.2">v0.7.2</a>
</p>

<p align="center"><a href="https://htsecurity.github.io/freevibe/en.html#chat"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/fv/chat-071.png" width="100%" alt="Leitura dos ficheiros, um teste falhado e uma alteração na conversa do FreeVibe."></a><br>
<sub><a href="https://htsecurity.github.io/freevibe/en.html#chat">Ver a conversa</a> · Cliente simulado · 17 segundos · Em espanhol</sub></p>

<p align="center"><a href="#instalar">Instalar</a> | <a href="#começo-rápido">Começo rápido</a> | <a href="#vê-o-tutorial">Vídeo</a> | <a href="#novidades-da-v06">Novidades</a> | <a href="#assim-se-vê">Capturas</a> | <a href="#perguntas-frequentes">Perguntas frequentes</a></p>

## FreeVibe 0.7.2 · Aplicação de computador

**Arena** · Compara entre dois e seis modelos e vota antes de veres os nomes. Usa **Premium** para os modelos de API de gama alta. Com as ferramentas locais ativas podes incluir modelos das tuas sessões do Claude Code e do Codex. Podes combinar as duas fontes. Verifica a quota do plano e os custos das API antes de começar.

Cria uma página de reservas sem conta e sem internet ou abre uma pasta de confiança e escolhe um agente. A subscrição compatível usa a tua quota. As API podem ter custos separados.

**Novidades** · Cola capturas, procura ficheiros com <code>@</code> e acompanha a tarefa na conversa. Podes escolher a vista simplificada nas definições. Em sessões compatíveis do Grok Build, envia instruções enquanto o agente trabalha.

**[macOS · Apple Silicon](https://htsecurity.github.io/freevibe/en.html#mac)** &nbsp; · &nbsp; **[Windows · x64](https://htsecurity.github.io/freevibe/en.html#win)** &nbsp; · &nbsp; [SHA-256](https://htsecurity.github.io/freevibe/SHA256SUMS)

O DMG para Apple Silicon tem assinatura local ad hoc e não foi notarizado. O EXE para Windows x64 não está assinado. Mantém as proteções do sistema.

<p align="center">⭐ <a href="https://github.com/htsecurity/freevibe">Dá uma estrela ao freevibe no GitHub</a> se gostares</p>

## Instalar

**Terminal · Node.js 22 ou mais recente**

Instala a mesma versão diretamente do GitHub. A app de computador dispensa estes comandos.

```bash
npm install -g https://github.com/htsecurity/freevibe/releases/download/v0.7.2/freevibe-0.7.2.tgz
```

> As outras opções de terminal usam a versão publicada no npm, que pode ser anterior.

**macOS e Linux:** cola uma linha. Não precisa de Node.js, nem de `sudo`, nem de palavra-passe.

```bash
curl -fsSL https://raw.githubusercontent.com/htsecurity/freevibe/main/install.sh | sh
```

**Windows, ou se já tens o [Node.js 22 ou mais recente](https://nodejs.org):**

```bash
npm install -g freevibe
```

Depois abre um terminal novo e escreve `freevibe`. Para experimentar sem instalar, corre `npx freevibe`.

<details>
<summary>Nunca usaste um terminal?</summary>

1. Num Mac, carrega em Cmd+Espaço, escreve `Terminal` e carrega em Enter. Abre-se uma janela onde podes escrever.
2. Copia a primeira linha acima (a que começa por `curl`), cola-a nessa janela e carrega em Enter.
3. Espera até dizer que o freevibe está instalado. Abre uma janela nova do Terminal, escreve `freevibe` e carrega em Enter.

Se o abrires com `npx freevibe`, o npm pode perguntar `Ok to proceed? (y)` da primeira vez. Escreve `y` e carrega em Enter.

</details>

<details>
<summary>O que faz o instalador, como atualizar e como desinstalar</summary>

- **O que faz.** Tudo fica na pasta `.freevibe` da tua pasta pessoal. Se o computador não tiver Node.js 22 ou mais recente, o instalador descarrega o oficial de nodejs.org (cerca de 50 MB, com a soma de verificação conferida) só para o freevibe. Um Node.js teu nunca é alterado.
- **Atualizar.** Corre a mesma linha outra vez, ou `npm install -g freevibe` outra vez se instalaste com npm. O freevibe avisa quando há uma versão nova e diz qual das duas usar. Nunca se atualiza sozinho. Correr a linha outra vez também atualiza o Node.js próprio do freevibe quando está velho; se a descarga falhar, fica o anterior e continua a funcionar.
- **Desinstalar depois do instalador.** Apaga `~/.freevibe/bin`, `~/.freevibe/pkg` e `~/.freevibe/runtime`, e depois apaga a linha `# freevibe` e a que está por baixo no ficheiro de arranque da tua shell (por exemplo `~/.zshrc`).
- **Desinstalar depois do npm.** Corre `npm uninstall -g freevibe`.
- As tuas definições e chaves são os outros ficheiros de `~/.freevibe`. Apaga essa pasta também só se os quiseres fora.

</details>

<p align="center">
  <a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/demo-en.svg" width="100%" alt="Gravação do terminal: o freevibe abre com a capivara em píxeis, pedes-lhe para corrigir o total de uma fatura, lê o código, corre os testes que falham, pede licença antes de mudar uma linha e os testes passam, tudo com um modelo grátis"></a>
  <br><sub>Uma sessão real com um modelo grátis da Kilo, sem conta. Pausas encurtadas ×8. Toca para ver em grande.</sub>
</p>

> [!NOTE]
> **Pré-visualização da v0.6.** Os comandos que aprovas correm no teu computador, salvo se usares o sandbox (Mac com Apple silicon e Colima).

## Novidades da v0.6

- **Um só modelo para tudo, por defeito.** Da primeira vez que abres uma pasta, o freevibe escolhe o melhor modelo grátis que esteja pronto, usa-o para todo o trabalho e diz qual nas boas-vindas. `/model` muda-o, e o que escolheres fica como modelo desse projeto.
- **Um `/model` novo.** Um só ecrã, uma linha clara por modelo: o atual, os recentes, *Free and ready* e *On your computer*, e depois *More models…* (todos, com preços ao vivo), *Connect another provider…* e *Advanced…*. Cada modelo diz "free", "paid" ou "local", uma só vez.
- **Os teus modelos locais, e porque é que um não se pode usar.** `/model` lista todos os teus modelos do Ollama com o nome completo, e os que não sabem usar ferramentas ou não cabem na memória dizem porquê. O LM Studio, o llama-server ou qualquer servidor local compatível com OpenAI aparecem na mesma lista.
- **Pergunta antes de mudar de modelo.** Se o modelo continua ocupado ou a falhar depois das novas tentativas, um cartão deixa-te tentar outra vez, escolher outro modelo ou usar um do teu computador. Nunca muda sozinho. Com `-p` diz o nome do modelo, explica como o mudar e sai com 1.
- **Três modos básicos.** `/mode` mostra *Ask* (perguntar), *Edit without asking* (editar sem perguntar) e *Plan only* (só planear), e Shift+Tab passa só por esses três. *Auto*, *Full permissions* e o novo *Accept all* estão em *More modes…*; os dois últimos pedem-te confirmação antes.
- **Novo modo *Accept all*.** Só no teu computador e só nesta sessão, a IA corre sem perguntar qualquer comando que não seja vermelho (instalações, rede, `git commit`, scripts). Continua a perguntar pelos vermelhos, como `rm -rf`, `git push` ou `sudo`, e os modelos pagos continuam a pedir licença. Liga-se com `/mode accept-all` ou `freevibe --accept-all`, sempre depois de um cartão de aviso a vermelho. É um travão, não uma barreira: para isolar a IA a sério, usa o sandbox.
- **Doze comandos básicos e um ecrã mais calmo.** A paleta `/` e `/help` mostram doze; os outros continuam a funcionar se os escreveres e estão em `/help all`. `/settings` abre com cinco definições básicas, e a barra de estado diz sempre `mode · model · /help`.
- **Model team, se o quiseres.** Os papéis, as rotas automáticas e passar ao modelo seguinte quando um se esgota continuam lá: liga **Model team** em `/settings` → Advanced. Se já tinhas uma equipa à medida, fica ligada depois de atualizar e o freevibe di-lo uma vez.
- **A app web acompanha**, com o mesmo modelo único por defeito, a mesma definição Model team e a mesma lista de modelos locais.

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases">Notas de cada versão</a></p>

<details>
<summary>Novidades da v0.4</summary>

- **Instala-se com uma linha.** Um [instalador](#instalar) novo para macOS e Linux que não precisa de Node.js. Se o teu Node.js for velho de mais, o freevibe diz-to por palavras claras e mostra a linha a colar.
- **Começa com a tarefa.** `freevibe "add a contact form"` abre a app e põe-se a isso. Num script, `freevibe -p "tarefa" --trust` também funciona numa pasta que o freevibe nunca abriu.
- **Temas e um modo de texto simples a sério.** `/theme` muda entre escuro, claro, alto contraste e sem cores. `freevibe --plain` é para leitores de ecrã: nada se redesenha e os menus são listas numeradas. Vê o [guia de acessibilidade](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md).
- **Os teus comandos e regras.** Um ficheiro Markdown em `~/.freevibe/commands/` passa a ser um comando teu, e `~/.freevibe/AGENTS.md` guarda as tuas regras para todos os projetos. Vê [Faz o freevibe à tua medida](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md).
- **`/settings` mostra o que está posto.** Cada preferência aparece com o valor atual.
- **Menus que cabem em terminais pequenos.** Um menu mais alto do que a janela desloca-se e diz quantas linhas ficam escondidas.
- **Ajudantes também com `-p`.** Com **Model team** e com `/advisor` e `/subtasks` ligados, uma execução com `-p` pode usá-los (não com `--max-requests`, para esse teto contar todos os pedidos). Uma sessão que só usou modelos grátis mostra 0,00 $ em `/stats`.
- **Uma língua por ecrã.** Em inglês vês os comandos em inglês e em espanhol vês-os em espanhol. Os nomes antigos continuam a funcionar. `freevibe help <comando>` explica cada opção com exemplos.
- **Uma app web mais acessível.** Os leitores de ecrã ouvem "Working" e "Finished" uma vez em vez de um temporizador, as caixas e os botões têm bordas visíveis, e as Definições cabem num telemóvel de 320 px.
- **Um aviso quando sai uma versão nova.** O freevibe diz-to e mostra o comando para atualizar. Para isso pergunta a `registry.npmjs.org` qual é a versão mais recente, no máximo uma vez por dia, e não envia nada sobre ti. Desliga com `FREEVIBE_NO_UPDATE_CHECK=1`.

</details>

<details>
<summary>Novidades da v0.3</summary>

<table>
<tr>
<td valign="top" width="50%"><b>O agente no navegador</b><br><code>freevibe web</code> abre uma app local: os teus projetos, os mesmos cartões de aprovação, e Modo, Esforço, Modelo e onde corre, sempre à vista. Também cabe num telemóvel.</td>
<td valign="top" width="50%"><b>Revê o sandbox antes de entrar</b><br>Vê o que mudou na cópia isolada, ficheiro a ficheiro, antes de passar para o teu projeto. Ficheiros que um hook de git ou uma config podem executar vêm marcados e desmarcados.</td>
</tr>
<tr>
<td valign="top"><b>Escreve só <code>freevibe</code></b><br>Instala com <code>npm install -g freevibe</code>. Se o terminal disser <i>command not found</i>, <code>npx freevibe doctor</code> dá-te a linha exata a colar.</td>
<td valign="top"><b>As tuas chaves ficam tuas</b><br>A app web só escuta neste computador (127.0.0.1 e ::1) e guarda as chaves no teu computador. Uma chave partida por caracteres invisíveis ou colada a outra fica escondida por inteiro na saída dos comandos.</td>
</tr>
</table>

</details>

<details>
<summary>Novidades da v0.2</summary>

<table>
<tr>
<td valign="top" width="50%"><b>Um agente de código a sério</b><br>Lê o teu projeto, edita ficheiros e corre comandos, cada um atrás de um cartão de aprovação. Modos de permissões, de <i>só planear</i> a <i>permissões completas</i>.</td>
<td valign="top" width="50%"><b>Todos os modelos, com os preços de hoje</b><br><code>/model</code> mostra primeiro o teu modelo, os grátis que já funcionam e os do teu computador; em <i>More models…</i> estão todos, com preços ao vivo. <code>/plan</code> escolhe um por papel dentro do teu orçamento e liga o <b>Model team</b>.</td>
</tr>
<tr>
<td valign="top"><b>Modelos premium por menos</b><br>Cache de prompts, uma janela de contexto medida pelo custo, e uma pausa a cada 5 $ salvo se definires <code>/maxcost</code>.</td>
<td valign="top"><b>Seguro por omissão</b><br><code>web_fetch</code> pergunta por site, o git pergunta primeiro mesmo no modo Full, e <code>/sandbox</code> corre o agente numa VM longe dos teus ficheiros.</td>
</tr>
</table>

<p align="center"><a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">Notas completas da versão</a></p>

</details>

## Porquê o freevibe

<table>
<tr>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/free.svg" width="48" height="48" alt=""><br><b>Grátis desde o primeiro minuto</b><br>Os modelos grátis da Kilo respondem sem conta e sem chave.</td>
<td valign="top" width="50%"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/fallback.svg" width="48" height="48" alt=""><br><b>Um modelo, e tu decides</b><br>Um só modelo faz tudo. Se se esgota, o freevibe diz-te e escolhes: esperar, outro modelo ou um do teu computador.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/asks.svg" width="48" height="48" alt=""><br><b>Pergunta antes de agir</b><br>Editar ficheiros e correr comandos espera pelo teu OK, salvo se escolheres um modo mais rápido.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/cap.svg" width="48" height="48" alt=""><br><b>Gasto com teto</b><br><code>/maxcost 20</code> para antes de 20 $. Os modelos grátis não contam.</td>
</tr>
<tr>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/private.svg" width="48" height="48" alt=""><br><b>Privado quando precisas</b><br>Os pedidos ao modelo ficam no teu computador com o Ollama.</td>
<td valign="top"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/icons/editor.svg" width="48" height="48" alt=""><br><b>Também no teu editor</b><br>Um endereço local para VS Code, Cline, Continue, Aider, OpenCode e mais.</td>
</tr>
</table>

### Sozinho, ou com o freevibe

| | Sozinho | Com o freevibe |
| --- | --- | --- |
| Contas | Um site e uma app por fornecedor | Um programa. `/connect` dá-te a ligação de cada página de chaves e confere a chave |
| Um limite grátis esgota-se | Mudas à mão | Avisa-te e escolhes outro modelo; com **Model team** responde o seguinte |
| Qual IA respondeu | Depende da app | Mostra-se em cada resposta |
| Gasto | Um painel por fornecedor | Teto `/maxcost` e `/stats` por modelo |
| Código privado | Por tua conta | `/local` com Ollama |
| O teu editor | Configuras cada ferramenta | `freevibe configure` |


## Vê o tutorial

<a href="https://youtu.be/vQvg_Nw3i9c">
  <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/arena-card-en.webp" width="100%" alt="Miniatura do YouTube do anúncio do freevibe arena (1:19, em inglês): quatro IAs, uma tarefa, qual ganha? Abre o vídeo no YouTube.">
</a>

<sub>O anúncio do freevibe arena, 1:19, com som, em inglês: quatro modelos de IA recebem a mesma tarefa, vês ao vivo quanto custa cada um e um juiz de IA lê o código e escolhe o melhor. MP4 em qualidade completa na <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.5.0">página&nbsp;da&nbsp;v0.5.0</a> · <a href="https://youtu.be/Yo1Mlb0lBrk">versão&nbsp;em&nbsp;espanhol</a> · <a href="https://youtu.be/1zPMbdu6cRk">promo&nbsp;da&nbsp;v0.3</a></sub>

https://github.com/user-attachments/assets/823e9dc4-e649-4e4f-8a15-68e099f1527d

<sub>Este clip dura 1:00, com som.</sub>

<a href="https://youtu.be/KeApv_OvuEQ">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-dark-en.png">
    <img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/video/youtube-card-light-en.png" width="100%" alt="Miniatura do YouTube do tutorial completo do freevibe (3:58, 7 capítulos, voz em inglês). Abre o vídeo no YouTube.">
  </picture>
</a>

<sub>Capítulos: <a href="https://youtu.be/KeApv_OvuEQ?t=15">0:15&nbsp;Instalar</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=43">0:43&nbsp;A&nbsp;tua&nbsp;primeira&nbsp;app</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=102">1:42&nbsp;Escolhe&nbsp;a&nbsp;IA</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=141">2:21&nbsp;Trabalha&nbsp;em&nbsp;segurança</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=167">2:47&nbsp;Custo</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=182">3:02&nbsp;No&nbsp;navegador</a> · <a href="https://youtu.be/KeApv_OvuEQ?t=208">3:28&nbsp;No&nbsp;teu&nbsp;editor</a> · <a href="https://youtu.be/wOt-kT0huo8">Versão&nbsp;em&nbsp;espanhol</a> · MP4 na <a href="https://github.com/htsecurity/freevibe/releases/tag/v0.2.0">página&nbsp;da&nbsp;v0.2.0</a></sub>

<sub>Exemplo real: <a href="https://youtu.be/6awlkdtrnnU">instalar o AbueloOS pedindo ao freevibe</a>, em espanhol, feito com o freevibe 0.3.0 · <a href="https://youtube.com/shorts/R6EomOn8PAM">Short</a> · <a href="https://github.com/htsecurity/movil-abuelos#instalar-abueloos-gratis-pidi%C3%A9ndoselo-a-una-ia">guia passo a passo</a></sub>

## Começo rápido

[Instala o freevibe](#instalar) primeiro. Leva uma linha.

Novo no terminal? O [tutorial de 4 minutos](#vê-o-tutorial) mostra cada passo, da instalação à tua primeira app.

1. Abre um terminal na pasta do teu projeto e corre:
   ```bash
   freevibe
   ```
2. Da primeira vez, escolhe a língua e deixa o freevibe trabalhar nesta pasta.
3. Escreve o que queres com as tuas palavras, por exemplo `add a contact form`. Também podes dar a tarefa ao arrancar: `freevibe "add a contact form"`.
4. Para mais IAs grátis, escreve `/connect`. O freevibe dá-te a ligação da página da chave, confere a chave que colas e guarda-a.

Os modelos grátis podem responder em poucos segundos ou levar um ou dois minutos quando estão ocupados (nos meus testes uma resposta levou 112 segundos). Carrega em Esc para parar, ou escreve `/model` para escolher outro.

> [!WARNING]
> Os modelos grátis da Kilo podem guardar e usar o que envias. Para código privado, vê [Privacidade e o sandbox](#privacidade-e-o-sandbox).

### Se algo correr mal

`npx freevibe` corre o freevibe sem o instalar, por isso depois disso `freevibe` sozinho ainda não é um comando. [Instala-o](#instalar) uma vez e passa a ser.

- `command not found: npx` (ou `npm`)? O teu computador não tem Node.js. Usa o instalador de uma linha: traz o seu.
- Diz <i>freevibe needs Node.js 22 or newer</i>? Cola a linha do instalador que ele mostra. O freevibe fica com a sua cópia e o teu Node.js fica como está.
- `command not found` quando escreves `freevibe` logo a seguir a instalar? Abre uma janela nova do terminal. Se ainda falhar, corre `~/.freevibe/bin/freevibe doctor` (depois do instalador) ou `npx freevibe doctor` (depois do npm): dá-te a linha exata a colar para o teu terminal.
- `permission denied` quando escreves `freevibe`, ou instalaste antes com `npm install -g github:…`? Corre `npm install -g freevibe` outra vez.
- `EACCES` (permissão negada) ao instalar com npm? Não uses `sudo`. Usa o instalador de uma linha, que instala na tua pasta pessoal, ou segue o guia do npm para [instalar pacotes globais na tua pasta pessoal](https://docs.npmjs.com/resolving-eacces-permissions-errors-when-installing-packages-globally).

<details>
<summary>Manter os pedidos ao modelo no teu computador (Ollama)</summary>

Instala o [Ollama](https://ollama.com) e abre `/model`: em **On your computer** aparecem todos os teus modelos, e os que o freevibe não pode usar dizem porquê (por exemplo, não sabe usar ferramentas ou não cabe na memória). `/local` vai direto a essa lista. Escolhe um e depois `/privacy` → **Use Ollama only**. A pesquisa web e as páginas web continuam a usar a internet.

O LM Studio, o llama-server ou qualquer servidor local compatível com OpenAI liga-se com `/connect` → See all… → Custom API → Local server, e os seus modelos aparecem na mesma lista.

</details>

## App web

O mesmo agente no navegador: os teus projetos, os cartões de aprovação, e Modo, Esforço, Modelo e onde corre, sempre à vista. Só escuta neste computador (127.0.0.1 e ::1), e as tuas chaves ficam no teu computador.

```bash
npx freevibe web
```

**Experimente o Guardian localmente**

Nesta cópia do repositório, rode `node bin/freevibe.cjs web` e abra **Guardian**. O que acontece com um pedido de 50 € quando o frete só é grátis acima de 50 €? Cole um patch ou acompanhe a pasta que o seu agente está editando. As verificações locais funcionam sem chave. Compare duas alterações às cegas ou abra **Team** para acompanhar vários projetos.

Em **Connect two agents**, o Codex programa e o Claude Code revisa os arquivos salvos, ou vice-versa. Você pode autorizar 1, 3 ou 5 tentativas em 30 minutos. A revisão automática compartilha os caminhos e as linhas alteradas. Para comparar soluções, o arquivo escolhido vai para as duas ferramentas após uma confirmação separada. Essas consultas podem gerar cobranças. O guia em espanhol está em `docs/guardian.md` no repositório.

**My accounts.** Usa a tua conta ChatGPT no Codex ou a tua conta Claude no Claude Code. Podes criar uma app HTML, pedir uma revisão ou propor a alteração de um ficheiro do projeto. Esta conversa usa a quota do teu plano, bloqueia contas de API e não recorre ao OpenRouter.

**Usage.** Compara os limites da sessão e da semana, os tempos de reposição e o custo estimado das respostas registadas no Freevibe. Um traço indica que o dado está em falta. Experimenta o exemplo sem ligar uma conta.

**Crie um app grátis.** Nesta versão, abra **Create app** e escolha uma roleta, a divisão de uma conta ou um temporizador. Teste o app, baixe o HTML e use **Open my HTML** para editar os ajustes. Os modelos locais não exigem chave de API.

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" width="100%" alt="A app web do freevibe: um projeto aberto, com o modo, o modelo, o esforço e onde corre por cima da caixa da tarefa"></a></p>

## Assim se vê

<table>
<tr><th width="50%">Arranque</th><th width="50%">Escolhe o modelo num só ecrã</th></tr>
<tr><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/welcome-en.svg" alt="O cartão de boas-vindas com a capivara em píxeis, a pasta, o modelo grátis e o modo"></a></td><td width="50%"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/models-en.svg" alt="O seletor /model: o modelo atual, os modelos grátis prontos, More models… e Connect another provider…"></a></td></tr>
<tr><th>Esta sessão está isolada? <code>/security</code></th><th>A app web</th></tr>
<tr><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/term/security-en.svg" alt="O cartão /security: modo host, o que pode sair do computador e como usar o sandbox"></a></td><td><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png"><img width="100%" src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.3/web-app.png" alt="A app web do freevibe com um projeto aberto"></a></td></tr>
</table>

## Modelos grátis, e o que acontece quando um se esgota

O freevibe começa no melhor modelo grátis que esteja pronto e usa-o para tudo: as boas-vindas dizem qual e mudas com `/model`. Se chega ao limite ou falha, o freevibe tenta de novo e, se continua sem resposta, diz-te num cartão: tentar de novo, escolher outro modelo ou usar um do teu computador. Nunca muda de modelo sem te perguntar. O que escolheres fica como modelo deste projeto.

Se preferes que mude sozinho, liga o **Model team** em `/settings` → Advanced (ou `/settings team on`). Aí cada papel pode usar outro modelo e, quando um descansa depois do seu limite, responde o seguinte da fila; o freevibe pergunta antes de passar a um modelo pago.

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/fallback-light.png" width="640" alt="Com Model team, uma escada de modelos grátis: o primeiro descansa depois de um limite, por isso o seguinte responde e a resposta diz qual foi o fornecedor"></picture></p>

10 fontes grátis, conferidas nas páginas oficiais de cada fornecedor (verificado em 2026-12-04):

| Fornecedor | Chave | Cartão | Treina com o que envias (plano grátis) |
| --- | --- | --- | --- |
| **Gemini** | [chave grátis](https://aistudio.google.com/apikey) | não | sim |
| **NVIDIA** | [chave grátis](https://build.nvidia.com) | não | sim |
| **Groq** | [chave grátis](https://console.groq.com/keys) | não | desconhecido |
| **Kilo** | não faz falta | não | sim |
| **OpenRouter** | [chave grátis](https://openrouter.ai/settings/keys) | não | podes recusar |
| **Cloudflare** | [chave grátis](https://dash.cloudflare.com/profile/api-tokens) | não | não |
| **Z.ai** | [chave grátis](https://z.ai/manage-apikey/apikey-list) | desconhecido | desconhecido |
| **Cohere** | [chave grátis](https://dashboard.cohere.com/api-keys) | não | desconhecido |
| **Requesty** | [chave grátis](https://app.requesty.ai) | desconhecido | sim |
| **Ollama** | no teu computador | não | não |

Com uma chave da [OpenRouter](https://openrouter.ai), uma chave também chega a modelos pagos como Claude, GPT e Gemini, com preços ao vivo. Qualquer outro servidor compatível com OpenAI liga-se com `/connect` → API personalizada.

## Usa-o a partir do teu editor

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-dark.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/gateway-light.png" width="640" alt="Editores e agentes de código ligam-se a um endereço local, 127.0.0.1:4141, que envia cada pedido a fornecedores de IA grátis ou ao teu Ollama"></picture></p>

O freevibe também pode correr em segundo plano como gateway local: um endereço no teu computador para qualquer app que fale a API da OpenAI, com as mesmas IAs grátis e a mesma mudança quando um limite se esgota.

```bash
freevibe start
freevibe configure
```

`freevibe configure` prepara 15 ferramentas: OpenCode, GitHub Copilot CLI, Pi coding agent, Qwen Code, Crush, Aider, goose, Hermes Agent, Mistral Vibe CLI, OpenAI Codex CLI, VS Code + GitHub Copilot Free, Zed, Kilo Code, Cline e Continue. `freevibe web` abre a app web no navegador.

<details>
<summary>Definições para qualquer outra app</summary>

| Definição | Valor |
| --- | --- |
| Base URL | `http://127.0.0.1:4141/v1` |
| API key | a tua chave local: `freevibe token` |
| Model | `freevibe/coder`, `freevibe/fast`, `freevibe/reasoning` ou `freevibe/local` |

| Modelo | Para | Tenta, por ordem |
| --- | --- | --- |
| `freevibe/coder` | Primeiro os melhores modelos grátis de código, depois o fornecedor grátis seguinte quando um se esgota. Usa este para agentes e conversa. | Gemini, NVIDIA, Groq, OpenRouter, Kilo e mais |
| `freevibe/fast` | Respostas rápidas e preenchimento: modelos grátis pequenos e rápidos. | Groq, Gemini, Cloudflare, NVIDIA, OpenRouter e mais |
| `freevibe/reasoning` | Problemas difíceis, planeamento e depuração: modelos grandes que pensam antes de responder. Mais lentos. | NVIDIA, Gemini, Groq, OpenRouter, Kilo e mais |
| `freevibe/local` | Só o teu computador (Ollama). Os pedidos ao modelo ficam nele, sem limites. | Ollama |

</details>

<details>
<summary>Como decide</summary>

1. Resolve o nome do modelo numa cadeia de candidatos e salta os fornecedores sem chave ou que desligaste.
2. Salta os candidatos que descansam depois de uma falha recente.
3. Perante um limite de pedidos, uma quota esgotada, uma chave morta, um tempo esgotado ou uma ligação cortada, afasta esse modelo (ou o fornecedor inteiro, quando o limite é partilhado) e tenta o seguinte.
4. Só muda antes de o primeiro byte chegar à tua ferramenta, por isso uma resposta em fluxo nunca mistura dois modelos. Cada resposta diz quem respondeu nos cabeçalhos `x-freevibe-provider` e `x-freevibe-model`.
5. Se todos os candidatos estão no limite, a tua ferramenta recebe um 429 normal com `Retry-After`.

</details>

## Privacidade e o sandbox

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-dark-en.png"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/diagram/privacy-light-en.png" width="640" alt="O que fica no teu computador, o que corre na VM do sandbox e quais IAs na nuvem podem treinar com o que envias"></picture></p>

<sub>Pontos: cheio = treina com o que envias, meio = podes recusar, aro = não treina, ? = por confirmar.</sub>

- Os ficheiros `.env`, as chaves e `.git` estão protegidos das ferramentas de ficheiros. **Um comando que aprovas corre com a tua conta e não está isolado**: para isso serve o sandbox.
- As chaves vivem em `~/.freevibe/keys.env` (0600). O gateway só escuta neste computador (`127.0.0.1` e `::1`).
- `/privacy` mostra o que cada fornecedor faz com os teus dados e como recusar.
- Depois da primeira utilização interativa bem-sucedida, o Freevibe convida-te uma única vez a deixar uma estrela no GitHub. O navegador e o terminal partilham a marca local em `~/.freevibe/star-prompt.json`. Sem telemetria. Para desativar o convite, usa `FREEVIBE_NO_STAR_PROMPT=1`. A ajuda, o CI, as ligações por pipe e `-p` não mostram o convite.

```bash
freevibe -p "Fix the build error and verify the result" --sandbox
```

> [!TIP]
> `/sandbox diff` mostra o que mudou na cópia. `/sandbox apply` traz isso para o teu projeto.

## Sabe o que gastas

<p align="center"><a href="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg"><img src="https://raw.githubusercontent.com/htsecurity/freevibe/main/docs/media/v0.2/cost-en.svg" width="100%" alt="O cartão do plano de uso com um modelo por papel e o custo previsto, por cima da barra de orçamento e do detalhe por modelo de /stats"></a></p>

`/plan all afternoon, best results, under $20` escolhe um modelo por papel e, quando o aplicas, põe o teto e liga o **Model team**. `/maxcost 20` é um teto duro. `/stats` mostra custo, tokens e velocidade por modelo.

## Comandos

<details><summary>Dentro da app (os nomes em inglês e em espanhol funcionam os dois)</summary>

| Inglês | Espanhol | O que faz |
| --- | --- | --- |
| `/connect` | `/conectar` | Ligar um fornecedor de IA: grátis, pago ou o teu servidor |
| `/model` | `/modelo` | Escolher que IA responde: grátis, paga ou no teu computador |
| `/plan` | `/plan-uso` | Plano de IA à tua medida e ao teu orçamento (ex. /plan best quality < $20) |
| `/roles` | `/roles` | Atribuir modelos por papel (arquiteto, programador, conselheiro, subtarefas) |
| `/maxcost` | `/presupuesto` | Limite de gasto em dólares: a IA paga para ao chegar lá |
| `/stats` | `/estadisticas` | O que esta sessão usou: custo, tokens, velocidade e poupança |
| `/usage` | `/uso` | Quotas, limites e horas de reinício por fornecedor |
| `/mode` | `/modo` | Modo de permissões: Perguntar, Editar sem perguntar ou Só planear (Shift+Tab); o resto em More modes… |
| `/continue` | `/continuar` | Continuar a última sessão deste projeto |
| `/undo` | `/deshacer` | Restaurar ficheiros editados no último turno |
| `/security` | `/seguridad` | A sessão está isolada? O que pode sair do computador |
| `/privacy` | `/privacidad` | O que cada fornecedor faz com os teus dados, e como recusar |
| `/local` | `/local` | Usar um modelo privado do Ollama no teu computador |
| `/sandbox` | `/sandbox` | Correr a IA numa caixa segura: trabalha numa cópia, longe dos teus ficheiros |
| `/theme` | `/tema` | Cores: escuro, claro, alto contraste ou nenhum |
| `/settings` | `/ajustes` | Modelo, modo, língua, cores, teto de gasto e Advanced |
| `/help` | `/ayuda` | Mostrar comandos (/help <cmd> para o detalhe) |

Escreve `/` para os ver todos, e `/help all` para a lista completa. Carrega em Enter para deixar uma mensagem na fila enquanto a IA responde, e em Esc para interromper.

</details>

<details><summary>A partir do terminal</summary>

| Comando | O que faz |
| --- | --- |
| `freevibe app` | Abre a app de terminal |
| `freevibe setup` | Configura passo a passo os fornecedores de IA grátis |
| `freevibe connect` | Liga qualquer API de IA (Anthropic, OpenAI, Gemini, Groq, personalizada...) |
| `freevibe web` | Abre o painel web no navegador |
| `freevibe guardian` | Avisa sobre mudanças inesperadas na pasta atual |
| `freevibe guardian --diff` | Verifica um patch na entrada padrão sem executar seu código |
| `freevibe challenge FV-001` | Leia um desafio da Arena sem iniciar um modelo |
| `freevibe start` | Arranca o gateway em segundo plano |
| `freevibe stop` | Para o gateway em segundo plano |
| `freevibe status` | Mostra que fornecedores grátis estão prontos e o uso de hoje |
| `freevibe serve` | Corre o gateway local neste terminal (Ctrl+C para-o) |
| `freevibe configure` | Escreve a configuração de um IDE ou agente de código |
| `freevibe ide` | Prepara o VS Code ou o VSCodium com IA grátis |
| `freevibe keys` | Lista, acrescenta ou tira chaves de fornecedores |
| `freevibe test` | Confere que cada chave guardada funciona |
| `freevibe models` | Lista os modelos grátis que podes usar agora |
| `freevibe tools` | Explora o catálogo de ferramentas grátis |
| `freevibe doctor` | Confere que o teu computador está pronto para vibecoding |
| `freevibe token` | Mostra o URL base e a API key para qualquer ferramenta compatível com OpenAI |
| `freevibe update` | Descarrega o catálogo de planos grátis mais recente (a lista de modelos grátis, não a app) |

`freevibe` sozinho abre a app, e `freevibe "tarefa"` abre-a e começa com essa tarefa. `-c` continua a última sessão e `-p "tarefa"` corre uma tarefa sem a interface. Da primeira vez que uses `-p` numa pasta, acrescenta `--trust`: é o mesmo que responder que sim à pergunta de confiança na app. `freevibe help <comando>` explica cada opção e dá exemplos. Todos os comandos falam inglês e espanhol (`--lang en|es`). Em `freevibe web`, `--lang` abre também o painel nessa língua, só dessa vez; a língua guardada no painel (Settings, General, Language) não muda.

`freevibe arena "tarefa"` dá a mesma tarefa a vários modelos ao mesmo tempo (até 6 com `--models`). Sem `--models`, escolhe até 3 de fornecedores diferentes, primeiro os grátis, e pelo menos 2 quando 2 grátis podem competir (nunca junta um modelo pago para chegar a 2, nem um modelo local); se só um puder, corre esse e diz-te como acrescentar mais (`freevibe setup` ou `--models`). Cada um trabalha na sua própria cópia da pasta, em `~/freevibe-arena`, por isso o teu projeto nunca muda. Num terminal, uma pasta que o freevibe nunca abriu recebe primeiro uma pergunta de confiança (Não por defeito); num pipe, em CI ou com `--json`, acrescenta `--trust`. Um painel ao vivo mostra o custo, os tokens e o que faz cada modelo, e no fim os resultados ficam lado a lado. Os modelos pagos perguntam antes de começar e `--max-cost` (1 $ por defeito) limita a corrida toda. `freevibe arena judge <corrida> [modelo]` pede a um modelo de IA que leia o código de cada resultado sem saber de que modelo é e escolha o melhor; `--max-cost` (0,25 $ por defeito) limita-o. `freevibe arena vote` escolhe um vencedor para a tua classificação (`freevibe arena history`). A app web tem a mesma corrida na página Arena.

</details>

## Perguntas frequentes

<details><summary>É mesmo grátis?</summary>

Os modelos grátis da Kilo respondem sem conta e sem chave. Gemini, NVIDIA, Groq, OpenRouter, Cloudflare, Cohere, Z.ai e Requesty dão chaves grátis, quase todas sem cartão (vê a tabela acima). `/usage` mostra o limite de cada fornecedor e quando reinicia. Os modelos pagos só se usam se tu os escolheres, e `/maxcost` põe teto ao gasto.

</details>

<details><summary>O que acontece ao meu código?</summary>

Vai para a IA que responde. Alguns planos grátis guardam e usam o que envias (Gemini, NVIDIA, Kilo e Requesty dizem-no); a Cloudflare diz que não; a OpenRouter deixa-te recusar. `/privacy` mostra cada caso. `.env`, as chaves e `.git` estão protegidos das ferramentas de ficheiros, mas um comando que aprovas não está isolado: usa o sandbox. Para os pedidos ao modelo não saírem do teu computador, usa `/local` com o Ollama.

</details>

<details><summary>Funciona em Windows e Linux?</summary>

macOS, Linux e Windows: sim. A CI corre a suite de testes inteira nos três com Node 22 e 24 em cada alteração, e a main atual passa. O Windows é o mais recente, por isso se algo falhar aí, abre um issue. O instalador de uma linha é para macOS e Linux; no Windows instala-se com npm. O sandbox precisa de um Mac com Apple silicon e Colima.

</details>

<details><summary>O Claude Code ou o Cursor podem usá-lo?</summary>

Claude Code, Grok Build (antes Cursor), Devin Desktop (antes Windsurf), Kiro e Antigravity não deixam apontar o agente integrado a um endereço próprio compatível com OpenAI. Nos que se baseiam no VS Code podes na mesma instalar uma extensão de IA grátis com `freevibe ide`.

</details>

<details><summary>Posso usar a minha própria API?</summary>

Escreve `/connect` e escolhe uma API personalizada: escreve qualquer endereço compatível com OpenAI ou Anthropic.

</details>

<details><summary>O freevibe é da Kilo, da OpenRouter ou da Google?</summary>

Não. O freevibe é independente. Usa a API oficial de cada fornecedor com uma chave por fornecedor, e nunca roda contas nem reutiliza os inícios de sessão de outras apps.

</details>

<details><summary>Como o paro ou o tiro?</summary>

`freevibe stop` para o gateway de fundo. `npm uninstall -g freevibe` tira uma instalação feita com npm. Se usaste o instalador de uma linha, apaga `~/.freevibe/bin`, `~/.freevibe/pkg` e `~/.freevibe/runtime`, e a linha `# freevibe` e a que está por baixo no ficheiro de arranque da tua shell (por exemplo `~/.zshrc`). As tuas definições e chaves estão em `~/.freevibe`.

</details>

## Mais

[Catálogo](https://github.com/htsecurity/freevibe/blob/main/docs/catalog.md) | [Boas práticas](https://github.com/htsecurity/freevibe/blob/main/docs/best-practices.md) | [Guia para principiantes](https://github.com/htsecurity/freevibe/blob/main/docs/beginners-guide.md) | [Acessibilidade](https://github.com/htsecurity/freevibe/blob/main/docs/accessibility.md) | [Faz o freevibe à tua medida](https://github.com/htsecurity/freevibe/blob/main/docs/customization.md) | [Correr e desenvolver](https://github.com/htsecurity/freevibe/blob/main/RUN.md) | [Contribuir](https://github.com/htsecurity/freevibe/blob/main/CONTRIBUTING.md) | [Segurança](https://github.com/htsecurity/freevibe/blob/main/SECURITY.md)

## Apoia o projeto

O freevibe é grátis e faço-o eu sozinho. Se te poupou uma assinatura, [deixa uma estrela](https://github.com/htsecurity/freevibe) para mais gente o encontrar. As falhas e as ideias vão para as [Discussões](https://github.com/htsecurity/freevibe/discussions).

MIT © htsecurity
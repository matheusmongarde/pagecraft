<p align="center"><a href="#bugs-e-prs"><img src="https://img.shields.io/badge/%F0%9F%90%9E%20Bugs%20e%20PRs-leia%20antes%20de%20abrir-ef4444?style=for-the-badge" alt="Bugs e PRs: leia antes de abrir"></a></p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/logo-escuro.png">
    <img src="docs/logo.png" alt="pagecraft" width="400">
  </picture>
</p>

<p align="center">Editor visual de landing page dentro do Claude Code e do Codex. Editar é de graça; a IA só entra quando você pede.</p>


## Pedágio

O PageCraft é grátis para sempre. O pedágio é outro, e não custa nada:

1. Seguir o **[@mongarde](https://x.com/mongarde)** no X.
2. Cadastrar o seu projeto no ranking do **[mamaevireidev.com.br](https://mamaevireidev.com.br)**.
3. Dar uma força ao **[Clara Finance](https://github.com/cesaroeduardo/clara-finance?utm_source=mamaevireidev&utm_medium=ranking&utm_campaign=clara-finance&mvd_cid=zVTQdltE9CLQS7Yf)**, projeto de um amigo (uma estrela já ajuda).
4. Entrar na **[comunidade do X no WhatsApp](https://chat.whatsapp.com/GBKvnYBUEaaBqsJtzibh4r?s=cl&p=i&iam=2)**.

Dentro do editor, o **Pedágio** fica na barra da direita com os mesmos links.

---

Editor visual de landing page que abre dentro do **Claude Code** ou do **Codex**.
Você digita `/pagecraft index.html`, a página abre no navegador e você edita tudo com o mouse,
estilo Canva/Figma/Elementor. **Editar não gasta token nenhum.** A IA só entra quando você pede
algo que o editor não faz sozinho, e roda num processo separado, pequeno, que vê só aquele elemento
(nunca a sua conversa).

O HTML salvo continua sendo o seu HTML: efeitos, movimento e estados rodam no site publicado,
sem biblioteca externa.

## O que tem

- **Edição direta**: clicar e editar texto, esticar, girar, arredondar, mover, snap com guias e
  distâncias, seleção múltipla, alinhar/distribuir, cadeado, ⌘C/⌘V (até entre páginas), desfazer.
- **248 seções prontas** em 18 prateleiras, com prévia ‹ › antes de trocar, e que vestem as cores e
  fontes da sua página.
- **194 paletas + 61 pares de fonte** aplicados em qualquer página (lê os papéis das cores: fundo,
  texto, botão, card).
- **42 efeitos** (texto, bloco, seção e "palco": marquee, holofote, cartão holográfico, texto em
  círculo, grifo à mão, gruda e cresce…) + **motor de movimento** (aparecer, mouse, loop, scroll,
  por letra, 3D).
- **Vídeo no scroll**: suba um vídeo numa seção e ele anda conforme a pessoa rola a página (tour de
  imóvel, carro, produto). A conversão roda no seu computador com ffmpeg, sem IA e sem tokens. Para
  montar páginas inteiras nesse estilo, veja a skill [scroll-video](https://github.com/matheusmongarde/scroll-video).
- **Estados**: modo escuro automático, botões que trocam a página com transição de círculo.
- **Recortes, formas, transições e degradê entre seções**.
- **Tirar slop**: 32 regras que acham cara de "feito por IA" (contraste, texto genérico, acabamento)
  e "Corrigir tudo" em um clique.
- **9.161 ícones** (Lucide, Tabler, Phosphor) com busca em português.
- **Minha galeria**: salva seção, bloco ou estilo e reusa em outra página; exporta/importa.
- **Pedir para a IA**: troca um elemento por algo novo (2 versões para escolher). A IA recebe o
  DNA de design da página, a composição em volta e, se houver Chrome na máquina, um print antes e
  depois para revisar o próprio trabalho.

## Instalar

Precisa de Node 18+ e do Claude Code ou do Codex instalado. O `dist/` já vem pronto.

```bash
git clone https://github.com/matheusmongarde/pagecraft.git
cd pagecraft
node scripts/install-skill.mjs      # instala /pagecraft no Claude Code e no Codex
```

Depois, no Claude Code (ou Codex): `/pagecraft caminho/da/pagina.html`

Sem agente, direto no terminal:

```bash
node bin/pagecraft.mjs open pagina.html --engine claude   # ou --engine codex
node bin/pagecraft.mjs status | stop
```

O editor abre em `http://127.0.0.1:4174`. Cada salvamento guarda um backup em `.pagecraft/history`.

## Quanto custa a IA

Editar é grátis. Ao pedir para a IA você escolhe a qualidade na hora (Rápida, Caprichada, Máxima),
e o gasto segue o modelo/plano que você já usa no terminal (no Claude: Haiku, Sonnet ou Opus; no
Codex: o modelo configurado). `PAGECRAFT_NO_REVIEW=1` desliga a revisão por print e deixa o pedido
mais barato e rápido.

## Desenvolver

```bash
npm install
npm run build          # editor + canvas + motor de efeitos em dist/
npm run typecheck
```

Testes no Chrome headless em `tests/e2e/` (veja o README de lá).

## Créditos

O PageCraft só existe porque essa galera abriu o trabalho dela. Vai lá dar uma estrela ⭐

| De onde veio | O que virou aqui | Licença |
| --- | --- | --- |
| [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill) | as 243 plantas das seções prontas | MIT |
| [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | as 194 paletas e os 61 pares de fonte da aba Site | MIT |
| [lucide-icons/lucide](https://github.com/lucide-icons/lucide) | ícones de traço (galeria de ícones e a interface do editor) | ISC |
| [tabler/tabler-icons](https://github.com/tabler/tabler-icons) | ícones de traço | MIT |
| [phosphor-icons/core](https://github.com/phosphor-icons/core) | ícones preenchidos | MIT |
| [cesaroeduardo/antiwebslop](https://github.com/cesaroeduardo/antiwebslop) | base das regras do Tirar slop | MIT |
| [pedrojaques99/visant-skills-public](https://github.com/pedrojaques99/visant-skills-public) | detector de ruído e checagem de texto em PT-BR | MIT |
| [Nutlope/hallmark](https://github.com/Nutlope/hallmark) | checagens na página renderizada em várias larguras | MIT |
| [showheyohtaki/motion-prompt](https://github.com/showheyohtaki/motion-prompt) | referência dos efeitos de landing (marquee, holofote, botão magnético…) | MIT |
| [magicuidesign/magicui](https://github.com/magicuidesign/magicui) | referência de efeitos | MIT |
| [DominikScholz/open-bot-avatar](https://github.com/DominikScholz/open-bot-avatar) | o mascote da logo | MIT |

As licenças dos ícones vão dentro de cada `public/icons/*.json`. Fontes das páginas vêm do [Google Fonts](https://fonts.google.com).

## Licença

MIT. Use, mude, venda páginas feitas com ele. Só não esquece de seguir o [@mongarde](https://x.com/mongarde).

## Bugs e PRs

**Este projeto é de vocês.** O código está inteiro aqui, de graça. Baixe, modifique, adapte para o seu cliente, venda, monte sua empresa em cima dele e vá ganhar dinheiro. Sério, fique à vontade: foi para isso que ele foi aberto.

**Não aceitamos Pull Requests.** 🙏 Não é falta de humildade: PR foge do escopo do projeto e atrapalha o desenvolvimento local. Quer algo diferente? Faça um fork e deixe do seu jeito. Os Pull Requests estão desligados neste repositório.

**Achou um bug ou um problema?** Abra uma [issue](../../issues) contando o que aconteceu e como reproduzir. A gente vai ter o maior prazer do mundo em corrigir. 💚

**Não colocamos empresas comerciais nos nossos projetos.** Todas as funções são grátis, 0800, para todo mundo. Integração, patrocínio ou serviço pago de terceiro não entra, nem por PR nem por issue.

**Bots abrindo PR e issue automática:** economizem seus tokens. Vão ser fechados sem leitura. 😄

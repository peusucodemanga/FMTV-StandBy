# FMTV-StandBy

E aí! Fiz esse repositório usando o [Free My TV](https://github.com/simbasjungles/free-my-tv) como base pra adaptar a minha TV Samsung (UN32H5000FGXZD / Tizen) e aproveitei pra dar uma mexida em várias funções. Mexi mais no modo stand-by, wallpapers da tela inicial e na personalização dos relógios.

## O que mudou

- **Wallpapers na tela inicial:** aceita fotos, GIFs e vídeos em qualidade original no fundo, com ajuste de escurecer/clarear, desfoque e tela limpa enquanto carrega.
- **Stand-by:** mostra suas mídias com atalhos no controle (`↑` / `↓` troca a imagem e `←` / `→` muda o brilho, escurecendo primeiro só o fundo até 10% e só depois o relógio).
- **Relógios:** o da tela inicial e o do stand-by podem ser personalizados separados (fonte, negrito, tamanho, posição, cor, contorno, sombra e fundo).
- **Caixinha Spotify (botão `0`):** liga ou desliga a TV como caixa de som no Spotify Connect sem abrir o app do Spotify e mandando o áudio exclusivo pros alto-falantes da TV (sem tocar som nenhum no PC).
- **Extras:** economia de energia, auto-desligar, atalhos nos números `1` a `9` ligados aos apps favoritos e uns ajustes pra deixar a TV mais leve.

## Como rodar e personalizar pelo site

Pra mandar suas fotos e mexer nas configurações pelo celular ou PC, rode o servidor local em Python (o PC e a TV precisam estar na mesma rede):

```bash
python samsung-h5000f/standby-server.py
```

Ele abre na porta `8765` e mostra o endereço no terminal (algo tipo `http://192.168.0.x:8765/`). Se for gerar o app pra sua TV, lembre de colocar o IP do seu PC em `standbyServer` no arquivo `samsung-h5000f/app/config.js`.

Com o servidor rodando, abra esse endereço no navegador (ou leia o **QR Code** nas configurações da TV). O que você mudar no site já atualiza na TV:

- **Fotos, GIFs e vídeos:** envia pelo botão do topo sem perder qualidade. Na galeria, dá pra clicar na estrela (`★`) pra fixar uma mídia na tela inicial ou deixar passando todas.
- **Wallpaper da tela inicial:** escolhe slideshow ou mídia fixa, ajuste na tela, escurecer/clarear e desfoque, vendo a prévia ali mesmo.
- **Relógios (Home e Stand-by):** muda fonte, tamanho, cor, contorno, sombra, posição e estilo de fundo com prévia ao vivo.
- **Stand-by e energia:** ajusta o tempo pra entrar em stand-by, brilho, economia de energia, desligamento automático e tem botão pra testar o stand-by ou desligar a TV na hora.
- **Caixinha Spotify:** liga/desliga a caixinha, muda o nome dela no Spotify e controla a música — o som sai só na TV e o PC fica silencioso.

## Créditos

A base toda é do projeto original [Free My TV](https://github.com/simbasjungles/free-my-tv). Este fork mantém a mesma licença em `LICENSE`.

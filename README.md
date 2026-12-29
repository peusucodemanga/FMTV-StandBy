# FMTV-StandBy

E aí! Fiz esse repositório usando o [Free My TV](https://github.com/simbasjungles/free-my-tv) como base pra adaptar a minha TV Samsung (UN32H5000FGXZD / Tizen) e aproveitei pra dar uma mexida em várias funções. Mexi mais no modo stand-by, wallpapers da tela inicial e na personalização dos relógios.

## O que mudou

- **Wallpapers na tela inicial:** aceita fotos, GIFs e vídeos em qualidade original no fundo, com ajuste de escurecer/clarear, desfoque e tela limpa enquanto carrega.
- **Stand-by:** mostra suas mídias com atalhos no controle (`↑` / `↓` troca a imagem e `←` / `→` muda o brilho, escurecendo primeiro só o fundo até 10% e só depois o relógio).
- **Relógios:** o da tela inicial e o do stand-by podem ser personalizados separados (fonte, negrito, tamanho, posição, cor, contorno, sombra e fundo).
- **Caixinha Spotify (botão `0`):** liga ou desliga a TV como caixa de som no Spotify Connect **100% dentro da TV (sem precisar de PC)**, sem abrir o app nativo do Spotify e mandando o áudio direto pros alto-falantes da TV.
- **Extras:** economia de energia, auto-desligar, atalhos nos números `1` a `9` ligados aos apps favoritos e uns ajustes pra deixar a TV mais leve.

## Como personalizar pelo celular (100% na TV, sem PC)

A partir da v4.0, o servidor de personalização e a caixinha rodam direto no serviço interno da TV (`127.0.0.1:8765`, sem abrir nenhuma porta na rede).

Pra enviar fotos, vídeos e mexer nos relógios pelo celular:
1. Na TV, abra **Configurações → Fotos, Vídeos e Wallpaper (QR)**.
2. A TV cria uma sessão temporária com **criptografia ponta-a-ponta (AES-256-GCM)** e mostra um QR Code que expira sozinho em 15 minutos (ou quando você clicar em **Encerrar acesso**).
3. Aponte a câmera do celular pro QR Code pra abrir o painel seguro — tudo o que você mudar já salva direto na memória interna da TV:

- **Fotos, GIFs e vídeos:** envia pelo botão do topo sem perder qualidade. Na galeria, dá pra clicar na estrela (`★`) pra fixar uma mídia na tela inicial ou deixar passando todas.
- **Wallpaper da tela inicial:** escolhe slideshow ou mídia fixa, ajuste na tela, escurecer/clarear e desfoque, vendo a prévia ali mesmo.
- **Relógios (Home e Stand-by):** muda fonte, tamanho, cor, contorno, sombra, posição e estilo de fundo com prévia ao vivo.
- **Stand-by e energia:** ajusta o tempo pra entrar em stand-by, brilho, economia de energia, desligamento automático e tem botão pra testar o stand-by ou desligar a TV na hora.
- **Caixinha Spotify:** liga/desliga a caixinha, muda o nome dela no Spotify, vincula em `spotify.com/pair` e controla a música — tudo rodando dentro da própria TV.

*(Opcional: se alguém ainda quiser usar o modo antigo pelo PC na rede local, o `python samsung-h5000f/standby-server.py` continua aqui no repo como fallback.)*

## Créditos

A base toda é do projeto original [Free My TV](https://github.com/simbasjungles/free-my-tv). Este fork mantém a mesma licença em `LICENSE`.

# FMTV-StandBy

E aí! Fiz esse repositório usando o [Free My TV](https://github.com/simbasjungles/free-my-tv) como base pra adaptar a minha TV Samsung (UN32H5000FGXZD / Tizen) e dar uma mexida em algumas funções, principalmente no modo stand-by e no relógio.

## O que mudou

- **Stand-by:** aceita fotos, GIFs e vídeos próprios no modo de espera, com ajuste de duração e economia de energia.
- **Relógio do stand-by:** personalização de fonte, tamanho, posição, cor, contorno, sombra e estilo de fundo.
- **Base Samsung Tizen:** barra de apps favoritos editável, medidor de FPS e botão pra abrir o Hub original da Samsung.

## Como rodar e personalizar pelo site

Pra mandar suas fotos e mexer nas configurações pelo celular ou PC, rode o servidor local em Python (o PC e a TV precisam estar na mesma rede):

```bash
python samsung-h5000f/standby-server.py
```

Ele abre na porta `8765` e mostra o endereço no terminal (algo tipo `http://192.168.0.x:8765/`). Se for gerar o app pra sua TV, lembre de colocar o IP do seu PC em `standbyServer` no arquivo `samsung-h5000f/app/config.js`.

Com o servidor rodando, abra esse endereço no navegador (ou leia o **QR Code** nas configurações da TV). O que você mudar no site já atualiza na TV:

- **Fotos, GIFs e vídeos:** envia pelo botão do topo sem perder qualidade.
- **Relógio do stand-by:** muda fonte, tamanho, cor, contorno, sombra, posição e estilo de fundo com prévia ao vivo.
- **Stand-by e energia:** ajusta o tempo pra entrar em stand-by, duração dos vídeos/GIFs e economia de energia.

## Créditos

A base toda é do projeto original [Free My TV](https://github.com/simbasjungles/free-my-tv). Este fork mantém a mesma licença em `LICENSE`.

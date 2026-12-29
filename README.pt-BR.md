# FMTV-StandBy

[![English](https://img.shields.io/badge/lang-English-1f6feb?style=flat-square)](README.md)
[![Português (BR)](https://img.shields.io/badge/lang-Português%20(BR)-168c63?style=flat-square)](README.pt-BR.md)
[![Samsung Tizen](https://img.shields.io/badge/Samsung-Tizen%203.0%2B-1428a0?style=flat-square)](samsung-h5000f/app/config.xml)
[![Versão](https://img.shields.io/badge/versão-v4.0.5-4aa3ff?style=flat-square)](samsung-h5000f/app/config.xml)
[![Licença: MIT](https://img.shields.io/badge/Licença-MIT-lightgrey?style=flat-square)](LICENSE)

E aí! Fiz esse repositório usando o [Free My TV](https://github.com/simbasjungles/free-my-tv) como base pra adaptar a minha TV Samsung (**UN32H5000FGXZD / Tizen**) e acabei dando uma geral em várias funções: wallpapers animados, modo stand-by, relógios personalizados e uma caixinha Spotify Connect — **tudo rodando 100% dentro da TV, sem precisar de PC**.

---

## ✨ O que tem de legal

- **Wallpapers na tela inicial:** aceita fotos, GIFs e vídeos MP4/WebM em qualidade original no fundo, com ajuste de escurecer/clarear, desfoque e tela limpa enquanto carrega.
- **Stand-by caprichado:** mostra suas mídias com atalhos direto no controle — `↑` / `↓` troca a imagem na hora e `←` / `→` muda o brilho em duas etapas (escurece primeiro só o fundo até 10% e só depois o relógio).
- **Relógios personalizados (Home e Stand-by):** dá pra deixar o relógio da tela inicial e o do stand-by cada um do seu jeito (ou copiar um pro outro) — fonte, negrito, tamanho, posição, cor, contorno, sombra/brilho e estilo de fundo, com prévia ao vivo no celular.
- **Caixinha Spotify (botão `0`):** liga ou desliga a TV como caixa de som no Spotify Connect **100% dentro da TV (sem PC)**, mandando o áudio direto pros alto-falantes sem abrir o app oficial pesado do Spotify. Funciona até dentro do stand-by e pausa sozinho quando você abre outro app.
- **Painel pelo celular via QR Code:** aponta a câmera pro QR Code da TV pra mandar fotos/vídeos e mexer em tudo pelo navegador do celular — sem PC, sem instalar app e sem abrir porta na sua rede.
- **Extras úteis:** atalhos nos números `1` a `9` ligados aos seus apps favoritos (ou entradas HDMI), botão Home travado no launcher sem atrapalhar os botões físicos do controle (Netflix, Prime Video, Globoplay, Configurações etc.), economia de energia e modo leve pensado pra rodar liso até em TV com pouca RAM (testado em 832 MB).

---

## 🎮 Atalhos no controle

| Botão | O que faz |
| :--- | :--- |
| **`0`** | Liga/desliga a caixinha Spotify na TV (funciona na Home e no Stand-by) |
| **`1` – `9`** | Abre seus apps favoritos `#1`–`#9` (ou qualquer app/HDMI escolhido nas Configurações) |
| **`↑` / `↓`** *(no Stand-by)* | Troca para a foto, GIF ou vídeo anterior / próximo |
| **`←` / `→`** *(no Stand-by)* | Escurece primeiro o fundo (`100%` → `10%`) e depois o relógio (`100%` → `10%`) |
| **`Play/Pause` · `Next` · `Prev`** | Controla a música do Spotify direto pelo controle da TV |
| **`Home`** | Volta sempre pro Free My TV *(o Smart Hub antigo da Samsung continua acessível nas Configurações)* |

---

## 📺 Como instalar na sua TV Samsung

Você só precisa do PC uma vez pra empacotar e enviar o app pra TV (usando seu certificado Samsung com o DUID dela):

1. *(Opcional)* Se quiser, edite `samsung-h5000f/app/config.js` pra colocar sua cidade, idioma ou unidade de temperatura.
2. Empacote a pasta `samsung-h5000f/app/` rodando:
   ```bash
   python samsung-h5000f/preparar.py
   ```
3. Assine o `.wgt` gerado com o seu certificado Samsung (pelo Tizen Studio ou extensão Tizen do VS Code) e instale na TV.

Depois de instalado, pode desligar o PC — o serviço interno já sobe direto na TV.

---

## 📱 Personalizando pelo celular (sem PC)

1. Na TV, abra **Configurações → Fotos, Vídeos e Wallpaper (QR)**.
2. Aponte a câmera do celular pro QR Code pra abrir o painel.
3. Tudo o que você mudar já salva direto na memória interna da TV:
   - **Fotos, GIFs e vídeos:** envia sem perder qualidade e dá pra clicar na estrela (`★`) pra fixar uma mídia na tela inicial ou deixar passando todas.
   - **Wallpaper e relógios:** ajusta escurecimento, desfoque, fontes, cores, contorno, sombra e posição vendo a prévia ali mesmo.
   - **Stand-by e energia:** ajusta tempos, brilho e tem botão pra testar o stand-by na hora.
   - **Caixinha Spotify (botão `0`):** vem com o nome padrão **Minha TV** (dá pra renomear). Na primeira vez, é só vincular sua conta rapidinho em `spotify.com/pair`.

### Privacidade e uso em várias TVs

O painel web ([peusucodemanga.github.io/FMTV-StandBy/painel/](https://peusucodemanga.github.io/FMTV-StandBy/painel/)) funciona igual ao **WhatsApp Web**: todo mundo abre a mesma página estática, mas **cada TV é 100% isolada**.

- Quem abrir o link sem escanear um QR Code ativo vê só uma tela bloqueada.
- Quando você abre o QR na TV, ela cria uma sessão temporária com **criptografia ponta-a-ponta (AES-256-GCM)** cuja chave fica só no `#` do QR Code (nunca passa por nenhum servidor).
- A sessão expira sozinha em **15 minutos** (ou na hora clicando em **Encerrar acesso**) — e fora da tela do QR, a ponte fica totalmente desligada.

---

<details>
<summary><strong>🔧 Curioso pra ver como funciona por dentro?</strong></summary>

- **Zero dependências externas:** o serviço de fundo na TV (`samsung-h5000f/app/service/`) foi escrito em Node.js puro rodando dentro de um `<tizen:service>`, com `0` pacotes npm pra consumir o mínimo de RAM possível.
- **Servidor só em loopback:** roda exclusivamente em `127.0.0.1:8765` (nenhuma porta aberta na rede local), com checagem de origem/CSRF e validação dos arquivos enviados.
- **Spotify Connect feito do zero em JS:** implementa o protocolo do Spotify direto no Node.js da TV (`spotify-core.js`, `spotify-speaker.js`, `shannon.js`, `proto.js`), descriptografando o áudio Ogg Vorbis em tempo real direto pro `<audio>` da TV.
- **Fallback opcional pelo PC:** se alguém ainda quiser usar o modo antigo pelo PC na rede local, o `python samsung-h5000f/standby-server.py` continua aqui no repo.

</details>

---

## 🤝 Créditos e Licença

A base toda é do projeto original [Free My TV](https://github.com/simbasjungles/free-my-tv). Este fork mantém a mesma **Licença MIT** em [`LICENSE`](LICENSE).

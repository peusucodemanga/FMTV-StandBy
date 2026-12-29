# FMTV-StandBy

[![English](https://img.shields.io/badge/lang-English-1f6feb?style=flat-square)](README.md)
[![Português (BR)](https://img.shields.io/badge/lang-Português%20(BR)-168c63?style=flat-square)](README.pt-BR.md)
[![Samsung Tizen](https://img.shields.io/badge/Samsung-Tizen%203.0%2B-1428a0?style=flat-square)](samsung-h5000f/app/config.xml)
[![Version](https://img.shields.io/badge/version-v4.0.5-4aa3ff?style=flat-square)](samsung-h5000f/app/config.xml)
[![License: MIT](https://img.shields.io/badge/License-MIT-lightgrey?style=flat-square)](LICENSE)

Hey! I built this fork on top of [Free My TV](https://github.com/simbasjungles/free-my-tv) to customize my Samsung TV (**UN32H5000FGXZD / Tizen**) and ended up turning it into an ad-free home screen with animated wallpapers, a proper Standby mode, custom clocks, and a built-in Spotify Connect speaker — **all running 100% inside the TV, with no PC needed**.

---

## ✨ What it does

- **Live wallpapers on the home screen:** supports photos, GIFs, and MP4/WebM videos in original quality, with theme-aware dimming, blur, fit options, and a clean screen while loading.
- **Better Standby mode:** plays your own photos, GIFs, or videos with quick remote controls — `↑` / `↓` switches media and `←` / `→` adjusts brightness in two stages (dims only the background down to 10% first, and only then dims the clock).
- **Custom clocks (Home & Standby):** customize the Home screen clock and Standby clock separately (or copy one to the other) — font, bold, size, position, color, outline, shadow/glow, and card style, all with live preview on your phone.
- **Built-in Spotify speaker (button `0`):** turns your TV into a Spotify Connect speaker (**100% on the TV, no PC**), sending audio straight to the TV speakers without ever opening the slow official Spotify TV app. Even works while Standby is on, and auto-pauses when you switch to another app.
- **Phone control panel via QR Code:** scan a QR code on the TV to send photos/videos and tweak everything from your phone — no PC, no app to install, and no open ports on your local network.
- **Quality-of-life extras:** numeric shortcuts `1`–`9` linked to your favorite apps (or HDMI inputs), smart Home button lock that still respects physical remote buttons (like Netflix, Prime Video, Globoplay, and Settings), Eco Mode, and a Lightweight Mode made to stay snappy even on low-RAM TVs (tested on 832 MB RAM).

---

## 🎮 Remote shortcuts

| Button | Action |
| :--- | :--- |
| **`0`** | Turn the TV Spotify speaker ON/OFF (works on Home and in Standby) |
| **`1` – `9`** | Open your favorite apps `#1`–`#9` (or any app/HDMI input you set in Settings) |
| **`↑` / `↓`** *(in Standby)* | Switch to the previous / next photo, GIF, or video |
| **`←` / `→`** *(in Standby)* | Dim background first (`100%` → `10%`), then dim the clock (`100%` → `10%`) |
| **`Play/Pause` · `Next` · `Prev`** | Control Spotify playback straight from the TV remote |
| **`Home`** | Always brings you back to Free My TV *(Samsung's stock Smart Hub is still available in Settings)* |

---

## 📺 How to install on your Samsung TV

You only need a PC once to package and install the app (using your own Samsung Tizen certificate with your TV's DUID):

1. *(Optional)* Edit `samsung-h5000f/app/config.js` if you want to change the default city, language, or temperature unit.
2. Package `samsung-h5000f/app/` by running:
   ```bash
   python samsung-h5000f/preparar.py
   ```
3. Sign the generated `.wgt` file with your Samsung certificate (Tizen Studio or VS Code Tizen Extension) and install it on your TV.

After that, you can shut your PC off — everything runs right inside the TV.

---

## 📱 Customizing from your phone (no PC)

1. On the TV, go to **Settings → Fotos, Vídeos e Wallpaper (QR)**.
2. Point your phone camera at the QR code to open the control panel.
3. Everything you change saves directly to the TV's internal storage:
   - **Photos, GIFs & videos:** upload in original quality and tap `★` to pin a favorite as your Home wallpaper (or let them cycle).
   - **Home wallpaper & clocks:** tweak dimming, blur, fonts, colors, outline, shadows, and positions while seeing a live preview.
   - **Standby & Eco Mode:** set timers, brightness, or tap a button to preview Standby immediately.
   - **Spotify speaker (button `0`):** defaults to **Minha TV** (you can rename it). On first use, just link your account once at `spotify.com/pair`.

### Privacy & multiple TVs

The web panel ([peusucodemanga.github.io/FMTV-StandBy/painel/](https://peusucodemanga.github.io/FMTV-StandBy/painel/)) works just like **WhatsApp Web**: everyone opens the same static page, but **each TV is completely isolated**.

- Opening the link without scanning an active QR code just shows a locked screen.
- Whenever you open the QR screen on your TV, it creates a temporary session with **end-to-end encryption (AES-256-GCM)** whose key stays only in the `#` part of the QR URL (never sent to any server).
- The session closes on its own after **15 minutes** (or right away when you hit **Encerrar acesso**), and when the QR screen isn't open, the bridge stays completely off.

---

<details>
<summary><strong>🔧 Curious how it works under the hood?</strong></summary>

- **Zero external dependencies:** the entire on-TV background service (`samsung-h5000f/app/service/`) is written in pure Node.js running inside a `<tizen:service>`, with `0` npm packages so it stays light on low-RAM TVs.
- **Loopback-only local server:** binds strictly to `127.0.0.1:8765` (no LAN ports exposed) with CSRF/Origin checks and magic-byte validation for media uploads.
- **Custom Spotify Connect stack:** implements the Spotify Connect protocol directly in Node.js (`spotify-core.js`, `spotify-speaker.js`, `shannon.js`, `proto.js`), decrypting Ogg Vorbis streams on the fly straight to the TV's `<audio>` element.
- **Optional PC fallback:** if you still want the older local-network PC mode, `python samsung-h5000f/standby-server.py` is still in the repo.

</details>

---

## 🤝 Credits & License

Built on top of the original [Free My TV](https://github.com/simbasjungles/free-my-tv) project. Same **MIT License** in [`LICENSE`](LICENSE).

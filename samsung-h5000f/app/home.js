/*
 * The home screen for web-app TVs (LG webOS, Samsung Tizen), with the Android app's design and behavior (HomeView):
 *  - top: the "For You" title and the tabs (Explore, Movies, Shows); icon-only glass buttons at the right (Live TV,
 *    HDMI Inputs, Settings) and the crypto quotes at the end of the tab row;
 *  - three picks for this hour in the selected tab; the background is the focused one's photo, blurred, almost white;
 *  - the glass shelf with the apps; ↓ opens the drawer (inputs, shortcuts, weather, prices); ↑ or Back closes it;
 *  - a night look from sunset to sunrise; a screensaver after a few idle minutes.
 * The remote's arrows, OK and Back move the focus; a pointer (LG's Magic Remote) focuses what it points at.
 */
(function () {
  'use strict';

  function $(id) { return document.getElementById(id); }

  function el(tag, cls, parent, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    if (parent) parent.appendChild(e);
    return e;
  }

  function sym(name, parent, size) {
    var s = el('span', 'sym', parent);
    s.style.webkitMaskImage = 'url(symbols/' + name + '.png)';
    s.style.maskImage = 'url(symbols/' + name + '.png)';
    if (size) { s.style.width = size + 'px'; s.style.height = size + 'px'; }
    return s;
  }

  function coin(i, parent) {
    var c = window.COINS && window.COINS[i];
    if (!c) return;
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    // Old WebKit (Tizen 2) draws an SVG without them at 300×150; the CSS still sets the size everywhere it's shown.
    svg.setAttribute('width', '15');
    svg.setAttribute('height', '15');
    for (var k = 0; k < c.length; k++) {
      var p = document.createElementNS(ns, 'path');
      p.setAttribute('d', c[k]);
      p.setAttribute('fill-rule', 'evenodd');
      svg.appendChild(p);
    }
    parent.appendChild(svg);
  }

  function hasClass(e, c) { return (' ' + e.className + ' ').indexOf(' ' + c + ' ') >= 0; }
  function setClass(e, c, on) {
    if (!e) return;
    if (on && !hasClass(e, c)) e.className = (e.className + ' ' + c).replace(/^\s+/, '');
    else if (!on && hasClass(e, c)) e.className = (' ' + e.className + ' ').replace(' ' + c + ' ', ' ').replace(/^\s+|\s+$/g, '');
  }

  var stage = $('stage'), body = document.body;

  /**
   * The 1920 × 1080 stage fills the window (on the TV it already is 1920 × 1080). A TV's window only gets shorter for
   * the keyboard (Samsung's resizes it while the city or key field has focus): there the stage keeps its width and the
   * keyboard covers its bottom, as in other apps. Fitted to the short window, it shrank into the top left beside a white
   * band (#399).
   */
  function fit() {
    var s = TV.name !== 'browser' ? window.innerWidth / 1920 : Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
    stage.style.webkitTransform = stage.style.transform = s === 1 ? '' : 'scale(' + s + ')';
  }

  // MARK: - Right to left

  // In a right-to-left language (Arabic) the screen is mirrored: x is the distance from the start edge, which is the
  // left one in English and the right one in Arabic. The arrows follow it (move), and the stylesheet's .rtl rules
  // mirror what isn't placed here.
  var rtl = false;

  function direction() {
    rtl = I18N.rtl;
    setClass(body, 'rtl', rtl);
    document.documentElement.dir = rtl ? 'rtl' : 'ltr';
  }

  /** x pixels in from the start edge. */
  function startAt(node, x) {
    node.style.left = rtl ? 'auto' : x + 'px';
    node.style.right = rtl ? x + 'px' : 'auto';
  }

  /** x pixels in from the end edge. */
  function endAt(node, x) {
    node.style.left = rtl ? x + 'px' : 'auto';
    node.style.right = rtl ? 'auto' : x + 'px';
  }

  /** The arrow of a row that goes on (Search, Save): it points the way forward, which is left when mirrored. */
  function forward(parent) {
    var arrow = sym('chevron_right', parent);
    if (rtl) arrow.style.webkitTransform = arrow.style.transform = 'scaleX(-1)';
    return arrow;
  }

  /** A slide of x pixels toward the end edge, as a transform. */
  function slide(node, x) {
    node.style.webkitTransform = node.style.transform = 'translateX(' + (rtl ? -x : x) + 'px)';
  }

  // MARK: - Apps on the shelf

  /** Shelf apps in this order when installed, like the Android app: key, LG app id, name on the TV, brand gradient. */
  var SHELF = [
    ['netflix', /^netflix$/, /netflix/i, ['#0A0A0A', '#000000']],
    ['youtube', /youtube/, /^youtube$/i, ['#1C1C1E', '#09090A']],
    ['prime', /^amazon$/, /prime video|^amazon( instant)? video$/i, ['#2AA8FF', '#0A68D4']],   // not Amazon Alexa
    ['disney', /disney/, /disney/i, ['#173584', '#08143F']],
    ['max', /hbo|wbd/, /^(hbo )?max$|hbo max/i, ['#5C30E8', '#221684']],
    ['appletv', /appletv|apple\.tv/, /apple tv/i, ['#1C1C1E', '#000000']],
    ['hulu', /^hulu/, /hulu/i, ['#1CE783', '#0B8F4E']],
    ['paramount', /paramount|cbs/, /paramount/i, ['#0064FF', '#002A86']],
    ['peacock', /peacock/, /peacock/i, ['#1C1C1E', '#000000']],
    ['nfl', /nfl/, /^nfl/i, ['#013369', '#00163D']],
    ['globoplay', /globoplay/, /globoplay/i, ['#FF8A1F', '#FF2D5A']],
    ['jellyfin', /jellyfin/i, /jellyfin/i, ['#AA5CC3', '#00A4DC']],
    ['spotify', /spotify/, /spotify/i, ['#1DB954', '#0F7A36']]
  ];
  // Apps shown at once, as on Android: 8 (today's smallest tiles, 178 wide); the shelf scrolls for the rest. The
  // built-in list keeps 8 too.
  var SHELF_VISIBLE = 8, FEW_APPS = 8;

  function shelfKey(app) {
    for (var i = 0; i < SHELF.length; i++) if (SHELF[i][1].test(app.id) || SHELF[i][2].test(app.title)) return SHELF[i];
    return null;
  }

  function darken(hex, f) {
    var m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return '#161618';
    var n = parseInt(m[1], 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return 'rgb(' + Math.round(r * f) + ',' + Math.round(g * f) + ',' + Math.round(b * f) + ')';
  }

  /** A name that fits the tile on one line (the font shrinks for long names). */
  function wordFit(title, width, max) {
    return Math.max(18, Math.min(max, Math.floor(width * 0.8 / (Math.max(4, title.length) * 0.56))));
  }

  // MARK: - Logos

  // The TV's icons are small squares with their own background (white behind Netflix, black behind Max). Like the
  // Android app does with the TV art, the logo is lifted off it once: the background goes transparent and the rest is
  // cropped to the logo, which then fills the tile on the brand's color.
  var lifted = {};   // icon url -> {src, bg: [r, g, b], ink: luminance histogram} or false (keep the icon as it is)
  var LIFT_SIZE = 240;

  // sRGB (0-255) to linear light, computed once: lift() needs it for every pixel, and old TVs are slow at Math.pow.
  var LINEAR = [];
  for (var li = 0; li < 256; li++) LINEAR[li] = li <= 10 ? li / 255 / 12.92 : Math.pow((li / 255 + 0.055) / 1.055, 2.4);

  /** Relative luminance (0-1) of an sRGB color (whole numbers, as read from the canvas). */
  function luminance(r, g, b) {
    return 0.2126 * LINEAR[r] + 0.7152 * LINEAR[g] + 0.0722 * LINEAR[b];
  }

  function rgbOf(color) {
    var m = /^#?([0-9a-f]{6})$/i.exec(color || '');
    if (m) { var n = parseInt(m[1], 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
    m = /rgb\((\d+),\s*(\d+),\s*(\d+)\)/.exec(color || '');
    return m ? [+m[1], +m[2], +m[3]] : [0, 0, 0];
  }

  /**
   * The background of an icon whose edges change smoothly instead of being one color (Disney+'s and SkyShowtime's
   * gradients, Vodafone TV's vignette, Movistar Plus+'s grey to black on a 2019 Q70R): the colors along its four edges,
   * a little inside, for a Coons patch between them (patch()). null when an edge is clear or jumps: a picture, not a
   * background.
   */
  function ramp(px, w, h, inset) {
    var N = 16, x0 = inset, x1 = w - 1 - inset, y0 = inset, y1 = h - 1 - inset;
    if (x1 - x0 < N || y1 - y0 < N) return null;
    var sum = [0, 0, 0];
    function side(xa, ya, xb, yb) {   // N + 1 colors from (xa, ya) to (xb, yb)
      var out = [], prev = null;
      for (var s = 0; s <= N; s++) {
        var i = (Math.round(ya + s / N * (yb - ya)) * w + Math.round(xa + s / N * (xb - xa))) * 4;
        if (px[i + 3] < 250) return null;
        var c = [px[i], px[i + 1], px[i + 2]];
        if (prev && Math.max(Math.abs(c[0] - prev[0]), Math.abs(c[1] - prev[1]), Math.abs(c[2] - prev[2])) > 48) return null;
        sum[0] += c[0]; sum[1] += c[1]; sum[2] += c[2];
        out.push(prev = c);
      }
      return out;
    }
    var top = side(x0, y0, x1, y0), bottom = side(x0, y1, x1, y1), left = side(x0, y0, x0, y1), right = side(x1, y0, x1, y1);
    if (!top || !bottom || !left || !right) return null;
    // Each column's top and bottom colors, each row's left and right ones, and where it sits between the edges (0-1).
    function spread(edge, n, a, b) {
      var out = [], at = [];
      for (var z = 0; z < n; z++) {
        var t = Math.max(0, Math.min(1, (z - a) / (b - a))), f = t * N, s = Math.min(N - 1, Math.floor(f)), r = f - s;
        for (var c = 0; c < 3; c++) out.push(edge[s][c] + (edge[s + 1][c] - edge[s][c]) * r);
        at.push(t);
      }
      return {rgb: out, at: at};
    }
    var cols = spread(top, w, x0, x1), colsB = spread(bottom, w, x0, x1), rows = spread(left, h, y0, y1);
    var corners = [];
    for (var c = 0; c < 3; c++) {
      corners.push((top[0][c] + left[0][c]) / 2, (top[N][c] + right[0][c]) / 2,
        (bottom[0][c] + left[N][c]) / 2, (bottom[N][c] + right[N][c]) / 2);
    }
    var n = 4 * (N + 1);
    return {t: cols.rgb, b: colsB.rgb, l: rows.rgb, r: spread(right, h, y0, y1).rgb, u: cols.at, v: rows.at,
      corners: corners, mean: [Math.round(sum[0] / n), Math.round(sum[1] / n), Math.round(sum[2] / n)]};
  }

  /** Channel c of ramp()'s background at (x, y): the edges blended in, less the corners counted twice. */
  function patch(g, x, y, c) {
    var u = g.u[x], v = g.v[y], k = c * 4;
    return (1 - v) * g.t[x * 3 + c] + v * g.b[x * 3 + c] + (1 - u) * g.l[y * 3 + c] + u * g.r[y * 3 + c] -
      ((1 - u) * (1 - v) * g.corners[k] + u * (1 - v) * g.corners[k + 1] + (1 - u) * v * g.corners[k + 2] +
        u * v * g.corners[k + 3]);
  }

  function lift(img) {
    var w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return false;
    var f = Math.min(1, LIFT_SIZE / Math.max(w, h));
    w = Math.max(1, Math.round(w * f));
    h = Math.max(1, Math.round(h * f));
    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var g = canvas.getContext('2d');
    var data;
    try {
      g.drawImage(img, 0, 0, w, h);
      data = g.getImageData(0, 0, w, h);
    } catch (e) {
      return false;   // a TV that doesn't let the page read its icons
    }
    var px = data.data;
    // The background: the most common color a little inside the edges (rounded icons have transparent corners).
    var votes = {}, best = null, bestN = 0, inset = Math.round(Math.min(w, h) * 0.08);
    for (var s = 0; s < 64; s++) {
      var t = s % 16 / 16, side = s >> 4;
      var x = side < 2 ? Math.round(inset + t * (w - 2 * inset)) : side === 2 ? inset : w - 1 - inset;
      var y = side < 2 ? (side === 0 ? inset : h - 1 - inset) : Math.round(inset + t * (h - 2 * inset));
      var i = (y * w + x) * 4;
      var key = px[i + 3] < 128 ? 'clear' : (px[i] >> 4) + ',' + (px[i + 1] >> 4) + ',' + (px[i + 2] >> 4);
      votes[key] = (votes[key] || 0) + 1;
      if (votes[key] > bestN) { bestN = votes[key]; best = key === 'clear' ? null : [px[i], px[i + 1], px[i + 2]]; }
    }
    // Not one color all along the edge: a gradient or a vignette, taken away pixel by pixel when it's smooth. Against
    // its near-black end, a pixel a few levels darker isn't ink (Movistar Plus+'s last rows, HBO Max's vignette).
    var grad = bestN < 64 ? ramp(px, w, h, inset) : null, under = [0, 0, 0], dark = grad ? 64 : 1;
    if (grad) best = grad.mean;
    var minX = w, minY = h, maxX = -1, maxY = -1, ink = [0, 0, 0, 0, 0, 0, 0, 0], inkSum = 0;
    for (var p = 0; p < w * h; p++) {
      var j = p * 4, a = px[j + 3] / 255;
      if (best) {
        // color to alpha: how far each channel is from the background, as a share of how far it could go, so the
        // anti-aliased edges come out as the logo's color, partly clear, without a fringe of the background
        var k = 0, c;
        for (c = 0; c < 3; c++) {
          var v = px[j + c], o = under[c] = grad ? patch(grad, p % w, (p / w) | 0, c) : best[c];
          k = Math.max(k, v > o ? (v - o) / Math.max(1, 255 - o) : (o - v) / Math.max(dark, o));
        }
        k = Math.max(0, Math.min(1, (k - 0.1) / 0.9));   // compression noise stays clear
        // Outside the edges a gradient was read on, it keeps going (Disney+'s brightens in its last rows): background.
        if (grad && (p % w < inset || p % w >= w - inset || p < inset * w || p >= (h - inset) * w)) k = 0;
        if (k > 0 && k < 1) {
          for (c = 0; c < 3; c++) px[j + c] = Math.max(0, Math.min(255, under[c] + (px[j + c] - under[c]) / k));
        }
        a *= k;
      }
      px[j + 3] = Math.round(a * 255);
      if (a > 0.3) {
        var px0 = p % w, py0 = (p / w) | 0;
        if (px0 < minX) minX = px0;
        if (px0 > maxX) maxX = px0;
        if (py0 < minY) minY = py0;
        if (py0 > maxY) maxY = py0;
        ink[Math.min(7, Math.floor(Math.sqrt(luminance(px[j], px[j + 1], px[j + 2])) * 8))] += a;
        inkSum += a;
      }
    }
    // Nothing left, or nothing taken away (a picture rather than a logo on a background): keep the icon.
    if (maxX < 0 || (maxX - minX > w * 0.96 && maxY - minY > h * 0.96)) return false;
    var crop = document.createElement('canvas');
    crop.width = maxX - minX + 1;
    crop.height = maxY - minY + 1;
    g.putImageData(data, 0, 0);
    crop.getContext('2d').drawImage(canvas, minX, minY, crop.width, crop.height, 0, 0, crop.width, crop.height);
    for (var b = 0; b < 8; b++) ink[b] /= inkSum;
    try {
      return {src: crop.toDataURL('image/png'), bg: best, ink: ink};
    } catch (e2) {
      return false;
    }
  }

  /**
   * Share of the logo that hardly shows on a tile of this luminance (YouTube's black type on a dark tile). Each bin
   * of the histogram holds the ink whose square-root luminance falls in it.
   */
  function unseen(ink, tileLum) {
    var share = 0;
    for (var b = 0; b < 8; b++) {
      var l = Math.pow((b + 0.5) / 8, 2);
      if ((Math.max(l, tileLum) + 0.05) / (Math.min(l, tileLum) + 0.05) < 1.8) share += ink[b];
    }
    return share;
  }

  function paint(box, top, bottom) {
    box.style.background = '-webkit-linear-gradient(top, ' + top + ', ' + bottom + ')';
    box.style.background = 'linear-gradient(' + top + ', ' + bottom + ')';
  }

  /** A color that is clearly a hue (Crunchyroll's orange), not black, white or a gray. */
  function colorful(rgb) {
    return Math.max(rgb[0], rgb[1], rgb[2]) - Math.min(rgb[0], rgb[1], rgb[2]) >= 96;
  }

  /**
   * The logo's box in its own proportions, as large as object-fit: contain draws it. Chrome 38 (webOS 3) ignores
   * object-fit while a tile next to it animates, and the logo stretched to its 70% x 50% box until the move ended.
   * Not laid out yet (a closed sheet): object-fit stays, and fitLogos() runs when the sheet opens.
   */
  function fitLogo(img) {
    var box = img.parentNode, bw = img.offsetWidth, bh = img.offsetHeight, nw = img.naturalWidth, nh = img.naturalHeight;
    if (!box || !bw || !bh || !nw || !nh || img.style.width) return;
    var s = Math.min(bw / nw, bh / nh);
    img.style.width = nw * s / box.offsetWidth * 100 + '%';
    img.style.height = nh * s / box.offsetHeight * 100 + '%';
  }

  function fitLogos(root) {
    var imgs = root.querySelectorAll('img.logo');
    for (var i = 0; i < imgs.length; i++) if (imgs[i].complete) fitLogo(imgs[i]);
  }

  /** own: the tile has the TV's color for the app, not one of SHELF's. */
  function showLogo(img, box, top, bottom, logo, own) {
    img.className = 'logo';
    img.onload = function () { img.onload = null; fitLogo(img); };
    img.src = logo.src;
    if (img.complete) fitLogo(img);
    var a = rgbOf(top), z = rgbOf(bottom);
    var tileLum = (luminance(a[0], a[1], a[2]) + luminance(z[0], z[1], z[2])) / 2;
    // The tile takes the icon's background when the logo only reads on it, and when that background is the brand's
    // color: LG's bgColor isn't always the icon's (Crunchyroll's is black, on an orange icon).
    if (logo.bg && ((own && colorful(logo.bg)) || unseen(logo.ink, tileLum) > 0.35)) {
      var bg = 'rgb(' + logo.bg.join(',') + ')';
      var hex = '#' + ((1 << 24) | (logo.bg[0] << 16) | (logo.bg[1] << 8) | logo.bg[2]).toString(16).slice(1);
      paint(box, bg, darken(hex, 0.93));
    }
  }

  /** An app's face: its logo on its brand color (or its name, when the icon can't be read). */
  function face(app, box, wordSize) {
    var k = shelfKey(app);
    var top = k ? k[3][0] : app.color ? darken(app.color, 0.92) : '#2A2A2E';
    var bottom = k ? k[3][1] : app.color ? darken(app.color, 0.62) : '#161618';
    paint(box, top, bottom);
    var word = el('div', 'word', box, I18N.name(app.title));
    if (wordSize) word.style.fontSize = wordSize + 'px';
    if (app.icon) {
      var img = el('img', '', box), url = app.icon;
      var show = function () {
        if (lifted[url]) { showLogo(img, box, top, bottom, lifted[url], !k); return; }
        if (lifted[url] !== false) {
          img.onload = function () {
            img.onload = null;
            if (lifted[url] === undefined) lifted[url] = lift(img);
            if (lifted[url]) showLogo(img, box, top, bottom, lifted[url], !k);
          };
        }
        img.src = url;
      };
      word.style.visibility = 'hidden';
      img.onerror = function () {
        // The TV's icon didn't load (an LG whose API is on port 3001 lists them as https on its own certificate):
        // our logo where there is one, then the name.
        if (app.logo && url !== app.logo) { url = app.logo; show(); return; }
        if (img.parentNode) img.parentNode.removeChild(img);
        word.style.visibility = '';
      };
      show();
    }
  }

  var apps = [], shelf = [], others = [], inputs = [];

  /** shelf_apps in config.properties: the shelf in that order, by id or name (part of it). */
  var WANTED = (CONFIG.shelfApps || []).map(function (s) { return s.toLowerCase(); });

  function pickShelf() {
    if (WANTED.length && Prefs.shelfConfig() !== WANTED.join(',')) {
      Prefs.set('shelf', null);
      Prefs.set('shelfConfig', WANTED.join(','));
    }
    var chosen = Prefs.shelf(), out = [];
    if (chosen) {
      for (var i = 0; i < chosen.length; i++) {
        for (var j = 0; j < apps.length; j++) if (apps[j].id === chosen[i]) { out.push(apps[j]); break; }   // one tile per id
      }
    } else if (WANTED.length) {
      for (var w = 0; w < WANTED.length; w++) {
        for (var k = 0; k < apps.length; k++) {
          var id = apps[k].id.toLowerCase(), title = apps[k].title.toLowerCase();
          if ((id.indexOf(WANTED[w]) >= 0 || title.indexOf(WANTED[w]) >= 0) && out.indexOf(apps[k]) < 0) { out.push(apps[k]); break; }
        }
      }
      if (!out.length) out = apps.slice(0, FEW_APPS);
    } else {
      for (var s = 0; s < SHELF.length && out.length < FEW_APPS; s++) {
        for (var a = 0; a < apps.length; a++) {
          if ((SHELF[s][1].test(apps[a].id) || SHELF[s][2].test(apps[a].title)) && out.indexOf(apps[a]) < 0) { out.push(apps[a]); break; }
        }
      }
      if (!out.length) out = apps.slice(0, FEW_APPS);
    }
    shelf = out;
    others = apps.filter(function (x) { return shelf.indexOf(x) < 0; });
  }

  // MARK: - Focus

  var Z = {TOP: 'top', CARDS: 'cards', SHELF: 'shelf', DRAWER: 'drawer', APPS: 'apps', SETTINGS: 'settings', EDIT: 'edit', LANG: 'lang', CITY: 'city', KEY: 'key', ABOUT: 'about'};
  var st = {zone: Z.SHELF, top: 0, tab: 0, card: 0, shelf: 0, drawer: 0, grid: 0, row: 0, edit: 0, lang: 0, city: 0, key: 0};
  var cards = [];


  // Local additions for this living room. The catalog never reads another application's private data.
  var editFromBar = false, serviceFocus = '', shelfContext = null;
  var localPicks = [], pinned = [], actionCard = null, actionIndex = 0;
  var labelsBR = {netflix:'Netflix',prime:'Prime Video',disney:'Disney+',max:'HBO Max',appletv:'Apple TV',globoplay:'Globoplay',paramount:'Paramount+',crunchyroll:'Crunchyroll'};
  try {
    var favourites = JSON.parse(localStorage.getItem('h5000.saved.v1') || '[]');
    if (Array.isArray(favourites)) pinned = favourites.filter(function(x){return /^tt\d+$/.test(x);});
  } catch (e) {}
  function collectPicks(){
    var buckets = {}, available = [];
    Object.keys(labelsBR).forEach(function(k){
      if (!Data.appFor(k) || Prefs.serviceOff(k) || Data.kidsPicks) return;
      var items = window.H5000Picks.filter(function(p){return p.app===k && !(Prefs.hideAnimation() && p.animation);});
      if (items.length) {buckets[k]=items; available.push(k);}
    });
    localPicks = [];
    var length=available.reduce(function(n,k){return Math.max(n,buckets[k].length);},0);
    for (var row=0; row<length; row++) {
      available.forEach(function(k){if (buckets[k][row]) localPicks.push(buckets[k][row]);});
    }
    shelfContext = null;
  }
  function selectedService(){
    var a = shelf[st.shelf];
    if (!a) return '';
    var names=Object.keys(labelsBR);
    for (var i=0;i<names.length;i++){
      var k=names[i], installed=Data.appFor(k);
      if (installed && installed.id===a.id && !Prefs.serviceOff(k)) return k;
    }
    return '';
  }
  // Preserve the originating app while browsing its titles. A deliberate
  // selection on the first tab switches to the combined catalogue.
  var shelfPending=0, combined=false, refreshShelf=false;
  function syncShelf(force) {
    if (st.zone!==Z.SHELF || !homeShowsPicks() || Prefs.topClock()) return;
    var id=shelf[st.shelf] ? shelf[st.shelf].id : '+';
    if(id===shelfContext && !force) return;
    clearTimeout(shelfPending); shelfPending=0;
    var previous=shelfContext;
    if(id!==previous) combined=false;
    shelfContext=id;
    var want=combined?'':selectedService();
    function show(){
      shelfPending=0;
      if(st.zone!==Z.SHELF || document.hidden || shelfContext!==id) return;
      if(serviceFocus===want && !refreshShelf) return;
      serviceFocus=want; refreshShelf=false;
      st.tab=0; st.card=0; renderCards();
    }
    if (force || previous===null) show();
    else shelfPending=setTimeout(show,180);
  }
  function wholeCatalogue(){
    combined=true; serviceFocus=''; st.card=0; st.tab=0;
    renderCards(); updateFocus();
  }
  var BADGE_INFO = {
    netflix:     { icon: 'icons/netflix.svg',       bg: '#0D0D0F', txt: 'N' },
    prime:       { icon: 'icons/prime.png',         bg: '#0E73E6', txt: 'Prime' },
    disney:      { icon: '',                        bg: '#13317C', txt: 'Disney+' },
    max:         { icon: 'icons/max.svg',           bg: '#3B1FA8', txt: 'Max' },
    appletv:     { icon: 'icons/appletv.svg',       bg: '#161618', txt: 'tv+' },
    globoplay:   { icon: '',                        bg: '#E83A3A', txt: 'globo' },
    paramount:   { icon: 'icons/paramountplus.svg', bg: '#0056DF', txt: 'P+' },
    crunchyroll: { icon: 'icons/crunchyroll.svg',   bg: '#F47521', txt: 'CR' }
  };
  function addCardAppBadge(imgBox, p) {
    if (!imgBox || !p || !p.app) return;
    var info = BADGE_INFO[p.app];
    var appObj = Data.appFor(p.app);
    var badge = el('div', 'cardAppBadge', imgBox);
    badge.style.background = info ? info.bg : '#141B29';
    var src = (info && info.icon) || (appObj && appObj.icon) || '';
    if (src) {
      var im = el('img', '', badge);
      im.alt = (appObj && appObj.title) || p.app;
      im.onerror = function () {
        if (im.parentNode) im.parentNode.removeChild(im);
        el('span', 'badgeTxt', badge, (info && info.txt) || (appObj && appObj.title) || p.app);
      };
      im.src = src;
    } else {
      el('span', 'badgeTxt', badge, (info && info.txt) || (appObj && appObj.title) || p.app);
    }
  }
  function listing(kind) {
    var key=serviceFocus, live=Data.picks(kind).slice(), locals=localPicks.filter(function(p){return !kind || p.kind===kind;});
    var all=live.concat(locals);
    if (key && !all.some(function(p){return p.app===key;})) key='';
    var priority=[], normal=[], positions=Object.create(null);
    // Local metadata preserves "Salvar na TV". Merge an online result only
    // when it points to the same title, kind, service and compatible year.
    function titleKey(p){
      var year=(String(p.meta||'').match(/\b(?:19|20)\d\d\b/)||[''])[0];
      return [p.app,p.kind,(p.title||'').trim().toLowerCase(),year].join('|');
    }
    var localIndex=Object.create(null);
    locals.forEach(function(p){localIndex[titleKey(p)]=p;});
    all.forEach(function(p) {
      if(key && p.app!==key)return;
      var match=localIndex[titleKey(p)];
      if(match && p.source!=='local' && !p.mine && !p.tag) p=match;
      var id=[p.source,p.kind,p.id,p.app].join('|');
      if(positions[id])return;
      positions[id]=true;
      if(p.source==='local' && pinned.indexOf(p.id)>=0)priority.push(p);else normal.push(p);
    });
    priority.sort(function(a,b){return pinned.indexOf(a.id)-pinned.indexOf(b.id);});
    $('title').textContent=key?'Sugestões · '+labelsBR[key]:'Filmes e séries';
    var first=$('tabs').firstChild;
    if(first) first.textContent=serviceFocus?'Ver todos':'Destaques';
    return priority.concat(normal);
  }
  function safeCssUrl(u) {
    var s = String(u || '').trim();
    if (!s || /["'()\r\n\\]/.test(s)) return '';
    if (/^(https?:\/\/|data:image\/[a-zA-Z0-9.+-]+;base64,|art\/|standby\/)/.test(s)) return s;
    return '';
  }
  function optionsFor(p){
    actionCard=p;actionIndex=0;
    $('pickTitle').textContent=p.title;
    $('pickMeta').textContent=p.meta;
    var bgU = safeCssUrl(p.backdrop);
    $('pickPhoto').style.backgroundImage = bgU ? ('linear-gradient(0deg,rgba(9,14,25,.96),transparent 85%),url("'+bgU+'")') : 'linear-gradient(0deg,rgba(9,14,25,.96),#142038)';
    $('goService').textContent='Abrir '+labelsBR[p.app];
    $('saveLocal').textContent=(pinned.indexOf(p.id)<0?'＋ Salvar na TV':'Remover dos salvos');
    $('pickHint').textContent='Procure o título no app. A disponibilidade depende do catálogo e do seu plano.';
    setClass($('choice'),'shown',true); drawChoice();
  }
  function drawChoice(){
    setClass($('goService'),'active',actionIndex===0);
    setClass($('saveLocal'),'active',actionIndex===1);
  }
  function dismissChoice(){actionCard=null;setClass($('choice'),'shown',false);}
  function actChoice(){
    var p=actionCard;
    if(!p)return;
    dismissChoice();
    if(!actionIndex){
      var service=Data.appFor(p.app);
      if(service) launcher(service.id,service.title)();
      else toast('App indisponível nesta TV.');
      return;
    }
    var idx=pinned.indexOf(p.id), next=pinned.slice();
    if(idx>=0)next.splice(idx,1);else next.unshift(p.id);
    try{localStorage.setItem('h5000.saved.v1',JSON.stringify(next));}
    catch(e){toast('Não foi possível gravar. Sua lista foi mantida.');return;}
    pinned=next;
    if(window.StandbyMgr)window.StandbyMgr.backupTvPrefs();
    cards=[];
    renderCards();
    for(var i=0;i<cards.length;i++)if(cards[i].id===p.id)st.card=i;
    updateFocus();toast(idx>=0?'Removido dos salvos':'Salvo no início das sugestões');
  }

  // MARK: - Samsung Native Power/ScreenSaver API, Eco Mode (10 min) & Auto Power-Off (20 min)
  var ecoOn = false, ecoFadeTimer = 0, ecoClockTimer = 0, clockSecTimer = 0, homeSecTimer = 0;
  var powerOffSent = false, lastAppsLoadAt = 0;
  var saverHudTimer = 0, saverStepFn = null;

  function setTVScreenSaver(allow) {
    try {
      if (window.webapis && window.webapis.appcommon && window.webapis.appcommon.setScreenSaver) {
        var state = allow
          ? window.webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_ON
          : window.webapis.appcommon.AppCommonScreenSaverState.SCREEN_SAVER_OFF;
        window.webapis.appcommon.setScreenSaver(state, function () {}, function () {});
      }
    } catch (e) {}
  }

  function tryHardwareDim(minDim) {
    try {
      if (window.tizen && window.tizen.power && window.tizen.power.setScreenBrightness) {
        if (minDim) window.tizen.power.setScreenBrightness(0);
        else if (window.tizen.power.restoreScreenBrightness) window.tizen.power.restoreScreenBrightness();
      }
    } catch (e) {}
  }

  function triggerTvPowerOff() {
    if (powerOffSent) return;
    powerOffSent = true;
    var msg = $('ecoMsg');
    if (msg) {
      msg.textContent = 'Desligando a TV…';
      setClass(msg, 'fade', false);
    }
    if (window.StandbyMgr && window.StandbyMgr.requestTvPowerOff) {
      window.StandbyMgr.requestTvPowerOff(function (ok) {
        if (!ok && ecoOn && $('ecoMsg')) {
          $('ecoMsg').textContent = 'Economia máxima · Pareie a TV em Configurações para auto-desligar';
          setClass($('ecoMsg'), 'fade', false);
        }
      });
    }
    try {
      if (window.tizen && window.tizen.power && window.tizen.power.turnScreenOff) {
        window.tizen.power.turnScreenOff();
      }
    } catch (e) {}
  }

  function stopSaverVideos() {
    clearInterval(clockSecTimer);
    clockSecTimer = 0;
    clearTimeout(saverHudTimer);
    saverHudTimer = 0;
    saverStepFn = null;
    var vids = $('saver') ? $('saver').querySelectorAll('video') : [];
    for (var i = 0; i < vids.length; i++) {
      try { vids[i].pause(); vids[i].removeAttribute('src'); vids[i].load(); } catch (e) {}
    }
  }

  function saverBrightnessParts(b) {
    var v = typeof b === 'number' ? Math.max(-80, Math.min(100, Math.round(b))) : 100;
    return { wp: v >= 10 ? v : 10, clk: v >= 10 ? 100 : Math.max(10, 90 + v) };
  }

  function saverBrightnessLabel(b) {
    var p = saverBrightnessParts(b);
    return p.clk < 100 ? ('Fundo 10% · Relógio ' + p.clk + '%') : (p.wp + '%');
  }

  function applySaverBrightness() {
    var SM = window.StandbyMgr;
    var b = SM ? SM.saverBrightness() : 100;
    var p = saverBrightnessParts(b);
    var wpDimOp = ((100 - p.wp) / 100).toFixed(2);
    var sDim = $('saver') ? $('saver').querySelector('.saver-dim') : null;
    if (sDim) sDim.style.opacity = wpDimOp;
    var sClk = $('saver') ? $('saver').querySelector('.clock') : null;
    if (sClk) {
      var baseOp = ((SM ? SM.clockOpacity() : 100) || 100) / 100;
      sClk.style.opacity = (baseOp * (p.clk / 100)).toFixed(3);
    }
    var aDim = $('ambient') ? $('ambient').querySelector('.saver-dim') : null;
    if (aDim) aDim.style.opacity = ((100 - Math.max(10, Math.min(100, b))) / 100).toFixed(2);
  }

  function showSaverHud(text) {
    var host = saverOn ? $('saver') : ambientOn ? $('ambient') : null;
    if (!host) return;
    var hud = host.querySelector('.saver-hud');
    if (!hud) return;
    hud.textContent = text;
    setClass(hud, 'show', true);
    clearTimeout(saverHudTimer);
    saverHudTimer = setTimeout(function () { setClass(hud, 'show', false); }, 1800);
  }

  function adjustSaverBrightness(delta) {
    if (!window.StandbyMgr) return;
    var cur = window.StandbyMgr.saverBrightness();
    if (ambientOn && !saverOn) {
      var nextA = Math.max(10, Math.min(100, Math.max(10, cur) + delta));
      window.StandbyMgr.setSaverBrightness(nextA);
      applySaverBrightness();
      showSaverHud('☀ Brilho ' + nextA + '%');
      return;
    }
    var next = Math.max(-80, Math.min(100, cur + delta));
    window.StandbyMgr.setSaverBrightness(next);
    applySaverBrightness();
    var p = saverBrightnessParts(next);
    if (p.clk < 100) showSaverHud('☀ Papel de parede 10% · Relógio ' + p.clk + '%');
    else if (p.wp === 10) showSaverHud('☀ Papel de parede 10% · Relógio 100%');
    else showSaverHud('☀ Papel de parede ' + p.wp + '%');
  }

  function handleStandbyKey(k) {
    if (ecoOn) return false;
    if (!saverOn && !ambientOn) return false;
    if (k === TV.keys.left) {
      idleAt = Date.now();
      powerOffSent = false;
      adjustSaverBrightness(-10);
      return true;
    }
    if (k === TV.keys.right) {
      idleAt = Date.now();
      powerOffSent = false;
      adjustSaverBrightness(10);
      return true;
    }
    if (saverOn && (k === TV.keys.up || k === TV.keys.down)) {
      idleAt = Date.now();
      powerOffSent = false;
      if (saverStepFn) saverStepFn(k === TV.keys.up ? -1 : 1);
      return true;
    }
    return false;
  }

  function tickEcoClock() {
    clearTimeout(ecoClockTimer);
    ecoClockTimer = 0;
    if (!ecoOn) return;
    var d = new Date();
    var clk = $('ecoClock');
    if (clk) clk.textContent = formatDate('format|h:mm', d.getTime());
    var sh = $('ecoShift');
    if (sh) {
      var m = d.getHours() * 60 + d.getMinutes();
      var dx = Math.round(36 * Math.sin(m * 0.45));
      var dy = Math.round(22 * Math.cos(m * 0.35));
      sh.style.webkitTransform = sh.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
    }
    // Strictly 1 update per minute: zero wasted timers or repaints in Eco Mode!
    var msToNextMin = (60 - d.getSeconds()) * 1000 - d.getMilliseconds() + 250;
    if (msToNextMin < 1000) msToNextMin = 60000;
    ecoClockTimer = setTimeout(tickEcoClock, msToNextMin);
  }

  function enterEcoMode() {
    if (ecoOn) return;
    ecoOn = true;
    closeStandbyQR(false);
    dismissChoice();
    perfFull = false;
    stopHomeBg();
    stopHomeSecTicker();
    hideSaver();
    hideAmbient();
    updateFPS();
    var eco = $('eco'), msg = $('ecoMsg');
    if (msg) {
      msg.textContent = 'Modo Economia de Energia · Pressione qualquer tecla para voltar';
      setClass(msg, 'fade', false);
    }
    if (eco) setClass(eco, 'on', true);
    tickEcoClock();
    clearTimeout(ecoFadeTimer);
    ecoFadeTimer = setTimeout(function () {
      if (ecoOn && $('ecoMsg')) setClass($('ecoMsg'), 'fade', true);
    }, 5000);
    tryHardwareDim(true);
    setTVScreenSaver(true);
  }

  function exitEcoMode() {
    if (!ecoOn) return;
    ecoOn = false;
    powerOffSent = false;
    clearTimeout(ecoFadeTimer);
    clearTimeout(ecoClockTimer);
    ecoClockTimer = 0;
    if ($('eco')) setClass($('eco'), 'on', false);
    tryHardwareDim(false);
    setTVScreenSaver(false);
    idleAt = Date.now();
    updateHomeBg(false);
    startHomeSecTicker();
  }

  // MARK: - Standby Photo/Video/GIF Gallery, Rich Clock Customization & QR Code Sheet
  var standbyOpen = false, standbyBtn = 0, standbyEditing = false, standbyPoll = 0;

  var TEXT_PALETTE = [
    ['#FFFFFF', 'Branco'], ['#111318', 'Preto'], ['#FFE08A', 'Dourado'], ['#9FD8FF', 'Azul gelo'],
    ['#7CF5C8', 'Verde menta'], ['#FF85C8', 'Rosa neon'], ['#C6A4FF', 'Lavanda'],
    ['#FF6B6B', 'Coral'], ['#FFA95E', 'Laranja'], ['#52F2FF', 'Ciano']
  ];
  var STROKE_PALETTE = [
    ['#000000', 'Preto'], ['#FFFFFF', 'Branco'], ['#2B95FF', 'Azul neon'], ['#FF3B9A', 'Rosa neon'],
    ['#F5B942', 'Dourado'], ['#9B5CFF', 'Roxo'], ['#28E69A', 'Verde neon'], ['#E63946', 'Vermelho']
  ];

  function colorName(palette, hex) {
    var up = String(hex || '').toUpperCase();
    for (var i = 0; i < palette.length; i++) if (palette[i][0] === up) return palette[i][1];
    return up || 'Personalizada';
  }
  function stepColor(palette, cur, d) {
    var up = String(cur || '').toUpperCase(), idx = -1;
    for (var i = 0; i < palette.length; i++) if (palette[i][0] === up) { idx = i; break; }
    if (idx < 0) return palette[0][0];
    return palette[(idx + (d || 1) + palette.length) % palette.length][0];
  }

  function standbyModeLabel(m) {
    return m === 'clock' ? 'Apenas relógio' : m === 'picks' ? 'Filmes e séries' : 'Minhas mídias';
  }
  function standbyIdleLabel(min) {
    return !min ? 'Desligado' : min === 1 ? '1 minuto' : min + ' minutos';
  }
  function standbyIntervalLabel(sec) {
    return sec >= 60 ? '1 minuto' : sec + ' segundos';
  }
  function mediaDurLabel(sec) {
    if (!sec) return 'Contínuo';
    return sec >= 60 ? (Math.round(sec / 60) + ' min') : (sec + ' s');
  }
  function clockStyleLabel(v) {
    return v === 'dark' ? 'Fundo escuro' : v === 'none' ? 'Sem fundo' : v === 'outline' ? 'Moldura fina' : v === 'pill' ? 'Pílula' : v === 'neon' ? 'Borda neon' : 'Vidro';
  }
  function clockFontLabel(v) {
    return v === 'serif' ? 'Clássica (Serif)' : v === 'mono' ? 'Digital (Mono)' : v === 'bold' ? 'Impacto (Condensada)' : v === 'thin' ? 'Ultra fina' : v === 'round' ? 'Arredondada' : 'Moderna';
  }
  function clockTimeWeight(font, isBold) {
    if (isBold) return font === 'bold' ? '800' : '700';
    if (font === 'thin') return '200';
    if (font === 'modern') return '300';
    return '400';
  }
  var CLOCK_SIZES = ['xxs', 'xs', 'small', 'medium', 'ml', 'large', 'xlarge', 'xxl'];
  function clockSizeLabel(v) {
    return v === 'xxs' ? 'Mínimo' : v === 'xs' ? 'Muito pequeno' : v === 'small' ? 'Pequeno'
      : v === 'ml' ? 'Médio-grande' : v === 'large' ? 'Grande' : v === 'xlarge' ? 'Gigante' : v === 'xxl' ? 'Mega' : 'Médio';
  }
  function clockPosLabel(v) {
    return v === 'br' ? 'Inferior direito' : v === 'cl' ? 'Centro esquerdo' : v === 'cr' ? 'Centro direito'
      : v === 'tl' ? 'Superior esquerdo' : v === 'tr' ? 'Superior direito' : v === 'center' ? 'Centro' : 'Inferior esquerdo';
  }
  function clockStrokeLabel(v) {
    return !v ? 'Sem contorno' : v <= 1 ? 'Fino (1 px)' : v <= 2 ? 'Médio (2 px)' : v <= 4 ? 'Grosso (4 px)' : 'Extra grosso (6 px)';
  }
  function clockShadowLabel(v) {
    return v === 'none' ? 'Nenhuma' : v === 'strong' ? 'Sombra forte' : v === 'glow' ? 'Brilho neon' : 'Sombra suave';
  }
  function stepList(arr, cur, d) {
    var i = arr.indexOf(cur);
    if (i < 0) i = 0;
    return arr[(i + (d || 1) + arr.length) % arr.length];
  }

  function clockDateSizeLabel(v) {
    return v === 'xxs' ? 'Mínima' : v === 'xs' ? 'Muito pequena' : v === 'small' ? 'Pequena'
      : v === 'ml' ? 'Média-grande' : v === 'large' ? 'Grande' : v === 'xlarge' ? 'Extra grande' : v === 'xxl' ? 'Mega' : 'Média';
  }
  function clockDateWeightLabel(v) {
    return v <= 300 ? 'Fina' : v <= 500 ? 'Normal' : v <= 600 ? 'Média' : v <= 700 ? 'Grossa (Negrito)' : 'Extra grossa';
  }
  function outerOutlineShadow(radius, color) {
    if (!radius || radius <= 0) return '';
    // Crisp 8-direction ring strictly OUTSIDE the glyph (no muddy 16-layer GPU overdraw)
    var r = Math.round(radius * 10) / 10;
    var dirs = [[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,-1],[-1,1],[1,1]];
    var parts = [];
    for (var i = 0; i < dirs.length; i++) {
      parts.push((dirs[i][0] * r) + 'px ' + (dirs[i][1] * r) + 'px 0 ' + color);
    }
    return parts.join(', ');
  }

  function clockSettingsRows() {
    var SM = window.StandbyMgr;
    if (!SM) return [];
    return [
      {label: 'Mostrar relógio', toggle: SM.showClock(),
        step: function () { SM.setShowClock(!SM.showClock()); }},
      {label: 'Estilo / Fundo', value: clockStyleLabel(SM.clockStyle()),
        step: function (d) { SM.setClockStyle(stepList(['glass', 'dark', 'none', 'outline', 'pill', 'neon'], SM.clockStyle(), d)); }},
      {label: 'Fonte do relógio', value: clockFontLabel(SM.clockFont()),
        step: function (d) { SM.setClockFont(stepList(['modern', 'thin', 'serif', 'mono', 'bold', 'round'], SM.clockFont(), d)); }},
      {label: 'Fonte em negrito (Bold)', toggle: SM.clockBold(),
        step: function () { SM.setClockBold(!SM.clockBold()); }},
      {label: 'Tamanho do horário', value: clockSizeLabel(SM.clockSize()),
        step: function (d) { SM.setClockSize(stepList(CLOCK_SIZES, SM.clockSize(), d)); }},
      {label: 'Posição na tela', value: clockPosLabel(SM.clockPos()),
        step: function (d) { SM.setClockPos(stepList(['bl', 'br', 'cl', 'center', 'cr', 'tl', 'tr'], SM.clockPos(), d)); }},
      {label: 'Cor da letra', value: colorName(TEXT_PALETTE, SM.clockColor()),
        step: function (d) { SM.setClockColor(stepColor(TEXT_PALETTE, SM.clockColor(), d)); }},
      {label: 'Contorno na letra', value: clockStrokeLabel(SM.clockStroke()),
        step: function (d) { SM.setClockStroke(stepList([0, 1, 2, 4, 6], SM.clockStroke(), d)); }},
      {label: 'Cor do contorno', value: colorName(STROKE_PALETTE, SM.clockStrokeColor()),
        step: function (d) { SM.setClockStrokeColor(stepColor(STROKE_PALETTE, SM.clockStrokeColor(), d)); }},
      {label: 'Sombra / Brilho', value: clockShadowLabel(SM.clockShadow()),
        step: function (d) { SM.setClockShadow(stepList(['none', 'soft', 'strong', 'glow'], SM.clockShadow(), d)); }},
      {label: 'Transparência', value: SM.clockOpacity() + '%',
        step: function (d) { SM.setClockOpacity(stepList([100, 85, 70, 50], SM.clockOpacity(), d)); }},
      {label: 'Mostrar segundos', toggle: SM.clockSeconds(),
        step: function () { SM.setClockSeconds(!SM.clockSeconds()); }},
      {label: 'Mostrar data', toggle: SM.clockDate(),
        step: function () { SM.setClockDate(!SM.clockDate()); }},
      {label: 'Tamanho da data', value: clockDateSizeLabel(SM.clockDateSize()),
        step: function (d) { SM.setClockDateSize(stepList(CLOCK_SIZES, SM.clockDateSize(), d)); }},
      {label: 'Espessura da data', value: clockDateWeightLabel(SM.clockDateWeight()),
        step: function (d) { SM.setClockDateWeight(stepList([300, 500, 600, 700, 800], SM.clockDateWeight(), d)); }},
      {label: 'Testar Standby agora', value: '▶', okOnly: true,
        step: function () { startStandbyNow(); }}
    ];
  }

  function openClockSettings() {
    settingsPage = 'clock';
    st.row = 0;
    renderSettings();
  }
  function closeClockSettings() {
    settingsPage = '';
    renderSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].clockCustom) st.row = i;
    updateFocus();
  }

  function hcPosLabel(v) {
    return v === 'tl' ? 'Superior esquerda' : v === 'tc' ? 'Superior centro'
      : v === 'ml' ? 'Acima do centro (Esq.)' : v === 'mr' ? 'Acima do centro (Dir.)'
      : v === 'cl' ? 'Centro esquerda' : v === 'center' ? 'Centro da tela' : v === 'cr' ? 'Centro direita'
      : v === 'bl' ? 'Acima da barra (Esq.)' : v === 'br' ? 'Acima da barra (Dir.)' : 'Centro esquerda';
  }
  function hcColorLabel(v) {
    return v === 'auto' ? 'Automática (Tema)' : colorName(TEXT_PALETTE, v);
  }
  function homeClockSettingsRows() {
    var SM = window.StandbyMgr;
    if (!SM) return [];
    var hcPalette = [['auto', 'Automática (Tema)']].concat(TEXT_PALETTE);
    return [
      {label: 'Usar estilo do Standby', toggle: SM.hcFollowStandby(),
        step: function () { SM.setHcFollowStandby(!SM.hcFollowStandby()); applyHomeClockVisuals(); }},
      {label: 'Mostrar relógio na Home', toggle: SM.hcShow(),
        step: function () { SM.setHcShow(!SM.hcShow()); applyHomeClockVisuals(); }},
      {label: 'Posição na Home', value: hcPosLabel(SM.hcPos()),
        step: function (d) { SM.setHcPos(stepList(['cl', 'center', 'cr', 'ml', 'mr', 'tl', 'tc', 'bl', 'br'], SM.hcPos(), d)); applyHomeClockVisuals(); }},
      {label: 'Estilo / Fundo', value: clockStyleLabel(SM.hcStyle()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcStyle(stepList(['none', 'glass', 'dark', 'outline', 'pill', 'neon'], SM.hcStyle(), d)); applyHomeClockVisuals(); }},
      {label: 'Fonte do relógio', value: clockFontLabel(SM.hcFont()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcFont(stepList(['modern', 'thin', 'serif', 'mono', 'bold', 'round'], SM.hcFont(), d)); applyHomeClockVisuals(); }},
      {label: 'Fonte em negrito (Bold)', toggle: SM.hcBold(),
        step: function () { SM.setHcFollowStandby(false); SM.setHcBold(!SM.hcBold()); applyHomeClockVisuals(); }},
      {label: 'Tamanho do horário', value: clockSizeLabel(SM.hcSize()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcSize(stepList(CLOCK_SIZES, SM.hcSize(), d)); applyHomeClockVisuals(); }},
      {label: 'Cor da letra', value: hcColorLabel(SM.hcColor()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcColor(stepColor(hcPalette, SM.hcColor(), d)); applyHomeClockVisuals(); }},
      {label: 'Contorno na letra', value: clockStrokeLabel(SM.hcStroke()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcStroke(stepList([0, 1, 2, 4, 6], SM.hcStroke(), d)); applyHomeClockVisuals(); }},
      {label: 'Cor do contorno', value: colorName(STROKE_PALETTE, SM.hcStrokeColor()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcStrokeColor(stepColor(STROKE_PALETTE, SM.hcStrokeColor(), d)); applyHomeClockVisuals(); }},
      {label: 'Sombra / Brilho', value: clockShadowLabel(SM.hcShadow()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcShadow(stepList(['none', 'soft', 'strong', 'glow'], SM.hcShadow(), d)); applyHomeClockVisuals(); }},
      {label: 'Transparência', value: SM.hcOpacity() + '%',
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcOpacity(stepList([100, 85, 70, 50], SM.hcOpacity(), d)); applyHomeClockVisuals(); }},
      {label: 'Mostrar segundos', toggle: SM.hcSeconds(),
        step: function () { SM.setHcFollowStandby(false); SM.setHcSeconds(!SM.hcSeconds()); applyHomeClockVisuals(); }},
      {label: 'Mostrar data', toggle: SM.hcDate(),
        step: function () { SM.setHcFollowStandby(false); SM.setHcDate(!SM.hcDate()); applyHomeClockVisuals(); }},
      {label: 'Tamanho da data', value: clockDateSizeLabel(SM.hcDateSize()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcDateSize(stepList(CLOCK_SIZES, SM.hcDateSize(), d)); applyHomeClockVisuals(); }},
      {label: 'Espessura da data', value: clockDateWeightLabel(SM.hcDateWeight()),
        step: function (d) { SM.setHcFollowStandby(false); SM.setHcDateWeight(stepList([300, 500, 600, 700, 800], SM.hcDateWeight(), d)); applyHomeClockVisuals(); }}
    ];
  }
  function openHomeClockSettings() {
    settingsPage = 'homeclock';
    st.row = 0;
    renderSettings();
  }
  function closeHomeClockSettings() {
    settingsPage = '';
    renderSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].hcCustom) st.row = i;
    updateFocus();
  }

  function formatHomeClockTime(d) {
    var base = formatDate('format|h:mm', d.getTime());
    if (window.StandbyMgr && window.StandbyMgr.homeClockEffective().seconds) {
      var sec = d.getSeconds();
      return base + ':' + (sec < 10 ? '0' : '') + sec;
    }
    return base;
  }

  function stopHomeSecTicker() {
    clearInterval(homeSecTimer);
    homeSecTimer = 0;
  }

  function startHomeSecTicker() {
    stopHomeSecTicker();
    if (!window.StandbyMgr || !window.StandbyMgr.homeClockEffective().seconds) return;
    if (document.hidden || saverOn || ambientOn || ecoOn || !hasClass(body, 'no-picks')) return;
    homeSecTimer = setInterval(function () {
      if (document.hidden || saverOn || ambientOn || ecoOn || !hasClass(body, 'no-picks')) { stopHomeSecTicker(); return; }
      var c = $('clock');
      if (c && c.firstChild) c.firstChild.textContent = formatHomeClockTime(new Date());
    }, 1000);
  }

  function applyHomeClockVisuals() {
    var c = $('clock');
    if (!c || !window.StandbyMgr) return;
    var cfg = window.StandbyMgr.homeClockEffective();
    var cls = [
      'hc-custom',
      'hc-style-' + cfg.style,
      'hc-fnt-' + cfg.font,
      'hc-sz-' + cfg.size,
      'hc-dsz-' + cfg.dateSize,
      'hc-pos-' + cfg.pos
    ];
    if (!cfg.show) cls.push('hc-hide');
    if (!cfg.date) cls.push('hc-no-date');
    c.className = cls.join(' ');

    var night = hasClass(body, 'night');
    var col = cfg.color === 'auto' ? (night ? '#F5F5F7' : '#1D1D1F') : cfg.color;
    var stroke = cfg.stroke || 0;
    var sCol = cfg.strokeColor || '#000000';
    var shMode = cfg.shadow || 'soft';
    var op = (cfg.opacity || 100) / 100;
    var accent = stroke > 0 ? sCol : col;

    c.style.color = col;
    c.style.opacity = String(op);
    if (cfg.style === 'neon') {
      c.style.borderColor = accent;
      c.style.boxShadow = '0 0 28px ' + accent + ', inset 0 0 12px rgba(255,255,255,.12)';
    } else {
      c.style.borderColor = '';
      c.style.boxShadow = '';
    }

    var sh = 'none';
    if (shMode === 'soft') sh = night ? '0 3px 14px rgba(0,0,0,.74)' : '0 2px 10px rgba(255,255,255,.55)';
    else if (shMode === 'strong') sh = '0 6px 24px rgba(0,0,0,.95), 0 2px 5px rgba(0,0,0,.95)';
    else if (shMode === 'glow') sh = '0 0 20px ' + col + ', 0 0 40px ' + accent;

    var timeEl = c.querySelector('.time');
    var dateEl = c.querySelector('.date');
    if (timeEl) {
      timeEl.style.color = col;
      timeEl.style.fontWeight = clockTimeWeight(cfg.font, cfg.bold);
      timeEl.style.webkitTextStroke = stroke > 0 ? (stroke + 'px ' + sCol) : '0px transparent';
      timeEl.style.textShadow = sh;
      timeEl.textContent = formatHomeClockTime(new Date());
    }
    if (dateEl) {
      dateEl.style.color = col;
      dateEl.style.opacity = '1';
      dateEl.style.fontWeight = String(cfg.dateWeight || 700);
      dateEl.style.webkitTextStroke = '0px transparent';
      var dRadius = stroke > 0 ? (stroke <= 1 ? 1 : stroke <= 2 ? 1.5 : stroke <= 4 ? 2 : 2.5) : 0;
      var dOut = outerOutlineShadow(dRadius, sCol);
      var dSh = shMode === 'soft' ? (night ? '0 2px 8px rgba(0,0,0,.7)' : '0 1px 6px rgba(255,255,255,.55)')
        : shMode === 'strong' ? '0 3px 12px rgba(0,0,0,.92)'
        : shMode === 'glow' ? ('0 0 12px ' + col + ', 0 0 22px ' + accent) : 'none';
      dateEl.style.textShadow = dOut ? (dSh !== 'none' ? (dOut + ', ' + dSh) : dOut) : dSh;
    }
    startHomeSecTicker();
  }

  function homeModeLabel(m) {
    return m === 'picks' ? 'Filmes e séries' : m === 'both' ? 'Filmes + Fundo Standby' : 'Imagens do Standby';
  }
  function homeShowsPicks() {
    return !window.StandbyMgr || window.StandbyMgr.homeMode() !== 'standby';
  }
  function homeUsesStandbyBg() {
    if (!window.StandbyMgr) return false;
    var m = window.StandbyMgr.homeMode();
    return m === 'standby' || m === 'both';
  }

  var homeBgTimer = 0, homeBgIdx = 0, homeBgFront = 0, homeBgRunning = false, homeBgSig = '';
  var allowOldHub = false, launchedExternalAt = 0, selfHomeGen = 0, selfHomeGuard1 = 0, selfHomeGuard2 = 0, selfHomeGuard3 = 0;

  // OS-Mode Home Lock:
  // - Pressing Home anywhere (inside apps, HDMI/Live TV, Settings, OR inside Free My TV itself) returns to Free My TV.
  // - Pressing physical remote buttons for external apps (Netflix, Prime Video, Globoplay, Settings, Source/HDMI, etc.)
  //   MUST NEVER bounce back to Free My TV; instead we detect the external app and watch it for a future Home press.
  // - The ONLY way to open Samsung's old Hub is Configurações -> 1ª opção ("Abrir Hub antigo da Samsung"), which sets allowOldHub = true.
  function markExternalLaunch() { launchedExternalAt = Date.now(); }

  function clearSelfHomeGuards() {
    selfHomeGen++;
    clearTimeout(selfHomeGuard1);
    clearTimeout(selfHomeGuard2);
    clearTimeout(selfHomeGuard3);
    selfHomeGuard1 = selfHomeGuard2 = selfHomeGuard3 = 0;
  }

  function closeNativeSpotifyOnTv() {
    var ids = ['3201606009684', 'rJeHak5zRg.Spotify'];
    for (var i = 0; i < ids.length; i++) {
      try {
        var x = new XMLHttpRequest();
        x.open('DELETE', 'http://127.0.0.1:8001/api/v2/applications/' + ids[i], true);
        x.timeout = 1800;
        x.send();
      } catch (e) {}
    }
  }

  function checkSelfHomeReturn() {
    clearSelfHomeGuards();
    if (!document.hidden || allowOldHub) return;
    if (!TV.canReturnHome || !Prefs.homeReturns()) return;
    if (TV.isWatching && TV.isWatching()) return;
    if (Date.now() - launchedExternalAt < 12000) return;
    if (speakerOn) closeNativeSpotifyOnTv();
    var gen = selfHomeGen;
    var homeHits = 0;

    function finishAsExternal(watchId) {
      clearSelfHomeGuards();
      if (watchId && TV.watchApp) TV.watchApp(watchId);
    }

    function probe(stepIdx) {
      if (gen !== selfHomeGen || !document.hidden || allowOldHub) return;
      if ((TV.isWatching && TV.isWatching()) || Date.now() - launchedExternalAt < 12000) return;
      if (speakerOn) closeNativeSpotifyOnTv();
      if (!TV.inspectForeground) return;
      TV.inspectForeground({ ignoreSpotify: speakerOn }, function (info) {
        if (gen !== selfHomeGen || !document.hidden || allowOldHub) return;
        if ((TV.isWatching && TV.isWatching()) || Date.now() - launchedExternalAt < 12000) return;
        if (!info) return;
        // 1) External app launched via physical remote button (Netflix, Prime Video, Globoplay, Settings, Source, etc.):
        //    stay out of the way and attach watchApp so pressing Home later still brings Free My TV back!
        if (info.visibleAppId) { finishAsExternal(info.visibleAppId); return; }
        if (info.newlyRunningId) { finishAsExternal(info.newlyRunningId); return; }
        if (info.newExternalCtx) { finishAsExternal(info.newExternalCtx); return; }
        // 2) Only pull back when Smart Hub itself is confirmed open.
        //    If Smart Hub newly started, snap on the first clean check; if Smart Hub was already resident
        //    in the background baseline, wait for 2 consecutive clean checks (>= 760 ms) so cold-booting
        //    apps launched by hardware buttons always have time to appear before we assume Home was pressed.
        if (info.homeUp === true) {
          homeHits++;
          if ((info.newHome && stepIdx >= 0) || homeHits >= 2) {
            clearSelfHomeGuards();
            if (TV.comeBack) TV.comeBack();
          }
        }
      });
    }

    selfHomeGuard1 = setTimeout(function () { probe(0); }, 320);
    selfHomeGuard2 = setTimeout(function () { probe(1); }, 760);
    selfHomeGuard3 = setTimeout(function () { probe(2); }, 1350);
  }

  // MARK: - Pure Speaker Mode (Key 0 — Toggle TV Samsung speaker ON/OFF with 3-second banner)
  var speakerOn = false, spotAudioOn = false, speakerToastTimer = 0, speakerRetryTimer = 0;
  var musicBusy=false, musicProbe=false, musicEpoch=0, powerCountdown=0, powerDeadline=0;
  var tvEventSrc = null, tvEventRetry = 0, spotCurrentSeq = 0, spotLastReportAt = 0, spotStallTimer = 0;

  function showSpeakerToast(text, isOn, durationMs) {
    var box = $('speakerToast'), txt = $('speakerToastTxt');
    if (!box || !txt) return;
    txt.textContent = text;
    setClass(box, 'on', !!isOn);
    setClass(box, 'show', true);
    clearTimeout(speakerToastTimer);
    speakerToastTimer = setTimeout(function () {
      setClass(box, 'show', false);
    }, durationMs || 3000);
  }

  function loadSpotStream(seq, positionMs, volume, wantPaused) {
    var a = $('spotAudio');
    if (!a || !window.StandbyMgr || !seq) return;
    if (!speakerOn) speakerOn = true;
    idleAt = Date.now(); powerOffSent = false; cancelPowerAlert();
    if (ecoOn) exitEcoMode();
    clearTimeout(spotStallTimer);
    spotStallTimer = 0;
    spotCurrentSeq = seq;
    var mySeq = seq;
    var seekSec = Math.max(0, (Number(positionMs) || 0) / 1000);
    var paused = !!wantPaused;
    var startedPlay = false;
    var stallRecoveries = 0;
    spotLastReportAt = 0;
    function clearStall() {
      clearTimeout(spotStallTimer);
      spotStallTimer = 0;
    }
    function armStallWatchdog() {
      if (spotStallTimer || spotCurrentSeq !== mySeq || paused || document.hidden || a.paused) return;
      spotStallTimer = setTimeout(function () {
        spotStallTimer = 0;
        if (spotCurrentSeq !== mySeq || document.hidden || a.paused) return;
        if (a.readyState >= 3) return;
        if (a.readyState >= 2) {
          try { var p3 = a.play(); if (p3 && p3.catch) p3.catch(function () {}); } catch (e) {}
          return;
        }
        if (stallRecoveries >= 2) return;
        stallRecoveries++;
        seekSec = Math.max(seekSec, a.currentTime || 0);
        startedPlay = false;
        try {
          a.src = window.StandbyMgr.spotifyStreamUrl(mySeq) + '?r=' + Date.now();
          a.load();
          if (seekSec <= 0.8) tryStart();
        } catch (e) {}
      }, 6500);
    }
    try {
      a.onplaying = a.onpause = a.onerror = a.onended = a.ontimeupdate = a.onloadedmetadata = a.oncanplay = a.onwaiting = a.onstalled = null;
      a.pause();
      a.volume = typeof volume === 'number' ? Math.max(0, Math.min(1, volume)) : 1.0;
      a.src = window.StandbyMgr.spotifyStreamUrl(mySeq);
      function tryStart() {
        if (startedPlay || spotCurrentSeq !== mySeq || paused || document.hidden) return;
        startedPlay = true;
        try {
          var p2 = a.play();
          if (p2 && p2.catch) p2.catch(function () { startedPlay = false; });
        } catch (e) { startedPlay = false; }
      }
      a.onloadedmetadata = function () {
        if (spotCurrentSeq !== mySeq) return;
        if (seekSec > 0.8) {
          try { a.currentTime = seekSec; } catch (e) {}
        }
        tryStart();
      };
      a.oncanplay = function () {
        if (spotCurrentSeq !== mySeq) return;
        clearStall();
        tryStart();
      };
      a.onwaiting = a.onstalled = function () {
        if (spotCurrentSeq !== mySeq) return;
        armStallWatchdog();
      };
      a.onplaying = function () {
        if (spotCurrentSeq !== mySeq) return;
        clearStall();
        spotAudioOn = true; musicBusy = true;
        window.StandbyMgr.sendSpotifyPlayerEvent({ seq: mySeq, type: 'playing', positionMs: Math.round((a.currentTime || 0) * 1000) });
      };
      a.onpause = function () {
        if (spotCurrentSeq !== mySeq) return;
        clearStall();
        spotAudioOn = false;
      };
      a.ontimeupdate = function () {
        if (spotCurrentSeq !== mySeq || a.paused) return;
        clearStall();
        var now = Date.now();
        if (now - spotLastReportAt >= 4000) {
          spotLastReportAt = now;
          window.StandbyMgr.sendSpotifyPlayerEvent({ seq: mySeq, type: 'timeupdate', positionMs: Math.round((a.currentTime || 0) * 1000) });
        }
      };
      a.onended = function () {
        if (spotCurrentSeq !== mySeq) return;
        clearStall();
        spotAudioOn = false;
        window.StandbyMgr.sendSpotifyPlayerEvent({ seq: mySeq, type: 'ended' });
      };
      a.onerror = function () {
        if (spotCurrentSeq !== mySeq) return;
        clearStall();
        spotAudioOn = false;
        window.StandbyMgr.sendSpotifyPlayerEvent({ seq: mySeq, type: 'error' });
      };
      a.load();
      if (seekSec <= 0.8) tryStart();
    } catch (e) {}
  }

  function handleOnTvSpotifyEvent(ev) {
    if (!ev || !ev.type) return;
    if (ev.type === 'manifest_changed') {
      if (window.StandbyMgr) window.StandbyMgr.sync(true);
      return;
    }
    if (ev.type === 'trigger_standby') {
      if (!document.hidden) startStandbyNow();
      return;
    }
    if (ev.type === 'bridge_status' && ev.bridge) {
      if (window.StandbyMgr) window.StandbyMgr.setBridgeStatus(ev.bridge);
      return;
    }
    if (ev.type === 'hello') {
      if (ev.bridge && window.StandbyMgr) window.StandbyMgr.setBridgeStatus(ev.bridge);
      if (ev.state && ev.state.speakerOn) speakerOn = true;
      return;
    }
    if (ev.type === 'pair' && ev.pairCode) {
      showSpeakerToast('Spotify: acesse spotify.com/pair · Código ' + ev.pairCode, true, 15000);
      return;
    }
    if (ev.type === 'paired') {
      showSpeakerToast('Spotify conectado! Caixinha pronta.', true, 4000);
      return;
    }
    var a = $('spotAudio');
    if (!a || !window.StandbyMgr) return;
    if (ev.type === 'load' && ev.seq) {
      loadSpotStream(ev.seq, ev.positionMs, ev.volume, ev.paused);
      return;
    }
    if (ev.type === 'pause') {
      try { a.pause(); } catch (e) {}
      spotAudioOn = false; musicBusy = false;
      return;
    }
    if (ev.type === 'resume') {
      if (!document.hidden) {
        if (a.src && (!ev.seq || spotCurrentSeq === ev.seq)) {
          try { var pr2 = a.play(); if (pr2 && pr2.catch) pr2.catch(function () {}); } catch (e) {}
        } else if (ev.seq) {
          loadSpotStream(ev.seq, ev.positionMs, ev.volume, false);
        }
      }
      return;
    }
    if (ev.type === 'seek' && typeof ev.positionMs === 'number') {
      if (a.src && (!ev.seq || spotCurrentSeq === ev.seq)) {
        try { a.currentTime = Math.max(0, ev.positionMs / 1000); } catch (e) {}
      } else if (ev.seq) {
        loadSpotStream(ev.seq, ev.positionMs, ev.volume, ev.paused);
      }
      return;
    }
    if (ev.type === 'volume' && typeof ev.volume === 'number') {
      try { a.volume = Math.max(0, Math.min(1, ev.volume)); } catch (e) {}
      return;
    }
    if (ev.type === 'stop') {
      spotCurrentSeq = 0;
      musicBusy = false;
      stopSpotAudio();
    }
  }

  function disconnectTvEvents() {
    clearTimeout(tvEventRetry);
    tvEventRetry = 0;
    if (tvEventSrc) {
      try { tvEventSrc.close(); } catch (e) {}
      tvEventSrc = null;
    }
  }

  function connectTvEvents() {
    if (!window.StandbyMgr || !window.StandbyMgr.isOnTvService() || !window.EventSource || document.hidden) return;
    if (tvEventSrc && tvEventSrc.readyState !== 2) return;
    disconnectTvEvents();
    try {
      var es = new window.EventSource(window.StandbyMgr.spotifyEventsUrl());
      tvEventSrc = es;
      es.onmessage = function (m) {
        if (!m || !m.data) return;
        try { handleOnTvSpotifyEvent(JSON.parse(m.data)); } catch (e) {}
      };
      es.onerror = function () {
        disconnectTvEvents();
        if (!document.hidden && window.StandbyMgr && window.StandbyMgr.isOnTvService()) {
          tvEventRetry = setTimeout(connectTvEvents, 3500);
        }
      };
    } catch (e) {
      tvEventRetry = setTimeout(connectTvEvents, 4000);
    }
  }

  function cancelPowerAlert(){
    clearInterval(powerCountdown);powerCountdown=0;powerDeadline=0;
    if($('offWarning'))$('offWarning').hidden=true;
  }
  function refreshPlayback(force){
    if(!speakerOn || document.hidden || musicProbe || !window.StandbyMgr)return;
    var epoch=musicEpoch; musicProbe=true;
    window.StandbyMgr.getSpotifyState(function(info){
      if(epoch!==musicEpoch)return;
      musicProbe=false;
      if(!speakerOn || document.hidden)return;
      var busy=info && typeof info.playing==='boolean' ? info.playing : spotAudioOn || musicBusy;
      if(busy || musicBusy!==busy){
        idleAt=Date.now();powerOffSent=false;cancelPowerAlert();
        if(ecoOn)exitEcoMode();
      }
      if(!window.StandbyMgr.isOnTvService() && busy && !spotAudioOn) startSpotAudio();
      if(window.StandbyMgr.isOnTvService() && !tvEventSrc) connectTvEvents();
      musicBusy=busy;
      if(force && info && info.playing===false && !busy) force();
    });
  }
  function powerAlert(){
    if(powerCountdown || powerOffSent || document.hidden)return;
    powerDeadline=Date.now()+30000;
    function tick(){
      var limit=window.StandbyMgr.powerOffMs();
      if(document.hidden || !limit || Date.now()-idleAt<limit-30000 || musicBusy){
        cancelPowerAlert();return;
      }
      var seconds=Math.ceil((powerDeadline-Date.now())/1000);
      if(seconds>0){
        $('offWarning').hidden=false;
        $('offWarning').textContent='Desligando em '+seconds+' s · Pressione qualquer tecla para cancelar';
        return;
      }
      cancelPowerAlert();
      var requestedAt=idleAt;
      function finish(){
        if(!document.hidden && !musicBusy && requestedAt===idleAt &&
            window.StandbyMgr.powerOffMs()===limit && Date.now()-idleAt>=limit)triggerTvPowerOff();
      }
      if(speakerOn)refreshPlayback(finish);else finish();
    }
    powerCountdown=setInterval(tick,1000);tick();
  }

  function registerExtraTvKeys() {
    try {
      if (window.tizen && window.tizen.tvinputdevice && window.tizen.tvinputdevice.registerKey) {
        var keys = ['0','1','2','3','4','5','6','7','8','9','MediaPlayPause','MediaPlay','MediaPause','MediaTrackNext','MediaTrackPrevious','MediaFastForward','MediaRewind'];
        for (var i = 0; i < keys.length; i++) {
          try { window.tizen.tvinputdevice.registerKey(keys[i]); } catch (e) {}
        }
      }
    } catch (e) {}
  }

  function startSpotAudio() {
    if (window.StandbyMgr && window.StandbyMgr.isOnTvService()) {
      connectTvEvents();
      return;
    }
    clearTimeout(speakerRetryTimer);
    speakerRetryTimer = 0;
    var a = $('spotAudio');
    if (!a || !window.StandbyMgr || !speakerOn || document.hidden) return;
    spotAudioOn=false;
    a.onplaying=function(){if(speakerOn && !document.hidden)spotAudioOn=true;};
    a.onpause=function(){spotAudioOn=false;};
    try {
      a.onerror = a.onended = function () {
        spotAudioOn=false;
        if (!speakerOn || document.hidden) return;
        clearTimeout(speakerRetryTimer);
        speakerRetryTimer = setTimeout(function () {
          if (speakerOn && !document.hidden) startSpotAudio();
        }, 2500);
      };
      a.pause();
      a.src = window.StandbyMgr.spotifyAudioUrl();
      a.volume = 1.0;
      var pr = a.play();
      if(pr && pr.catch)pr.catch(function(){if(a.onerror && !spotAudioOn)a.onerror();});
    } catch(e){spotAudioOn=false;}
  }

  function stopSpotAudio() {
    clearTimeout(speakerRetryTimer);
    speakerRetryTimer = 0;
    clearTimeout(spotStallTimer);
    spotStallTimer = 0;
    spotAudioOn = false;
    var a = $('spotAudio');
    if (a) {
      try {
        a.onplaying = a.onpause = a.onerror = a.onended = a.ontimeupdate = a.onloadedmetadata = a.oncanplay = a.onwaiting = a.onstalled = null;
        a.pause();
        a.removeAttribute('src');
        a.load();
      } catch (e) {}
    }
  }

  function toggleSpeaker() {
    if (ecoOn) exitEcoMode();
    if (!window.StandbyMgr) return;
    idleAt=Date.now();powerOffSent=false;cancelPowerAlert();
    musicEpoch++; musicProbe=false;
    speakerOn=!speakerOn; musicBusy=speakerOn;
    if (speakerOn) {
      closeNativeSpotifyOnTv();
      showSpeakerToast('Caixinha ligada!', true);
      var epoch=musicEpoch;
      var onTv = window.StandbyMgr.isOnTvService();
      if (onTv) {
        window.StandbyMgr.ensureTvService();
        connectTvEvents();
      }
      window.StandbyMgr.setSpeakerPower(true, function(ok, data) {
        if(epoch!==musicEpoch || !speakerOn)return;
        if(!ok){
          speakerOn=false;musicBusy=false;stopSpotAudio();
          showSpeakerToast(onTv ? 'Caixinha indisponível · tente novamente' : 'Caixinha indisponível · verifique o PC',false);return;
        }
        if (data && data.needsPair && data.pairCode) {
          showSpeakerToast('Spotify: acesse spotify.com/pair · Código ' + data.pairCode, true, 15000);
        }
        if(!document.hidden){startSpotAudio();refreshPlayback();}
      });
    } else {
      spotCurrentSeq = 0;
      stopSpotAudio();
      showSpeakerToast('Caixinha desligada!', false);
      window.StandbyMgr.setSpeakerPower(false);
    }
  }

  function handleMiniSpotKey(k) {
    // Key '0' (keyCode 48): simply toggles speaker ON/OFF with 3-second banner
    if (k === 48) {
      idleAt = Date.now();
      powerOffSent = false;
      toggleSpeaker();
      return true;
    }
    if (speakerOn && (k === 10252 || k === 415 || k === 19 || k === 10233 || k === 10232 || k === 417 || k === 412)) {
      idleAt = Date.now();
      powerOffSent = false;
      var act = k === 10233 ? 'next' : k === 10232 ? 'prev' : k === 417 ? 'seek_fwd' : k === 412 ? 'seek_back' : 'toggle';
      if (window.StandbyMgr) window.StandbyMgr.controlSpotify(act);
      return true;
    }
    return false;
  }

  var themeKey='';
  function applyHomeBgTheme() {
    var hb = $('homeBg');
    if (!hb || !window.StandbyMgr) return;
    var SM = window.StandbyMgr;
    var veil = hb.querySelector('.hb-veil');
    if (veil) {
      var pct = (SM.wallpaperVeil() || 0) / 100;
      var night = hasClass(body, 'night');
      var drawer = hasClass(body, 'drawer-open');
      if (drawer) pct = Math.min(0.84, Math.max(0.68, pct + 0.25));
      if (night) {
        var topA = Math.min(0.92, pct * 1.12).toFixed(2);
        var midA = Math.min(0.88, pct * 0.85).toFixed(2);
        var botA = Math.min(0.95, pct * 1.32).toFixed(2);
        veil.style.background = 'linear-gradient(180deg, rgba(7,9,15,' + topA + ') 0%, rgba(7,9,15,' + midA + ') 48%, rgba(5,7,12,' + botA + ') 100%)';
      } else {
        var lTop = Math.min(0.92, pct * 1.12).toFixed(2);
        var lMid = Math.min(0.88, pct * 0.82).toFixed(2);
        var lBot = Math.min(0.94, pct * 1.25).toFixed(2);
        veil.style.background = 'linear-gradient(180deg, rgba(248,249,252,' + lTop + ') 0%, rgba(244,246,251,' + lMid + ') 48%, rgba(238,241,248,' + lBot + ') 100%)';
      }
    }
    var blurPx=Prefs.liteUI()?0:(SM.wallpaperBlur()||0);
    var mains = hb.querySelectorAll('.hb-slide .main');
    for (var i = 0; i < mains.length; i++) {
      mains[i].style.webkitFilter = mains[i].style.filter = blurPx > 0 ? ('blur(' + blurPx + 'px)') : '';
      mains[i].style.webkitTransform = mains[i].style.transform = blurPx > 0 ? 'scale(1.04)' : '';
    }
  }

  function fastMediaSrc(p, SM) {
    if (p.src) return p.src;
    return (SM && SM.isOnline()) ? p.remoteUrl || '' : '';
  }

  function homeBgMediaList() {
    if (!window.StandbyMgr) return [];
    var SM = window.StandbyMgr;
    var mine = SM.photos();
    if (mine.length) {
      var pin = SM.wallpaperPin();
      if (pin) {
        for (var i = 0; i < mine.length; i++) {
          if (mine[i].id === pin) {
            var p = mine[i];
            return [{ id: p.id, kind: p.kind || 'image', src: fastMediaSrc(p, SM) }];
          }
        }
      }
      return mine.map(function (p) {
        return {
          id: p.id,
          kind: p.kind || 'image',
          src: fastMediaSrc(p, SM)
        };
      });
    }
    return [];
  }

  function stopHomeBg() {
    clearTimeout(homeBgTimer);
    homeBgTimer = 0;
    homeBgRunning = false;
    bgRun++;
    var hb = $('homeBg');
    if (!hb) return;
    var slides = hb.querySelectorAll('.hb-slide');
    for (var s = 0; s < slides.length; s++) {
      setClass(slides[s], 'prep', false);
      setClass(slides[s], 'top', false);
      var vids = slides[s].querySelectorAll('video');
      if (vids.length) {
        for (var i = 0; i < vids.length; i++) {
          try { vids[i].pause(); vids[i].removeAttribute('src'); vids[i].load(); } catch (e) {}
        }
        setClass(slides[s], 'on', false);
        slides[s].innerHTML = '';
      }
    }
  }

  var bgRun=0,lastInteraction=0;
  function lightMode(){
    setClass(body,'lightweight',Prefs.liteUI());
    themeKey='';layoutKey=null;
  }
  function updateHomeBg(forceRestart) {
    var hb = $('homeBg');
    if (!hb) return;
    var SM = window.StandbyMgr;
    var want = homeUsesStandbyBg();
    var list = want ? homeBgMediaList() : [];
    var hasMedia = want && list.length > 0;
    setClass(body, 'home-bg-on', want);
    setClass(hb, 'on', want);
    setClass(hb, 'has-media', hasMedia);
    setClass(hb, 'fit-cover', SM && SM.wallpaperFit() === 'cover');
    applyHomeBgTheme();
    if (!hasMedia) {
      stopHomeBg();
      homeBgSig = '';
      var emptySlides = hb.querySelectorAll('.hb-slide');
      for (var es = 0; es < emptySlides.length; es++) {
        setClass(emptySlides[es], 'on', false);
        setClass(emptySlides[es], 'top', false);
        setClass(emptySlides[es], 'prep', false);
        clearSlideVideos(emptySlides[es]);
        emptySlides[es].innerHTML = '';
      }
      return;
    }
    if (document.hidden || saverOn || ambientOn || ecoOn) {
      stopHomeBg();
      return;
    }
    var sig = (SM ? SM.galleryGeneration()+':'+SM.isOnline()+':'+SM.wallpaperFit() + ':' + SM.wallpaperPin() + ':' + SM.wallpaperIntervalSec() + ':' : '') + list.map(function (x) { return x.id; }).join(',');
    if (homeBgRunning && !forceRestart && sig === homeBgSig) return;
    homeBgSig = sig;
    stopHomeBg();
    homeBgRunning=true;
    var runId=bgRun;
    var slides = hb.querySelectorAll('.hb-slide');
    if (slides.length < 2) return;
    var bgFadeCleanup = 0;
    var consecutiveFails = 0;

    function step() {
      if(runId!==bgRun)return;
      if (!homeBgRunning || document.hidden || saverOn || ambientOn || ecoOn) { stopHomeBg(); return; }
      if(Prefs.liteUI() && Date.now()-lastInteraction<550 && slideHasLiveContent(slides[homeBgFront])){
        homeBgTimer=setTimeout(step,650);return;
      }
      var item = list[homeBgIdx++ % list.length];
      var nextIdx = homeBgFront === 0 ? 1 : 0;
      var back = slides[nextIdx], front = slides[homeBgFront];
      var wantCover = !!(SM && SM.wallpaperFit() === 'cover');
      var myRun = runId;

      // Zero black screen: if front is empty and next media is a video (or not yet instant), paint a downloaded image onto front FIRST!
      if (!slideHasLiveContent(front)) {
        var fb = pickFallbackMedia(list, SM);
        if (fb && (item.kind === 'video' || (fb.src && fb.src.indexOf('data:') === 0 && fb.id !== item.id))) {
          setClass(front, 'top', false);
          setClass(front, 'prep', true);
          clearSlideVideos(front);
          fillSlide(front, fb, wantCover, function (ok) {
            if (!ok || !homeBgRunning || myRun !== bgRun) {
              setClass(front, 'prep', false);
              return;
            }
            if (!slideHasLiveContent(back)) {
              applyHomeBgTheme();
              void front.offsetWidth;
              setClass(front, 'prep', false);
              setClass(front, 'on', true);
            } else {
              setClass(front, 'prep', false);
            }
          });
        }
      }

      clearTimeout(bgFadeCleanup);
      bgFadeCleanup = 0;
      setClass(front, 'top', false);
      setClass(back, 'on', false);
      setClass(back, 'top', false);
      setClass(back, 'prep', true);
      clearSlideVideos(back);

      fillSlide(back, item, wantCover, function (ok) {
        if (!homeBgRunning || myRun !== bgRun) return;
        if (!ok) {
          setClass(back, 'prep', false);
          setClass(back, 'top', false);
          setClass(back, 'on', false);
          clearSlideVideos(back);
          back.innerHTML = '';
          consecutiveFails++;
          if (list.length > 1 && consecutiveFails < list.length) {
            homeBgTimer = setTimeout(step, 120);
          } else if (!slideHasLiveContent(front)) {
            var fb2 = pickFallbackMedia(list, SM);
            if (fb2) {
              setClass(front, 'prep', true);
              fillSlide(front, fb2, wantCover, function (fbOk) {
                if (!fbOk || !homeBgRunning || myRun !== bgRun) { setClass(front, 'prep', false); return; }
                applyHomeBgTheme();
                void front.offsetWidth;
                setClass(front, 'prep', false);
                setClass(front, 'on', true);
              });
            }
          }
          return;
        }
        consecutiveFails = 0;
        applyHomeBgTheme();
        setClass(back, 'top', true);
        void back.offsetWidth;
        setClass(back, 'prep', false);
        setClass(back, 'on', true);
        var oldS = front;
        homeBgFront = nextIdx;
        bgFadeCleanup = setTimeout(function () {
          bgFadeCleanup = 0;
          if (myRun !== bgRun) return;
          setClass(back, 'top', false);
          if (oldS && oldS !== slides[homeBgFront]) {
            setClass(oldS, 'on', false);
            setClass(oldS, 'top', false);
            setClass(oldS, 'prep', false);
            clearSlideVideos(oldS);
            oldS.innerHTML = '';
          }
        }, 1380);
        var wait = (item.kind === 'video' || item.kind === 'gif')
          ? (SM && SM.mediaDurationMs() ? SM.mediaDurationMs() : 180000)
          : (SM ? SM.wallpaperIntervalMs() : 30000);
        if (list.length > 1 && wait > 0) homeBgTimer = setTimeout(step, wait);
      });
    }
    step();
  }

  function wpIntervalLabel(sec) {
    return sec >= 60 ? (Math.round(sec / 60) + ' min') : (sec + ' s');
  }
  function wpPinLabel() {
    if (!window.StandbyMgr) return 'Todas (Slideshow)';
    var pin = window.StandbyMgr.wallpaperPin();
    if (!pin) return 'Todas (Slideshow)';
    var list = window.StandbyMgr.photos();
    for (var i = 0; i < list.length; i++) if (list[i].id === pin) return '★ ' + list[i].name;
    return 'Todas (Slideshow)';
  }
  function wallpaperSettingsRows() {
    var SM = window.StandbyMgr;
    if (!SM) return [];
    var media = SM.photos();
    var pinOpts = [''].concat(media.map(function (m) { return m.id; }));
    return [
      {label: 'Tela inicial', value: homeModeLabel(SM.homeMode()),
        step: function (d) {
          SM.setHomeMode(stepList(['standby', 'picks', 'both'], SM.homeMode(), d));
          cards = []; renderCards(); updateHomeBg(true); applyHomeClockVisuals();
        }},
      {label: 'Mídia do Wallpaper', value: wpPinLabel(),
        step: function (d) {
          SM.setWallpaperPin(stepList(pinOpts, SM.wallpaperPin(), d));
          updateHomeBg(true);
        }},
      {label: 'Ajuste do Wallpaper', value: SM.wallpaperFit() === 'cover' ? 'Preencher tela' : 'Inteira (borrada)',
        step: function () {
          SM.setWallpaperFit(SM.wallpaperFit() === 'cover' ? 'contain' : 'cover');
          updateHomeBg(true);
        }},
      {label: 'Escurecer / Clarear', value: SM.wallpaperVeil() + '%',
        step: function (d) {
          SM.setWallpaperVeil(stepList([0, 20, 40, 60, 75], SM.wallpaperVeil(), d));
          applyHomeBgTheme();
        }},
      {label: 'Desfoque do Wallpaper', value: SM.wallpaperBlur() ? (SM.wallpaperBlur() + ' px') : 'Nítido',
        step: function (d) {
          SM.setWallpaperBlur(stepList([0, 4, 10, 20], SM.wallpaperBlur(), d));
          applyHomeBgTheme();
        }},
      {label: 'Trocar Wallpaper a cada', value: wpIntervalLabel(SM.wallpaperIntervalSec()),
        step: function (d) {
          SM.setWallpaperIntervalSec(stepList([15, 30, 60, 300, 900], SM.wallpaperIntervalSec(), d));
          updateHomeBg(true);
        }},
      {label: 'Enviar fotos / editar no celular', value: 'QR Code ›', opens: true,
        step: function (d) { if (d >= 0) openStandbyQR(); }}
    ];
  }

  function openWallpaperSettings() {
    settingsPage = 'wallpaper';
    st.row = 0;
    renderSettings();
  }
  function closeWallpaperSettings() {
    settingsPage = '';
    renderSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].wpCustom) st.row = i;
    updateFocus();
  }

  function standbySettingsRows() {
    if (!window.StandbyMgr) return [];
    var SM = window.StandbyMgr;
    var cnt = SM.photos().length;
    return [
      {label: 'Abrir Hub antigo da Samsung', value: '›', okOnly: true,
        step: function () { goSamsungHome(); }},
      {label:'Atalhos numéricos',value:'Legenda e edição',opens:true,numbers:true,
       step:function(d){if(d>=0)openNumbers(1);}},
      {label:'Modo leve',toggle:Prefs.liteUI(),step:function(){
        Prefs.set('liteUI',!Prefs.liteUI());lightMode();updateHomeBg(true);renderCards();
      }},
      {label:'Medir fluidez por 30 s',value:'Iniciar',okOnly:true,
       step:function(){closeSheets();startMeasure();}},
      {label: 'Personalizar Wallpaper', value: homeModeLabel(SM.homeMode()), opens: true, wpCustom: true,
        step: function (d) { if (d >= 0) openWallpaperSettings(); }},
      {label: 'Fotos, Vídeos e Wallpaper (QR)', value: cnt ? (cnt + (cnt === 1 ? ' item' : ' itens')) : 'Configurar', opens: true, standbyQr: true,
        step: function (d) { if (d >= 0) openStandbyQR(); }},
      {label: 'Relógio da Área de Trabalho', value: SM.hcFollowStandby() ? 'Igual ao Standby' : clockFontLabel(SM.hcFont()), opens: true, hcCustom: true,
        step: function (d) { if (d >= 0) openHomeClockSettings(); }},
      {label: 'Relógio do Standby', value: clockStyleLabel(SM.clockStyle()) + ' · ' + colorName(TEXT_PALETTE, SM.clockColor()), opens: true, clockCustom: true,
        step: function (d) { if (d >= 0) openClockSettings(); }},
      {label: 'Modo do Standby', value: standbyModeLabel(SM.mode()),
        step: function (d) { SM.setMode(stepList(['custom', 'picks', 'clock'], SM.mode(), d)); }},
      {label: 'Ajuste da imagem', value: SM.fitMode() === 'cover' ? 'Preencher tela' : 'Inteira (máx. nitidez)',
        step: function (d) { SM.setFitMode(SM.fitMode() === 'cover' ? 'contain' : 'cover'); }},
      {label: 'Entrar em Standby após', value: standbyIdleLabel(SM.idleMin()),
        step: function (d) { SM.setIdleMin(stepList([1, 2, 3, 5, 10, 0], SM.idleMin(), d)); }},
      {label: 'Trocar foto a cada', value: standbyIntervalLabel(SM.intervalSec()),
        step: function (d) { SM.setIntervalSec(stepList([8, 15, 30, 60], SM.intervalSec(), d)); }},
      {label: 'Duração de Vídeo / GIF', value: mediaDurLabel(SM.mediaDurationSec()),
        step: function (d) { SM.setMediaDurationSec(stepList([30, 60, 180, 300, 0], SM.mediaDurationSec(), d)); }},
      {label: 'Brilho no Standby (← →)', value: saverBrightnessLabel(SM.saverBrightness()),
        step: function (d) { SM.setSaverBrightness(stepList([-80, -70, -60, -50, -40, -30, -20, -10, 0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100], SM.saverBrightness(), d)); }},
      {label: 'Economia de energia após', value: standbyIdleLabel(SM.ecoMin()),
        step: function (d) { SM.setEcoMin(stepList([5, 10, 15, 30, 0], SM.ecoMin(), d)); }},
      {label: 'Testar Standby agora', value: '▶', okOnly: true,
        step: function () { startStandbyNow(); }}
    ];
  }

  function goSamsungHome() {
    allowOldHub = true;
    clearSelfHomeGuards();
    if (speakerOn) toggleSpeaker();
    closeStandbyQR(false);
    dismissChoice();
    if (sheetOpen()) closeSheets();
    lookingUp = '';
    setTVScreenSaver(true);
    if (TV.stopWatch) TV.stopWatch();
    if (TV.returnHome) TV.returnHome(false);
    TV.smartHub(function (ok) {
      if (!ok) {
        try { window.tizen.application.launch('com.samsung.tv.home.mainhub'); } catch (e) {}
        try { window.tizen.application.getCurrentApplication().hide(); } catch (e) {}
      }
    });
  }

  function drawStandbyButtons() {
    setClass($('qrTestBtn'), 'active', !standbyEditing && standbyBtn === 0);
    setClass($('qrSyncBtn'), 'active', !standbyEditing && standbyBtn === 1);
    setClass($('qrEditBtn'), 'active', !standbyEditing && standbyBtn === 2);
  }

  function renderStandbyQR() {
    if (!window.StandbyMgr) return;
    var SM = window.StandbyMgr;
    var onTv = SM.isOnTvService();
    var br = SM.bridgeStatus ? SM.bridgeStatus() : { active: false };
    var list = SM.photos();
    var stEl = $('qrStatus');
    var syncBtn = $('qrSyncBtn');
    var editBtn = $('qrEditBtn');

    if (onTv) {
      if (syncBtn) syncBtn.textContent = '↻ Nova chave QR';
      if (editBtn) editBtn.textContent = br.active ? '🔒 Encerrar acesso' : '🔓 Abrir acesso QR';
      if (br.active && br.qrUrl) {
        // NEVER print the secret #k= encryption key in readable text across the room!
        $('qrUrl').textContent = 'Painel seguro no celular · AES-256 (' + Math.max(1, Math.ceil((br.expiresInSec || 900) / 60)) + ' min)';
        if (window.QRCodeCanvas && $('qrCanvas')) {
          try { window.QRCodeCanvas.draw($('qrCanvas'), br.qrUrl, 280); } catch (e) {}
        }
        if (br.peerConnected) {
          stEl.textContent = '🔒 Celular conectado (criptografia ativa) · ' + list.length + (list.length === 1 ? ' mídia na TV' : ' mídias na TV');
          setClass(stEl, 'online', true);
        } else if (br.connected) {
          stEl.textContent = '🔒 Pronto para escanear (100% na TV, sem PC) · ' + list.length + (list.length === 1 ? ' mídia na TV' : ' mídias na TV');
          setClass(stEl, 'online', true);
        } else {
          stEl.textContent = '○ Conectando sessão criptografada…';
          setClass(stEl, 'online', false);
        }
      } else {
        $('qrUrl').textContent = SM.isOnline() ? 'Acesso pelo celular fechado (clique em Abrir acesso QR)' : 'Iniciando serviço interno da TV…';
        if ($('qrCanvas')) {
          var ctx = $('qrCanvas').getContext('2d');
          if (ctx) { ctx.fillStyle = '#0f172a'; ctx.fillRect(0, 0, 280, 280); }
        }
        stEl.textContent = SM.isOnline()
          ? ('🔒 Acesso pelo celular encerrado · ' + list.length + (list.length === 1 ? ' mídia salva na TV' : ' mídias salvas na TV'))
          : '○ Iniciando serviço interno da TV…';
        setClass(stEl, 'online', false);
      }
    } else {
      if (syncBtn) syncBtn.textContent = '↻ Sincronizar';
      if (editBtn) editBtn.textContent = '✎ Alterar IP';
      var url = SM.serverUrl();
      $('qrUrl').textContent = url;
      if (window.QRCodeCanvas && $('qrCanvas')) {
        try { window.QRCodeCanvas.draw($('qrCanvas'), url + '/', 280); } catch (e) {}
      }
      if (SM.isOnline()) {
        stEl.textContent=SM.syncStatus() || ('● Conectado ao PC · '+list.length+' mídia(s) disponível(is)');
        setClass(stEl, 'online', true);
      } else {
        stEl.textContent = '○ Servidor do PC offline  ·  ' + list.length + (list.length === 1 ? ' mídia salva na TV' : ' mídias salvas na TV');
        setClass(stEl, 'online', false);
      }
    }
    var thumbs = $('qrThumbs');
    thumbs.innerHTML = '';
    if (!list.length) {
      el('div', 'qrThumbEmpty', thumbs, 'Nenhuma mídia pessoal ainda. Escaneie o QR Code ao lado com o celular para enviar fotos, GIFs ou vídeos MP4.');
    } else {
      for (var i = 0; i < Math.min(5, list.length); i++) {
        var it = list[i], box = el('div', 'qrThumb', thumbs);
        if (it.kind === 'video') {
          el('span', 'qrThumbBadge', box, 'VÍDEO');
        } else {
          var tUrl = safeCssUrl(it.src || it.remoteUrl);
          if (tUrl) box.style.backgroundImage = 'url("' + tUrl + '")';
          if (it.kind === 'gif') el('span', 'qrThumbBadge', box, 'GIF');
        }
      }
    }
    setClass($('qrServerBox'), 'open', standbyEditing);
    drawStandbyButtons();
  }

  function openStandbyQR() {
    setClass($('settings'), 'open', false);
    standbyOpen = true;
    standbyBtn = 0;
    standbyEditing = false;
    setClass($('standbyqr'), 'shown', true);
    renderStandbyQR();
    if (window.StandbyMgr) {
      if (window.StandbyMgr.isOnTvService()) {
        window.StandbyMgr.ensureTvService();
        connectTvEvents();
        window.StandbyMgr.openBridge(false, function () { if (standbyOpen) renderStandbyQR(); });
      }
      window.StandbyMgr.sync(true);
      clearInterval(standbyPoll);
      standbyPoll = setInterval(function () {
        if (standbyOpen && !document.hidden && !ecoOn) window.StandbyMgr.sync(false);
      }, 2500);
    }
  }

  function closeStandbyQR(returnToSettings) {
    standbyOpen = false;
    standbyEditing = false;
    clearInterval(standbyPoll);
    standbyPoll = 0;
    var inp = $('qrServerInput');
    if (inp && document.activeElement === inp) inp.blur();
    setClass($('standbyqr'), 'shown', false);
    if (returnToSettings) {
      openSettings();
      for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].standbyQr) st.row = i;
      updateFocus();
    }
  }

  function startStandbyServerEdit() {
    standbyEditing = true;
    setClass($('qrServerBox'), 'open', true);
    var inp = $('qrServerInput');
    inp.value = window.StandbyMgr ? window.StandbyMgr.serverUrl() : 'http://192.168.0.26:8765';
    drawStandbyButtons();
    inp.focus();
    try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (e) {}
  }

  function cancelStandbyServerEdit() {
    standbyEditing = false;
    var inp = $('qrServerInput');
    if (inp && document.activeElement === inp) inp.blur();
    setClass($('qrServerBox'), 'open', false);
    drawStandbyButtons();
  }

  function saveStandbyServerEdit() {
    var inp = $('qrServerInput'), val = inp ? inp.value : '';
    cancelStandbyServerEdit();
    if (!window.StandbyMgr || !window.StandbyMgr.setServer(val)) {
      toast('Endereço inválido. Ex: http://192.168.0.26:8765');
      return;
    }
    renderStandbyQR();
    toast('Endereço atualizado. Sincronizando…');
  }

  function actStandbyQR() {
    if (standbyEditing) { saveStandbyServerEdit(); return; }
    if (standbyBtn === 0) { startStandbyNow(); return; }
    var SM = window.StandbyMgr;
    if (SM && SM.isOnTvService()) {
      if (standbyBtn === 1) {
        toast('Gerando nova chave criptografada…');
        SM.openBridge(true, function (ok) {
          renderStandbyQR();
          toast(ok ? 'Nova chave QR pronta! Sessão anterior invalidada.' : 'Não foi possível gerar nova chave.');
        });
        return;
      }
      var br = SM.bridgeStatus ? SM.bridgeStatus() : { active: false };
      if (br.active) {
        SM.closeBridge(function () {
          renderStandbyQR();
          toast('Acesso pelo celular encerrado com segurança.');
        });
      } else {
        toast('Abrindo sessão criptografada…');
        SM.openBridge(true, function (ok) {
          renderStandbyQR();
          toast(ok ? 'QR Code seguro pronto!' : 'Falha ao abrir sessão.');
        });
      }
      return;
    }
    if (standbyBtn === 1) {
      toast('Sincronizando mídias…');
      if(SM)SM.sync(true,function(ok,detail){
        renderStandbyQR();
        toast(detail || (ok?'Galeria sincronizada com o PC':'Falha ao sincronizar · galeria anterior mantida'));
      });
      return;
    }
    startStandbyServerEdit();
  }

  function formatStandbyTime(d) {
    var base = formatDate('format|h:mm', d.getTime());
    if (window.StandbyMgr && window.StandbyMgr.clockSeconds()) {
      var sec = d.getSeconds();
      return base + ':' + (sec < 10 ? '0' : '') + sec;
    }
    return base;
  }

  function applyClockVisuals(node) {
    var SM = window.StandbyMgr;
    if (!SM || !node) return;
    var cls = [
      'native-fs', 'on',
      'fit-' + SM.fitMode(),
      'clk-' + SM.clockStyle(),
      'fnt-' + SM.clockFont(),
      'sz-' + SM.clockSize(),
      'dsz-' + SM.clockDateSize(),
      'pos-' + SM.clockPos()
    ];
    if (!SM.showClock()) cls.push('no-clock');
    if (!SM.clockDate()) cls.push('no-date');
    node.className = cls.join(' ');

    var col = SM.clockColor();
    var stroke = SM.clockStroke();
    var sCol = SM.clockStrokeColor();
    var shMode = SM.clockShadow();
    var op = (SM.clockOpacity() || 100) / 100;
    var accent = stroke > 0 ? sCol : col;

    var sh = 'none';
    if (shMode === 'soft') sh = '0 4px 18px rgba(0,0,0,.78)';
    else if (shMode === 'strong') sh = '0 6px 26px rgba(0,0,0,.96), 0 2px 6px rgba(0,0,0,.96)';
    else if (shMode === 'glow') sh = '0 0 20px ' + col + ', 0 0 42px ' + accent;

    var clk = node.querySelector('.clock');
    if (clk) {
      var clkFactor = node.id === 'saver' ? (saverBrightnessParts(SM.saverBrightness()).clk / 100) : 1;
      clk.style.color = col;
      clk.style.opacity = (op * clkFactor).toFixed(3);
      if (SM.clockStyle() === 'neon') {
        clk.style.borderColor = accent;
        clk.style.boxShadow = '0 0 28px ' + accent + ', inset 0 0 12px rgba(255,255,255,.12)';
      } else {
        clk.style.borderColor = '';
        clk.style.boxShadow = '';
      }
      var timeEl = clk.querySelector('.time') || clk;
      var dateEl = node.querySelector('.date');
      timeEl.style.color = col;
      timeEl.style.fontWeight = clockTimeWeight(SM.clockFont(), SM.clockBold());
      timeEl.style.webkitTextStroke = stroke > 0 ? (stroke + 'px ' + sCol) : '0px transparent';
      timeEl.style.textShadow = sh;
      if (dateEl) {
        // Explicit 100% solid color so home.css's rgba(255,255,255,0.82) NEVER lets dark shadow bleed through the letters!
        dateEl.style.color = col;
        dateEl.style.opacity = '1';
        dateEl.style.fontWeight = String(SM.clockDateWeight() || 700);
        dateEl.style.webkitTextStroke = '0px transparent';
        var dRadius = stroke > 0 ? (stroke <= 1 ? 1 : stroke <= 2 ? 1.5 : stroke <= 4 ? 2 : 2.5) : 0;
        var dOut = outerOutlineShadow(dRadius, sCol);
        var dSh = shMode === 'soft' ? '0 2px 8px rgba(0,0,0,.7)' : shMode === 'strong' ? '0 3px 12px rgba(0,0,0,.92)' : shMode === 'glow' ? ('0 0 12px ' + col + ', 0 0 22px ' + accent) : 'none';
        dateEl.style.textShadow = dOut ? (dSh !== 'none' ? (dOut + ', ' + dSh) : dOut) : dSh;
      }
    }
  }

  function startStandbyNow() {
    exitEcoMode();
    closeStandbyQR(false);
    dismissChoice();
    perfFull = false;
    if (sheetOpen()) closeSheets();
    if (st.zone === Z.DRAWER) closeDrawer();
    idleAt = Date.now();
    if (window.StandbyMgr && window.StandbyMgr.mode() === 'clock') showAmbient();
    else showSaver();
  }

  function customSaverPhotos() {
    var SM = window.StandbyMgr;
    if (!SM) return [];
    var mode = SM.mode();
    if (mode === 'custom') {
      var mine = SM.photos();
      if (mine.length) {
        return mine.map(function (p) {
          return {
            custom: true,
            kind: p.kind || 'image',
            src: fastMediaSrc(p, SM),
            title: ''
          };
        });
      }
      return [];
    }
    var base = Data.showcase().filter(function (p) { return p.backdrop && (p.source === 'jellyfin' || Data.usable(p.app)); });
    if (base.length) return base.map(function (p) { return { custom: false, kind: 'image', backdrop: p.backdrop, title: p.title, app: p.app, source: p.source }; });
    return localPicks.slice(0, 24).map(function (p) { return { custom: false, kind: 'image', backdrop: p.backdrop, title: p.title, app: p.app, source: 'local' }; });
  }

  function slideHasLiveContent(slideEl) {
    if (!slideEl || !hasClass(slideEl, 'on')) return false;
    var img = slideEl.querySelector('img.main');
    if (img && img.complete && img.naturalWidth > 0) return true;
    var vid = slideEl.querySelector('video.main');
    if (vid && vid.getAttribute('src') && vid.readyState >= 2 && vid.videoWidth > 0) return true;
    return false;
  }

  function pickFallbackMedia(list, SM) {
    if (SM && SM.fallbackImage) {
      var fb = SM.fallbackImage();
      if (fb && (fb.src || (SM.isOnline && SM.isOnline() && fb.remoteUrl))) {
        return { id: fb.id || 'fb', custom: true, kind: 'image', src: fb.src || fb.remoteUrl, title: '' };
      }
    }
    if (list && list.length) {
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (it && it.kind !== 'video' && (it.src || it.backdrop)) return it;
      }
    }
    return null;
  }

  function fillSlide(slideEl, p, wantCover, onReady) {
    slideEl.innerHTML = '';
    var settled = false, readyTimer = 0;
    function finish(ok) {
      if (settled) return;
      settled = true;
      clearTimeout(readyTimer);
      if (onReady) onReady(!!ok);
    }
    if (!p) { finish(false); return; }
    var url = p.src ? p.src : (p.backdrop ? Data.image(p.backdrop, 'original') : '');
    if (!url) { finish(false); return; }

    var raf = window.requestAnimationFrame || function (fn) { return setTimeout(fn, 16); };

    if (p.kind === 'video') {
      var vid = document.createElement('video');
      vid.className = 'main';
      vid.muted = true;
      vid.autoplay = true;
      vid.loop = true;
      vid.playsInline = true;
      vid.preload = 'auto';
      vid.setAttribute('muted', '');
      vid.setAttribute('playsinline', '');
      var frameArmed = false;
      function checkVideoFrame() {
        if (settled || frameArmed) return;
        if (vid.parentNode !== slideEl) { finish(false); return; }
        if (vid.readyState >= 2 && vid.videoWidth > 0) {
          frameArmed = true;
          raf(function () {
            raf(function () {
              if (vid.parentNode !== slideEl) { finish(false); return; }
              finish(true);
            });
          });
        }
      }
      vid.onloadeddata = checkVideoFrame;
      vid.oncanplay = checkVideoFrame;
      vid.onplaying = checkVideoFrame;
      vid.ontimeupdate = checkVideoFrame;
      vid.onerror = function () { finish(false); };
      readyTimer = setTimeout(function () {
        if (vid.parentNode === slideEl && vid.readyState >= 2 && vid.videoWidth > 0) finish(true);
        else finish(false);
      }, 7500);
      vid.src = url;
      slideEl.appendChild(vid);
      try { var pr = vid.play(); if (pr && pr.catch) pr.catch(function () {}); } catch (e) {}
    } else {
      // Zero GPU blur shader cost: only build a tiny 64x36 pre-blurred canvas backdrop when in 'contain' mode!
      var bgCanvas = null;
      if (!wantCover) {
        bgCanvas = document.createElement('canvas');
        bgCanvas.className = 'blurbg';
        bgCanvas.width = 64;
        bgCanvas.height = 36;
        slideEl.appendChild(bgCanvas);
      }
      var img = document.createElement('img');
      img.className = 'main';
      img.alt = '';
      try { img.decoding = 'async'; } catch (e) {}
      function paintImgReady() {
        if (settled) return;
        if (img.parentNode !== slideEl || !img.naturalWidth) { finish(false); return; }
        if (bgCanvas) {
          try {
            var ctx = bgCanvas.getContext('2d');
            if (ctx) ctx.drawImage(img, 0, 0, 64, 36);
          } catch (e) {}
        }
        var donePaint = function () {
          raf(function () {
            if (img.parentNode !== slideEl) { finish(false); return; }
            finish(true);
          });
        };
        if (p.kind !== 'gif' && typeof img.decode === 'function') {
          try { img.decode().then(donePaint, donePaint); } catch (e) { donePaint(); }
        } else {
          donePaint();
        }
      }
      img.onload = paintImgReady;
      img.onerror = function () { finish(false); };
      readyTimer = setTimeout(function () {
        if (img.parentNode === slideEl && img.complete && img.naturalWidth > 0) paintImgReady();
        else finish(false);
      }, 5500);
      img.src = url;
      slideEl.appendChild(img);
      if (img.complete && img.naturalWidth > 0) paintImgReady();
    }
  }

  function clearSlideVideos(slideEl) {
    var vids = slideEl ? slideEl.querySelectorAll('video') : [];
    for (var i = 0; i < vids.length; i++) {
      try { vids[i].pause(); vids[i].removeAttribute('src'); vids[i].load(); } catch (e) {}
    }
  }

  function startClockSecTicker() {
    clearInterval(clockSecTimer);
    clockSecTimer = 0;
    if (!window.StandbyMgr || !window.StandbyMgr.clockSeconds()) return;
    clockSecTimer = setInterval(function () {
      if (ecoOn || document.hidden) return;
      if (saverOn) {
        var clk = $('saver').querySelector('.clock');
        if (clk) tickSaverClock(clk);
      } else if (ambientOn) {
        var aClk = $('ambient').querySelector('.clock');
        if (aClk) aClk.textContent = formatStandbyTime(new Date());
      }
    }, 1000);
  }

  function showCustomSaver() {
    var SM = window.StandbyMgr;
    var photos = customSaverPhotos();
    var photoInterval = SM ? SM.intervalMs() : 15000;
    var mediaDuration = SM ? SM.mediaDurationMs() : 180000;
    saverOn = true; updateFPS();
    stopHomeBg();
    stopHomeSecTicker();
    setTVScreenSaver(false);
    saverPick = null;
    var s = $('saver');
    stopSaverVideos();
    s.innerHTML = '';
    var a = el('div', 'slide', s), b = el('div', 'slide', s);
    el('div', 'shade', s);
    var clock = el('div', 'clock', s);
    el('div', 'time', clock);
    el('div', 'date', clock);
    el('div', 'title', clock);
    var hint = el('div', 'hint', clock);
    el('div', 'saver-dim', s);
    el('div', 'saver-hud', s);
    applyClockVisuals(s);
    applySaverBrightness();
    startClockSecTicker();
    var front = a;
    var currentPos = -1;
    var saverToken = 0;
    var saverFadeCleanup = 0;
    var consecutiveFails = 0;

    function showAt(idx, manual) {
      if (!saverOn) return;
      clearTimeout(saverTimer);
      saverTimer = 0;
      clearTimeout(saverFadeCleanup);
      saverFadeCleanup = 0;
      var myToken = ++saverToken;
      var len = photos.length;
      if (len) currentPos = ((idx % len) + len) % len;
      saverIndex = len ? ((currentPos + 1) % len) : 0;
      var p = len ? photos[currentPos] : null;
      var back = front === a ? b : a;
      var delay = photoInterval;
      var wantCover = !!(SM && SM.fitMode() === 'cover');
      tickSaverClock(clock);
      if (p) {
        if (p.kind === 'video' || p.kind === 'gif') delay = mediaDuration;
        if (manual && len > 1) showSaverHud((currentPos + 1) + ' / ' + len);

        // Zero black screen: if opening Standby onto a video (e.g. Arcanine) or slow media, show a downloaded image immediately underneath!
        if (!slideHasLiveContent(front)) {
          var fb = pickFallbackMedia(photos, SM);
          if (fb && (p.kind === 'video' || (fb.src && fb.src.indexOf('data:') === 0 && fb.src !== p.src))) {
            setClass(front, 'top', false);
            setClass(front, 'prep', true);
            clearSlideVideos(front);
            fillSlide(front, fb, wantCover, function (fbOk) {
              if (!fbOk || !saverOn || myToken !== saverToken) {
                setClass(front, 'prep', false);
                return;
              }
              if (!slideHasLiveContent(back)) {
                void front.offsetWidth;
                setClass(front, 'prep', false);
                setClass(front, 'on', true);
              } else {
                setClass(front, 'prep', false);
              }
            });
          }
        }

        setClass(front, 'top', false);
        setClass(back, 'on', false);
        setClass(back, 'top', false);
        setClass(back, 'prep', true);
        clearSlideVideos(back);

        fillSlide(back, p, wantCover, function (ok) {
          if (!saverOn || myToken !== saverToken) return;
          if (!ok) {
            setClass(back, 'prep', false);
            setClass(back, 'top', false);
            setClass(back, 'on', false);
            clearSlideVideos(back);
            back.innerHTML = '';
            consecutiveFails++;
            if (len > 1 && consecutiveFails < len) {
              saverTimer = setTimeout(function () { showAt(currentPos + 1, false); }, 120);
            } else if (!slideHasLiveContent(front)) {
              var fb2 = pickFallbackMedia(photos, SM);
              if (fb2) {
                setClass(front, 'prep', true);
                fillSlide(front, fb2, wantCover, function (fbOk2) {
                  if (!fbOk2 || !saverOn || myToken !== saverToken) { setClass(front, 'prep', false); return; }
                  void front.offsetWidth;
                  setClass(front, 'prep', false);
                  setClass(front, 'on', true);
                });
              }
            }
            return;
          }
          consecutiveFails = 0;
          clock.children[2].textContent = p.custom ? (p.title || '') : I18N.name(p.title || '');
          saverPick = p.custom ? null : p;
          var target = (!p.custom && Prefs.saverWatch()) ? pickTarget(p) : null;
          hint.textContent = target ? trf('Press OK to watch on {app} · any other button to close', {app: I18N.name(target.app.title)}) : '';
          setClass(back, 'top', true);
          void back.offsetWidth;
          setClass(back, 'prep', false);
          setClass(back, 'on', true);
          var oldSlide = front;
          front = back;
          saverFadeCleanup = setTimeout(function () {
            saverFadeCleanup = 0;
            if (!saverOn || myToken !== saverToken) return;
            setClass(back, 'top', false);
            if (oldSlide && oldSlide !== front) {
              setClass(oldSlide, 'on', false);
              setClass(oldSlide, 'top', false);
              setClass(oldSlide, 'prep', false);
              clearSlideVideos(oldSlide);
              oldSlide.innerHTML = '';
            }
          }, 1380);
          if (delay > 0 && len > 1) {
            saverTimer = setTimeout(function () { showAt(currentPos + 1, false); }, delay);
          }
        });
      }
    }

    saverStepFn = function (dir) {
      if (!photos.length) return;
      consecutiveFails = 0;
      showAt(currentPos + (dir < 0 ? -1 : 1), true);
    };
    showAt(saverIndex, false);
  }

  var perfFull=false, perfID=0, perfStart=null, perfFrames=0, perfHistory=[];
  function tickFPS(t){
    perfID=0;
    if(document.hidden || st.zone!==Z.DRAWER || saverOn || ambientOn || ecoOn) return;
    if(perfStart===null){perfStart=t;perfFrames=0;}
    else perfFrames++;
    var dt=t-perfStart;
    if(dt>=1000 && dt<2500 && perfFrames>0){
      var fps=1000*perfFrames/dt;
      perfHistory.push(fps); if(perfHistory.length>24)perfHistory.shift();
      $('appFrames').textContent=fps.toFixed(1).replace('.',',');
      $('appTime').textContent=(dt/perfFrames).toFixed(1).replace('.',',')+' ms por quadro';
      $('appLow').textContent='Menor média de 1 s  ·  '+Math.min.apply(Math,perfHistory).toFixed(1).replace('.',',')+' FPS';
      if(perfFull){
        var bars=$('frameBars').children;
        for(var j=0;j<bars.length;j++){
          var v=perfHistory[j+perfHistory.length-bars.length];
          bars[j].style.height=v?Math.min(100,100*v/Math.max(60,Math.max.apply(Math,perfHistory)))+'%':'2px';
          bars[j].style.opacity=v?'1':'0.2';
        }
      }
    }
    if(dt>=1000){perfStart=t;perfFrames=0;}
    perfID=window.requestAnimationFrame(tickFPS);
  }
  function updateFPS(){
    var on=st.zone===Z.DRAWER && !document.hidden && !saverOn && !ambientOn && !standbyOpen && !ecoOn;
    if(!on) perfFull=false;
    setClass($('perf'),'shown',on);
    setClass($('perf'),'detailed',on&&perfFull);
    if(on&&!perfID&&window.requestAnimationFrame)perfID=window.requestAnimationFrame(tickFPS);
    if(!on){
      if(!perfID && perfStart===null && !$('frameBars').children.length)return;
      if(perfID)window.cancelAnimationFrame(perfID);
      perfID=0;perfFrames=0;perfStart=null;perfHistory=[];
      $('appFrames').textContent='–'; $('appTime').textContent='Medindo…'; $('appLow').textContent='';
      if($('frameBars').children.length)$('frameBars').innerHTML='';
    } else if(!$('frameBars').children.length){
      for(var j=0;j<24;j++)el('i','sample',$('frameBars'));
    }
  }

  function sheetOpen() { return st.zone === Z.APPS || st.zone === Z.SETTINGS || st.zone === Z.EDIT || st.zone === Z.LANG || st.zone === Z.CITY || st.zone === Z.KEY || st.zone === Z.ABOUT; }

  function updateFocus() {
    syncShelf(); updateFPS();
    var i, list;
    list = $('tabs').children;
    for (i = 0; i < list.length; i++) {
      setClass(list[i], 'on', i === st.tab);
      setClass(list[i], 'focus', st.zone === Z.TOP && st.top === i);
    }
    list = $('buttons').children;
    for (i = 0; i < list.length; i++) setClass(list[i], 'focus', st.zone === Z.TOP && st.top === 3 + i);
    setClass($('quotes'), 'hide', st.zone === Z.TOP && st.top >= 3);
    layoutCards();
    list = $('cards').children;
    var nextCard=st.zone===Z.CARDS?list[st.card]:null;
    if(highlightedCard!==nextCard){
      if(highlightedCard)setClass(highlightedCard,'focus',false);
      if(nextCard)setClass(nextCard,'focus',true);
      highlightedCard=nextCard;
    }
    list = $('tiles').children;
    for (i = 0; i < list.length; i++) setClass(list[i], 'focus', st.zone === Z.SHELF && st.shelf === i);
    revealShelf();
    list = document.querySelectorAll('#drawer .key');
    for (i = 0; i < list.length; i++) setClass(list[i], 'focus', st.zone === Z.DRAWER && st.drawer === i);
    list = document.querySelectorAll('#apps .cell');
    for (i = 0; i < list.length; i++) setClass(list[i], 'focus', st.zone === Z.APPS && st.grid === i);
    var rows = Math.max(1, Math.ceil(others.length / 5)), r = Math.floor(st.grid / 5), first = Math.max(0, Math.min(rows - 3, r - 1));
    $('apps').lastChild.style.webkitTransform = $('apps').lastChild.style.transform = 'translateY(' + (-first * 239) + 'px)';
    focusRows($('settings'), st.row, st.zone === Z.SETTINGS);
    focusRows($('shelfedit'), st.edit, st.zone === Z.EDIT);
    focusRows($('langpick'), st.lang, st.zone === Z.LANG);
    if (langHint) langHint.textContent = I18N.digits((st.lang + 1) + ' / ' + languageChoices().length) + '  ·  ' + tr('OK picks, Back cancels.');
    focusRows($('citypick'), st.city, st.zone === Z.CITY);
    focusRows($('keypick'), st.key, st.zone === Z.KEY);
    setClass(body, 'drawer-open', st.zone === Z.DRAWER);
    var theme=[hasClass(body,'night'),st.zone===Z.DRAWER].join(':');
    if(themeKey!==theme){themeKey=theme;applyHomeBgTheme();}
    if(!homeUsesStandbyBg() && cards.length && photoOf(st.card)!==bgUrl)followSoon();
  }

  function focusRows(sheet, index, on) {
    var rows = sheet.querySelectorAll('.row');
    for (var i = 0; i < rows.length; i++) setClass(rows[i], 'focus', on && i === index);
    var holder = sheet.querySelector('.rows');
    if (!holder) return;
    var visible = 7, first = Math.max(0, Math.min(rows.length - visible, index - 3));
    holder.style.webkitTransform = holder.style.transform = 'translateY(' + (-first * 78) + 'px)';
  }

  function nearest(nodes, x) {
    var best = 0, bestD = 1e9;
    for (var i = 0; i < nodes.length; i++) {
      var r = nodes[i].getBoundingClientRect(), d = Math.abs((r.left + r.right) / 2 - x);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  function centerX(node) {
    if (!node) return 960;
    var r = node.getBoundingClientRect();
    return (r.left + r.right) / 2;
  }

  // MARK: - Top: title, tabs, buttons, quotes

  var TAB_KIND = [null, 'movie', 'tv'];

  function renderTop() {
    $('title').textContent = tr('For You');
    var tabs = $('tabs');
    tabs.innerHTML = '';
    var names = ['Destaques', 'Filmes', 'Séries'];
    for (var i = 0; i < 3; i++) {
      var t = el('button', 'tab', tabs, names[i]);
      hover(t, Z.TOP, i);
    }
    var buttons = $('buttons');
    buttons.innerHTML = '';
    var own = boxKey() !== 'live';
    var defs = [[own ? 'tv' : 'live_tv', own ? boxLabel() : tr('light|Live TV')], ['hdmi', tr('HDMI Inputs')], ['settings', tr('light|Settings')]];
    for (var b = 0; b < 3; b++) {
      var r = el('button', 'round' + (b === 2 ? ' last' : ''), buttons);
      sym(defs[b][0], r);
      el('div', 'tip', r, defs[b][1]);
      hover(r, Z.TOP, 3 + b);
    }
    buttonsRoom = -1;
    placeButtons();
  }

  var buttonsRoom = -1;

  /**
   * The buttons sit at the end edge of the screen: the right, or the left when mirrored. Home Settings > Small clock
   * puts the time there while the picks show (without them the big clock is on screen), and the buttons make room.
   */
  function placeButtons() {
    var clock = $('smallclock'), on = Prefs.cornerClock() && !hasClass(body, 'no-picks');
    setClass(body, 'small-clock', on);
    var room = on ? clock.offsetWidth + 16 : 0, list = $('buttons').children;
    if (room === buttonsRoom) return;
    buttonsRoom = room;
    for (var b = 0; b < list.length; b++) startAt(list[b], 1596 + 88 * b - room);
  }

  function renderQuotes() {
    var q = $('quotes'), coins = Data.activeCoins();
    q.innerHTML = '';
    for (var i = 0; i < coins.length; i++) {
      var item = el('span', 'q', q);
      coin(coins[i], item);
      el('span', '', item, Data.compact(Data.prices[coins[i]]));
    }
  }

  // MARK: - Picks and background
  // The catalogue has no 24-title truncation; image allocation is windowed.

  var cardArt = [];   // each card's poster address as drawn

  /** The three tabs are there to be focused: with a TMDB key, and the picks on top. */
  function tabsOn() { return homeShowsPicks() && (Data.hasKey() || localPicks.length>0) && !Prefs.topClock(); }

  function renderCards() {
    // TVmaze's picks (no TMDB key) are one list of shows: "Shows" stands alone as its name, and no tab takes focus.
    var only = homeShowsPicks() && !localPicks.length && !Prefs.topClock() && Data.showsOnly();
    if (!localPicks.length && !Data.hasKey() && st.tab !== (only ? 2 : 0)) { st.tab = only ? 2 : 0; st.card = 0; }
    var list=(!homeShowsPicks()||Prefs.topClock())?[]:listing(TAB_KIND[st.tab]);
    var holder = $('cards');
    setClass(body, 'no-picks', !list.length);
    placeButtons();   // the small clock comes and goes with the picks
    setClass(body, 'no-key', !tabsOn() && !only);   // as on Android: no title or tabs that could never show anything
    setClass(body, 'shows-only', only);
    if (!tabsOn() && st.zone === Z.TOP && st.top < 3) st.top = 3;
    var same = list.length === cards.length;
    // The poster's address too: a style picked in Posters with ratings changes it for the same picks.
    for (var i = 0; same && i < list.length; i++) same = list[i].id === cards[i].id && list[i].backdrop === cards[i].backdrop && list[i].meta === cards[i].meta && Data.poster(list[i], 'w342') === cardArt[i];
    if (same && holder.children.length === list.length) return;
    layoutKey=null; highlightedCard=null;
    cards = list;
    cardArt = [];
    holder.innerHTML = '';
    for (var c = 0; c < list.length; c++) {
      var p = list[c], card = el('div', p.source==='local'?'card local':'card', holder);
      var img = el('div', 'img', card);
      // Narrow: the poster (the backdrop cropped without one); the wide card fades its backdrop in over it, loaded then.
      var poster = el('div', 'layer', img);
      var art = Data.poster(p, 'w342');
      cardArt.push(art);
      // Materialize artwork only for the viewport and its immediate neighbours.
      el('div', 'layer back', img);
      addCardAppBadge(img, p);
      el('div', 'name', card, (pinned.indexOf(p.id)>=0?'★  ':'')+I18N.name(p.title));
      if (p.meta) el('div', 'meta', card, p.meta);
      hover(card, Z.CARDS, c);
    }
    st.card = Math.min(st.card, Math.max(0, list.length - 1));
    if (!list.length && st.zone === Z.CARDS) st.zone = Z.SHELF;
    backdrop(photoOf(st.card));
    updateFocus();
  }

  /**
   * RPDB's poster on a card, bottom-aligned so its scores' strip is never cropped. Where it doesn't load (a title RPDB
   * doesn't have, a key it refuses, RPDB out of reach), TMDB's as before: a failed background leaves the card empty.
   */
  function ratedPoster(node, p, art) {
    node.style.backgroundPosition = '50% 100%';
    var probe = new Image();
    probe.onerror = function () {
      if (!node.parentNode || !node.parentNode.parentNode || !node.parentNode.parentNode.hasAttribute('data-loaded') || !$('cards').contains(node)) return;
      Data.posterFailed(art);
      var plain = Data.poster(p, 'w342');
      for (var i = 0; i < cards.length; i++) if (cards[i] === p && cardArt[i] === art) cardArt[i] = plain;   // no need to draw the row again
      node.style.backgroundPosition = '';
      node.style.backgroundImage = 'url(' + (plain || Data.image(p.backdrop, 'w780')) + ')';
    };
    probe.src = art;
  }

  /**
   * The card with focus (st.card, also while focus is elsewhere) is the wide one, the others narrow; past the third the
   * row scrolls a card at a time (the holder slides), and the cards at the edges lose their text. Only the holder's
   * transform and the backdrop's opacity animate: the widths change at once (older TVs).
   */
  var layoutKey=null,highlightedCard=null;
  function layoutCards(){
    var key=[st.card,cards.length,rtl,Prefs.liteUI(),document.hidden].join(':');
    if(layoutKey===key)return;
    layoutKey=key;
    var holder = $('cards'), nodes = holder.children, left = 80, scroll = Math.max(0, st.card - 2) * 360;
    for (var i = 0; i < nodes.length; i++) {
      var wide = i === st.card, w = wide ? 1040 : 320, n = nodes[i], at = left - scroll;
      startAt(n, left);
      n.style.width = w + 'px';
      setClass(n, 'wide', wide);
      setClass(n, 'edge', at < 0 || at > 1740);
      var near=!document.hidden && at+w >= -360 && at<=2280;
      if(near && !n.hasAttribute('data-loaded')){
        var poster=n.querySelector('.layer'), art=cardArt[i];
        n.setAttribute('data-loaded','1');
        poster.style.backgroundImage='url('+(art || Data.image(cards[i].backdrop,'w780'))+')';
        if(Data.rated(art))ratedPoster(poster,cards[i],art);
      }else if(!near && n.hasAttribute('data-loaded')){
        n.removeAttribute('data-loaded');
        n.querySelector('.layer').style.backgroundImage='';
      }
      if(wide && near && !n.hasAttribute('data-back')){
        n.setAttribute('data-back','1');
        n.querySelector('.back').style.backgroundImage='url('+Data.image(cards[i].backdrop,Prefs.liteUI()?'w780':'w1280')+')';
      }else if((!wide || !near) && n.hasAttribute('data-back')){
        n.removeAttribute('data-back');n.querySelector('.back').style.backgroundImage='';
      }
      left += w + 40;
    }
    slide(holder, -scroll);
  }

  var bgUrl = null, bgFront = 'bgA', bgImg = null;

  /** A card's photo for the background ('' without cards): small, unless Background blur is off. */
  function photoOf(i) {
    return cards.length ? Data.image(cards[i].backdrop, !Prefs.liteUI() && Prefs.blur() === 3 ? 'w1280' : 'w300') : '';
  }

  /** The focused pick's photo as the background: drawn tiny and stretched, it's already as soft as a heavy blur. */
  function backdrop(url) {
    if(homeUsesStandbyBg() || document.hidden)return;
    if (url === bgUrl) return;
    bgUrl = url;
    var next = bgFront === 'bgA' ? 'bgB' : 'bgA';
    if (!url) {
      bgImg = null;
      setClass($('bgA'), 'on', false);
      setClass($('bgB'), 'on', false);
      return;
    }
    var img = new Image();
    bgImg = img;
    img.onload = function () {
      // Only the newest: two loads of the same photo (Background blur pressed twice) would both draw on `next`, and
      // the second would hide the canvas the first had just shown.
      if (bgImg !== img) return;
      var canvas = $(next), ctx = canvas.getContext('2d');
      // 96, 48 or 24 wide: the smaller, the blurrier once stretched. Off: the photo as it is (up to 1280).
      canvas.width = !Prefs.liteUI() && Prefs.blur() === 3 ? Math.min(1280, img.width) : 96 >> Prefs.blur();
      canvas.height = Math.round(canvas.width * 9 / 16);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      setClass(canvas, 'on', true);
      setClass($(bgFront), 'on', false);
      bgFront = next;
    };
    img.src = url;
  }

  // As HomeView's bgFollow: the background follows the focused pick.
  var BG_FOLLOW_MS = 500, bgTimer = 0;

  /** The focused pick's photo as the background once the focus has rested on it: a quick run along the row fades once. */
  function followSoon() {
    clearTimeout(bgTimer);
    bgTimer = setTimeout(function () {
      if (cards.length) backdrop(photoOf(Math.min(st.card, cards.length - 1)));
    }, BG_FOLLOW_MS);
  }

  function renderClock() {
    var d = new Date(), c = $('clock');
    c.firstChild.textContent = formatHomeClockTime(d);
    applyHomeClockVisuals();
    c.lastChild.textContent = formatDate('format|EEEE, MMMM d', d.getTime());
    $('smallclock').textContent = c.firstChild.textContent;
    placeButtons();   // 9:59 to 10:00: the small clock got wider
  }

  /** On the minute, so the clock never runs late (the 30-second refresh could, by up to 30 s). */
  function tickClock() {
    if (!resting()) renderClock();
    setTimeout(tickClock, 60000 - Date.now() % 60000 + 50);
  }

  // MARK: - Shelf

  var shelfFirst = 0, tileStep = 0, tileLeft = 0;

  function renderShelf() {
    var n = Math.min((shelf.length + 1), SHELF_VISIBLE), gap = 48, pad = 40;
    // 16:9 tiles, as on Android: never taller than 126, and the glass keeps its bottom edge.
    var tw = Math.min(126 * 16 / 9, (1760 - Math.max(0, n - 1) * gap) / Math.max(1, n)), th = tw * 9 / 16;
    var width = n * tw + Math.max(0, n - 1) * gap, left = (1920 - width) / 2;
    var platter = $('platter');
    platter.style.display = n ? '' : 'none';
    platter.style.left = (left - pad) + 'px';
    platter.style.width = (width + 2 * pad) + 'px';
    platter.style.top = (814 + 126 - th) + 'px';
    platter.style.height = (th + 2 * pad) + 'px';
    endAt($('quotes'), 1920 - left - width);
    var tiles = $('tiles');
    tiles.innerHTML = '';
    tileStep = tw + gap;
    tileLeft = left;
    shelfFirst = Math.max(0, Math.min(shelfFirst, (shelf.length + 1) - n));
    for (var i = 0; i < (shelf.length + 1); i++) {
      var t = el('div', 'tile', tiles);
      t.style.top = (854 + 126 - th) + 'px';
      t.style.width = tw + 'px';
      t.style.height = th + 'px';
      if(i===shelf.length){
        setClass(t,'barTools',true);
        el('div','plus',t,'＋');
        el('div','editLabel',t,'Editar apps');
      }else face(shelf[i], t, wordFit(shelf[i].title, tw, 30));
      hover(t, Z.SHELF, i);
    }
    // More apps than fit: a small arrow inside the glass's edge on each side that has more, where no tile reaches
    // even focused (inside the screen's safe area, as on Android).
    platter.innerHTML = '';
    for (var a = 0; a < 2; a++) {
      var arrow = sym('chevron_right', platter);
      arrow.className += (a === 1) === rtl ? ' more back' : ' more';   // the arrow at the start edge points out, toward it
      startAt(arrow, (a ? width + 2 * pad - 14 : 14) - 8.5);
      arrow.style.top = (pad + th / 2 - 8.5) + 'px';
    }
    st.shelf = Math.min(st.shelf, Math.max(0, (shelf.length + 1) - 1));
    placeTiles();
  }

  /** The row slides (a transform on #tiles, which old TVs animate), and the apps it takes past the glass fade out. */
  function placeTiles() {
    var row = $('tiles'), tiles = row.children, n = Math.min((shelf.length + 1), SHELF_VISIBLE);
    for (var i = 0; i < (shelf.length + 1); i++) {
      var shown = i >= shelfFirst && i < shelfFirst + n;
      startAt(tiles[i], tileLeft + i * tileStep);
      tiles[i].style.opacity = shown ? '' : '0';
      tiles[i].style.pointerEvents = shown ? '' : 'none';
    }
    slide(row, -shelfFirst * tileStep);
    var arrows = $('platter').children;
    arrows[0].style.visibility = shelfFirst > 0 ? '' : 'hidden';
    arrows[1].style.visibility = shelfFirst + n < (shelf.length + 1) ? '' : 'hidden';
  }

  /** Scrolls the shelf, one app at a time, so the focused app is shown. */
  function revealShelf() {
    var n = Math.min((shelf.length + 1), SHELF_VISIBLE);
    var first = Math.max(0, Math.min(Math.max(shelfFirst, st.shelf - n + 1), Math.min(st.shelf, (shelf.length + 1) - n)));
    if (first === shelfFirst || !(shelf.length + 1)) return;
    shelfFirst = first;
    placeTiles();
  }

  // MARK: - Drawer

  var drawerItems = [], drawerInputs = 0;

  function renderDrawer() {
    var d = $('drawer');
    d.innerHTML = '';
    drawerItems = [];
    var shown = orderedInputs();
    for (var i = 0; i < shown.length; i++) {
      var x = shown[i];
      drawerItems.push({label: x.label || tr('Live TV'), symbol: x.symbol, off: !x.connected, run: launcher(x.id, x.label)});
    }
    drawerInputs = drawerItems.length;
    drawerItems.push({label: tr('All Apps'), symbol: 'apps', run: openApps});
    drawerItems.push({label: 'Standby', symbol: 'bedtime', run: startStandbyNow});
    drawerItems.push({label: tr('Home Settings'), symbol: 'settings', run: openSettings});
    if (TV.canOpenSettings) drawerItems.push({label: tr('TV Settings'), symbol: 'tv_settings', run: tvSettings});
    // samsung_hub_shortcut: where another tool made Free My TV the TV's Home app, the Home key no longer opens Smart
    // Hub, so the drawer keeps a way to it. A product name: not translated.
    /* Old Samsung Hub intentionally only reachable via Settings -> 1st option */
    var n = drawerItems.length, gap = 18, groupGap = 56, groups = drawerInputs > 0 && drawerInputs < n ? 2 : 1;
    var tw = Math.min(230, (1760 - Math.max(0, n - groups) * gap - (groups - 1) * groupGap) / Math.max(1, n));
    var xPos = 80;
    for (var k = 0; k < n; k++) {
      if (k === drawerInputs && k > 0) {
        xPos += groupGap - gap;
        startAt(el('div', 'row-title', d, tr('Shortcuts')), xPos + 4);
      }
      if (k === 0 && drawerInputs) startAt(el('div', 'row-title', d, tr('Inputs')), 84);
      var item = drawerItems[k], key = el('div', 'key glass' + (item.off ? ' off' : ''), d);
      startAt(key, xPos);
      key.style.width = tw + 'px';
      sym(item.symbol, key);
      el('div', 'label', key, I18N.name(item.label));
      hover(key, Z.DRAWER, k);
      xPos += tw + gap;
    }
    renderPanels();
    updateFocus();
  }

  function renderPanels() {
    var d = $('drawer');
    var old = d.querySelectorAll('.panel');
    for (var o = 0; o < old.length; o++) d.removeChild(old[o]);
    var wx = Prefs.weather(), coins = Data.activeCoins(), qt = coins.length > 0;
    var split = 80 + 1760 * 0.585;
    if (wx) {
      var w = el('div', 'panel glass', d);
      w.id = 'weather';
      startAt(w, 80);
      w.style.width = ((qt ? split - 16 : 1840) - 80) + 'px';
      renderWeather(w);
    }
    if (qt) {
      var q = el('div', 'panel glass', d);
      q.id = 'prices';
      var left = wx ? split + 16 : 80;
      startAt(q, left);
      q.style.width = (1840 - left) + 'px';
      renderPrices(q, coins);
    }
  }

  function renderWeather(card) {
    el('div', 'head', card, Data.city || tr('Weather'));
    var w = Data.weather;
    if (!w) {
      el('div', 'cond', card, tr('No weather data right now.')).style.top = '96px';
      return;
    }
    var now = el('div', 'now', card);
    sym(Data.symbol(w.code, w.isDay), now);
    el('span', 'temp', now, Data.degrees(w.temp));
    el('div', 'cond', card, Data.condition(w.code, w.isDay));
    var parts = weatherParts(w);
    extraKey = parts.join(' · ');
    if (parts.length) extraShown = fitExtra(el('div', 'extra', card, extraKey), parts);
    else extraShown = '';
    setClass(card, 'with-extra', !!extraShown);   // the card grows the line only when it has one: otherwise, main's
    el('div', 'range', card, trf('H:{max}', {max: Data.degrees(w.max)}) + '   ' + trf('L:{min}', {min: Data.degrees(w.min)}));
    el('div', 'split', card);
    // Home Settings → Forecast: the next 6 hours or the next 5 days (the hours until a forecast has days).
    var days = Prefs.forecast() === 'days' && w.days && w.days.length > 0, list = days ? w.days : w.hours, n = days ? 5 : 6;
    var hours = el('div', 'hours', card), width = parseFloat(card.style.width) - 30 - 422, hw = width / n;
    for (var i = 0; list && i < list.length && i < n; i++) {
      var h = el('div', 'hour', hours), x = list[i];
      startAt(h, hw * i);
      h.style.width = hw + 'px';
      el('div', 't', h, days ? Data.weekday(x.at) : Data.hour(x.at));
      sym(Data.symbol(x.code, days || x.day), h);
      var t = el('div', 'd', h, Data.degrees(days ? x.max : x.temp));
      if (days) el('span', 'low', t, Data.degrees(x.min));
    }
    var sun = el('div', 'sun', card);
    if (w.sunrise) { var a = el('span', '', sun); sym('sunrise', a); a.appendChild(document.createTextNode(trf('Sunrise {time}', {time: Data.time(w.sunrise)}))); }
    if (w.sunset) { var b = el('span', '', sun); sym('sunset', b); b.appendChild(document.createTextNode(trf('Sunset {time}', {time: Data.time(w.sunset)}))); }
  }

  var extraShown = '', extraKey = '';

  /**
   * The line under the condition, part by part: rain in the next two hours, the UV index by day, the air quality from
   * moderate up. Empty when it has nothing to say (no rain coming, night, clean air): then the card is the one on main.
   */
  function weatherParts(w) {
    var parts = [], rain = Data.rainIn(Date.now());
    // 0: it rains now, which the line above says; -1: no rain in the two hours ahead; null: the forecast doesn't reach.
    if (rain > 0) parts.push(trf('Rain in ~{time}', {time: trf('{n} min', {n: Math.max(5, Math.round(rain / 5) * 5)})}));
    if (w.uv >= 3 && w.isDay) parts.push(trf('UV {n}', {n: Math.round(w.uv)}));   // the day's highest, so not at night
    var air = Data.air;
    // 51 is where the US AQI says moderate: good air is what a weather card needn't spell out.
    if (air && air.aqi !== null && air.aqi !== undefined && air.aqi >= 51) parts.push(trf('AQI {n}', {n: Math.round(air.aqi)}));
    return parts;
  }

  /** Never a cut at the edge: the line is set smaller first, and then its last part goes (the air quality, then the UV). */
  function fitExtra(line, parts) {
    var sizes = [21, 19];
    for (var i = 0; i < sizes.length; i++) {
      line.style.fontSize = sizes[i] + 'px';
      if (line.scrollWidth <= line.clientWidth + 1) return line.textContent;
    }
    while (parts.length > 1 && line.scrollWidth > line.clientWidth + 1) {
      parts.pop();
      line.textContent = parts.join(' · ');
    }
    return line.textContent;
  }

  // "Rain in ~40 min" counts down between forecasts: the card is drawn again when its line would read otherwise.
  setInterval(function () {
    if (!resting() && Prefs.weather() && Data.weather && weatherParts(Data.weather).join(' · ') !== extraKey) renderPanels();
  }, 60000);

  function renderPrices(card, coins) {
    el('div', 'head', card, tr('Crypto'));
    var stale = Data.staleness(Data.pricesAt, 5 * 60000);
    el('div', 'side', card, stale ? trf('quotes|{ago}', {ago: stale}) : tr('24h change'));
    for (var j = 0; j < coins.length; j++) {
      var i = coins[j], row = el('div', 'coin', card);
      row.style.top = (86 + 52 * j) + 'px';
      coin(i, row);
      el('span', 'n', row, Data.coinName(i));
      el('span', 'p', row, Data.money(Data.prices[i]));
      var ch = Data.changes[i];
      if (!isNaN(ch)) el('span', 'c ' + (ch >= 0 ? 'up' : 'down'), row, Data.change(ch));
    }
  }

  function openDrawer() {
    if (!drawerItems.length) return;
    var tiles = $('tiles').children;
    st.zone = Z.DRAWER;
    st.drawer = Math.min(drawerItems.length - 1, nearest(document.querySelectorAll('#drawer .key'), centerX(tiles[st.shelf])));
    updateFocus();
  }

  function closeDrawer() {
    var keys = document.querySelectorAll('#drawer .key');
    st.zone = Z.SHELF;
    if (shelf.length) st.shelf = nearest($('tiles').children, centerX(keys[st.drawer]));
    updateFocus();
  }

  // MARK: - All Apps

  function renderApps() {
    var sheet = $('apps');
    sheet.firstChild.textContent = tr('All Apps');
    var grid = sheet.lastChild;
    grid.innerHTML = '';
    for (var i = 0; i < others.length; i++) {
      var r = Math.floor(i / 5), c = i % 5, cell = el('div', 'cell', grid);
      startAt(cell, 130 + c * 340);
      cell.style.top = (196 + r * 239) + 'px';
      face(others[i], el('div', 'face', cell), wordFit(others[i].title, 300, 34));
      el('div', 'label', cell, I18N.name(others[i].title));
      hover(cell, Z.APPS, i);
    }
  }

  function openApps() {
    renderApps();
    st.zone = Z.APPS;
    st.grid = 0;
    setClass($('apps'), 'open', true);
    fitLogos($('apps'));
    updateFocus();
  }

  function closeSheets() {
    editFromBar=false;dismissChoice();if(standbyOpen)closeStandbyQR(false);
    setClass($('apps'), 'open', false);
    setClass($('settings'), 'open', false);
    setClass($('shelfedit'), 'open', false);
    setClass($('langpick'), 'open', false);
    setClass($('about'), 'open', false);
    closeField('citypick');
    closeField('keypick');
    setClass($('citypick'), 'open', false);
    setClass($('keypick'), 'open', false);
    langHint = null;
    st.zone = Z.SHELF;
    updateFocus();
  }

  // MARK: - Home Settings

  /** '' for Home Settings, 'quotes' for the Quotes widget's own list (its on/off and its coins), in the same sheet. */
  var settingsPage = '';

  /** The Quotes widget's list: the widget on or off, then one row per coin (the Dollar only where it can show). */
  function quoteRows() {
    var rows = [{label: tr('Quotes widget'), toggle: Prefs.quotes(),
      step: function () { Prefs.set('quotes', !Prefs.quotes()); Data.settingsChanged(); }}];
    var count = Data.dollarRow() ? 4 : 3;
    for (var i = 0; i < count; i++) {
      (function (i) {
        rows.push({label: Data.coinName(i), toggle: Prefs.quotes() && Prefs.coin(i), dim: !Prefs.quotes(),
          step: function () { if (Prefs.quotes()) { Prefs.setCoin(i, !Prefs.coin(i)); Data.settingsChanged(); } }});
      })(i);
    }
    return rows;
  }

  /** The Quotes widget's row in Home Settings: Off, or the coins it shows (BTC · ETH…). */
  function quotesValue() {
    if (!Prefs.quotes()) return tr('Off');
    var names = ['BTC', 'ETH', 'SOL', tr('Dollar')], on = [];
    var count = Data.dollarRow() ? 4 : 3;
    for (var i = 0; i < count; i++) if (Prefs.coin(i)) on.push(names[i]);
    return on.length ? on.join(' · ') : tr('On');
  }

  function openQuotes() {
    settingsPage = 'quotes';
    st.row = 0;
    renderSettings();
  }

  /** Back from the Quotes widget's list: Home Settings, on the row that opened it. */
  function closeQuotes() {
    settingsPage = '';
    renderSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].quotes) st.row = i;
    updateFocus();
  }

  function settingRows() {
    if(settingsPage==='numbers')return numberRows();
    if(settingsPage==='assign')return assignRows();
    if (settingsPage === 'quotes') return quoteRows();
    if (settingsPage === 'clock') return clockSettingsRows();
    if (settingsPage === 'homeclock') return homeClockSettingsRows();
    if (settingsPage === 'wallpaper') return wallpaperSettingsRows();
    var unit = Prefs.temperature(), theme = Prefs.theme(), clock = Prefs.clockFormat();
    var auto = tr('Automatic'), picked = pickedLanguage();
    var rows = standbySettingsRows().concat([
      {label: tr('Language'), value: picked === 'auto' ? auto : I18N.languageName(picked), opens: true, language: true,
        step: function (d) { if (d >= 0) openLanguages(); }},
      {label: tr('Temperature'), value: unit === 'C' ? '°C' : unit === 'F' ? '°F' : tr('unit|Automatic'),
        step: function (d) { cycle('temperature', ['auto', 'C', 'F'], unit, d); renderPanels(); }},
      {label: tr('Theme'), value: theme === 'light' ? tr('Light') : theme === 'dark' ? tr('Dark') : theme === 'schedule' ? tr('Schedule') : auto,
        step: function (d) { cycle('theme', ['auto', 'light', 'dark', 'schedule'], theme, d); checkNight(); }},
      {label: tr('Background blur'), value: [tr('blur|Low'), tr('blur|Medium'), tr('blur|High'), tr('Off')][Prefs.blur()],
        step: function (d) {
          Prefs.set('blur', (Prefs.blur() + (d || 1) + 4) % 4);
          if (!bgUrl) return;
          bgUrl = null;
          backdrop(photoOf(Math.min(st.card, cards.length - 1)));
        }},
      {label: tr('Clock'), value: clock === '24' ? tr('24 hours') : clock === '12' ? tr('12 hours') : auto,
        step: function (d) {
          cycle('clockFormat', ['auto', '24', '12'], clock, d);
          I18N.setClock(Prefs.clockFormat());
          renderClock();
          renderPanels();
        }},
      Data.hasKey() || Prefs.keylessPicks() ? {label: tr('Top of the screen'), value: Prefs.topClock() ? tr('Clock') : tr('Picks'),
        step: function () { Prefs.set('topClock', !Prefs.topClock()); renderCards(); }} : null,
      {label: tr('Small clock'), toggle: Prefs.cornerClock(),
        step: function () { Prefs.set('cornerClock', !Prefs.cornerClock()); placeButtons(); }},
      {label: tr('Thick focus frame'), toggle: Prefs.thickFocus(),
        step: function () { Prefs.set('thickFocus', !Prefs.thickFocus()); applyFrame(); }},
      {label: tr('Dim'), value: dimName(),
        step: function (d) { cycle('dim', ['off', 'low', 'medium', 'high', 'auto'], Prefs.dim(), d); applyDim(); }},
      {label: tr('Screensaver'), value: saverMode() === 'clock' ? tr('Clock') : tr('Photos'),
        step: function (d) { cycle('saver', ['photos', 'clock'], saverMode(), d); }},
      {label: tr('Picks per tab'), value: String(I18N.digits(Prefs.cards())),
        step: function (d) { Prefs.set('cards', 3 + (Prefs.cards() - 3 + (d || 1) + 4) % 4); renderCards(); }},
      {label: tr('Cartoons and anime'), toggle: !Prefs.hideAnimation(),
        step: function () { Prefs.set('hideAnimation', !Prefs.hideAnimation()); collectPicks(); renderCards(); Data.refresh(); }},
      // Trakt, with the person's own API app in config.properties: OK signs in with a code, or (twice) out.
      Trakt.available() ? {label: 'Trakt', value: accountValue(Trakt, function () { return trf('{url}, code {code}', {url: Trakt.url, code: Trakt.code}); }),
        okOnly: true, step: function () { accountOk(Trakt, 'Trakt'); }} : null,
      {label: tr('Watch from the screensaver'), toggle: Prefs.saverWatch(),
        step: function () { Prefs.set('saverWatch', !Prefs.saverWatch()); }},
      {label: tr('Weather widget'), toggle: Prefs.weather(),
        step: function () { Prefs.set('weather', !Prefs.weather()); renderPanels(); }},
      {label: tr('City'), value: Prefs.city() || '—', opens: true, city: true,
        step: function (d) { if (d >= 0) openCities(); }},
      {label: tr('Forecast'), value: Prefs.forecast() === 'days' ? tr('Next days') : tr('Next hours'),
        step: function (d) { cycle('forecast', ['hours', 'days'], Prefs.forecast(), d); renderPanels(); }},
      // One row for the widget and its coins: OK opens their list.
      {label: tr('Quotes widget'), value: quotesValue(), opens: true, quotes: true,
        step: function (d) { if (d >= 0) openQuotes(); }}
    ]);
    rows.push({label: tr('TMDB key'), value: Prefs.tmdbKey().length >= 4 ? '•••• ' + Prefs.tmdbKey().slice(-4) : tr('Not set'), opens: true, tmdb: true,
      step: function (d) { if (d >= 0) openKey('tmdb'); }});
    // Without a key: shows from TVmaze, off until switched on here, and named since the TV then talks to it.
    if (!Data.hasKey() && !TV.oldRoots && !Data.kidsPicks) {
      rows.push({label: tr('Picks without a key'), value: Prefs.keylessPicks() ? 'TVmaze' : tr('Off'),
        step: function () { Prefs.set('keylessPicks', !Prefs.keylessPicks()); Data.keyChanged(); }});
    }
    // Watchmode: a pick opens on its title where the TV's app takes one (TV.takesTitle: Prime Video on Samsung, Prime
    // Video and Apple TV on LG, #585).
    rows.push({label: tr('Watchmode key'), value: Prefs.watchmodeKey().length >= 4 ? '•••• ' + Prefs.watchmodeKey().slice(-4) : tr('Not set'),
      opens: true, watchmode: true, step: function (d) { if (d >= 0) openKey('watchmode'); }});
    var styles = ['off', 'bar', 'blocks', 'rounded', 'boxes', 'custom'];
    var styleNames = {off: tr('Off'), bar: tr('rpdb|Dark bar'), blocks: tr('rpdb|Blocks'), rounded: tr('rpdb|Rounded blocks'),
      boxes: tr('rpdb|Boxes'), custom: tr('rpdb|Custom')};
    rows.push({label: tr('Posters with ratings'), value: styleNames[Prefs.rpdbStyle()],
      step: function (d) { cycle('rpdbStyle', styles, Prefs.rpdbStyle(), d); Data.rpdbChanged(); }});
    if (Prefs.rpdbStyle() === 'custom') {
      rows.push({label: tr('RPDB key'), value: Prefs.rpdbKey().length >= 4 ? '•••• ' + Prefs.rpdbKey().slice(-4) : tr('Not set'),
        opens: true, rpdb: true, step: function (d) { if (d >= 0) openKey('rpdb'); }});
    }
    var sv = Data.services();
    if (sv.length) {
      var someOff = false;   // only the services this TV has count
      for (var q = 0; q < sv.length; q++) someOff = someOff || Prefs.serviceOff(sv[q].key);
      rows.push({label: tr('Picks from'), value: someOff ? tr('services|Some') : tr('services|All'),
        step: function () { Prefs.set('servicesOff', []); Data.settingsChanged(); }});
      for (var j = 0; j < sv.length; j++) {
        (function (key, name) {
          rows.push({label: name, toggle: !Prefs.serviceOff(key),
            step:function(){Prefs.setServiceOff(key,!Prefs.serviceOff(key));collectPicks();renderCards();Data.refresh();Data.settingsChanged();}});
        })(sv[j].key, sv[j].name);
      }
    }
    var openers = (nuvio() ? ['nuvio'] : []).concat(Data.litefin() ? ['litefin'] : []);
    if (openers.length) {
      var open = openers.indexOf(Prefs.openPicks()) >= 0 ? Prefs.openPicks() : 'apps';
      rows.push({label: tr('Open picks in'), value: open === 'nuvio' ? 'Nuvio' : open === 'litefin' ? 'Litefin' : tr('Streaming apps'),
        step: function (d) { cycle('openPicks', ['apps'].concat(openers), open, d); Data.jellyfinChanged(); }});
    }
    if (open === 'litefin') {
      var server = Jellyfin.server();
      rows.push({label: tr('Jellyfin server'), value: server ? server.replace(/^https?:\/\//, '') : tr('Not set'), opens: true, jellyfin: true,
        step: function (d) { if (d >= 0) openKey('jellyfin'); }});
      if (server) {
        rows.push({label: 'Jellyfin', value: accountValue(Jellyfin, function () { return trf('Quick Connect code {code}', {code: Jellyfin.code}); }),
          okOnly: true, step: function () { accountOk(Jellyfin, 'Jellyfin'); }});
      }
    }
    rows.push({label: tr('Live TV button'), value: boxLabel(),
      step: function (d) {
        var boxes = ['live', 'hdmi1', 'hdmi2', 'hdmi3', 'hdmi4'];
        if (TV.tvPlus()) boxes.push('tvplus');
        cycle('boxInput', boxes, boxKey(), d);
        renderTop();
      }});
    rows.push({label: tr('Inputs'), value: '›', inputs: true, step: function (d) { if (d >= 0) openInputsEdit(); }});
    if (TV.canReturnHome) {
      rows.push({label: tr('Home button'), value: Prefs.homeReturns() ? 'Free My TV' : tr('home|TV home screen'),
        step: function () { Prefs.set('homeReturns', !Prefs.homeReturns()); TV.returnHome(Prefs.homeReturns()); }});
    }
    rows.push({label: tr('Shelf'), value: '›', shelf: true, step: function (d) { if (d >= 0) openShelfEdit(); }});
    // LG only: its own home screen is what shows when an app opened from here is closed; the service brings us back.
    if (TV.canComeBack()) rows.push({label: tr('Return to Free My TV'), toggle: Prefs.returnApp(), step: stepReturn});
    rows.push({label: tr('About this TV'), value: '›', about: true, step: function (d) { if (d >= 0) openAbout(); }});
    if (TV.canOpenSettings) rows.push({label: tr('TV Settings'), value: '›', step: function (d) { if (d >= 0) tvSettings(); }});
    rows = rows.filter(function (r) { return !!r; });   // rows a TV or a build doesn't have (Trakt)
    if (theme === 'schedule') {
      rows.splice(3, 0, {label: tr('Dark from'), value: clockText(Prefs.darkFrom()),
        step: function (d) { Prefs.set('darkFrom', (Prefs.darkFrom() + (d || 1) * 30 + 1440) % 1440); checkNight(); }},
        {label: tr('Dark until'), value: clockText(Prefs.darkUntil()),
        step: function (d) { Prefs.set('darkUntil', (Prefs.darkUntil() + (d || 1) * 30 + 1440) % 1440); checkNight(); }});
    }
    return rows;
  }

  /** "7:00 PM" or "19:00" as the Clock row and the language say (Data.time: also right without Intl, on Tizen 2). */
  function clockText(m) {
    return Data.time(new Date(2000, 0, 1, Math.floor(m / 60), m % 60).getTime());
  }

  /** LG: on only once the TV has let the service read which app is in front (it may ask the person first). */
  function stepReturn() {
    if (Prefs.returnApp()) { TV.stopReturn(); Prefs.set('returnApp', false); return; }
    TV.askReturn(function (ok) {
      if (ok) Prefs.set('returnApp', true); else toast(tr("The TV didn't allow it."));
      if (st.zone === Z.SETTINGS) renderSettings();
    });
  }

  function cycle(name, values, current, d) {
    var i = values.indexOf(current);
    Prefs.set(name, values[(i + (d || 1) + values.length) % values.length]);
  }

  var rowsNow = [], leaving = null, leavingTimer = 0;

  /**
   * An account row's words (Trakt's): the code while signing in, then the account's name. How a sign-in went (declined,
   * the code expired, no connection) is a toast: those lines are wider than the row in most languages.
   */
  function accountValue(account, codeText) {
    if (account.code) return codeText();
    if (account.busy()) return tr('Connecting…');
    if (account.signedIn()) return leaving === account ? tr('Sign out') : account.user() || tr('Signed in');
    return tr('Sign in');
  }

  function watchAccount(account, onChange) {
    var said = '';
    account.onChange(function () {
      onChange();
      var message = account.message();
      if (message && message !== said) toast(message);
      said = message;
      if (st.zone === Z.SETTINGS) renderSettings();
    });
  }

  /** The sign-out question is over (answered, the row left, or its toast gone): the row reads the account again. */
  function accountStays() {
    clearTimeout(leavingTimer);
    if (!leaving) return;
    leaving = null;
    setClass($('toast'), 'on', false);
    if (st.zone === Z.SETTINGS) renderSettings();
  }

  /** OK on an account row: a code to sign in with; signed in, a first OK asks, a second signs out. */
  function accountOk(account, name) {
    if (!account.signedIn()) { if (!account.busy()) account.signIn(); return; }
    if (leaving !== account) {
      accountStays();
      leaving = account;
      toast(trf("Sign out of {name}? The picks go back to TMDB's alone.", {name: account.user() || name}));
      // The question lasts as long as its toast: a second OK later (or a click after the pointer came back) asks again.
      leavingTimer = setTimeout(accountStays, 6000);
      return;
    }
    accountStays();
    account.signOut();
  }

  function renderSettings() {
    var box = $('settings').firstChild;
    box.innerHTML = '';
    var title = el('div', 'title', box);
    sym('settings', title);
    title.appendChild(document.createTextNode(settingsPage==='numbers'?'Atalhos numéricos':settingsPage==='assign'?'Escolher atalho '+editingNumber:settingsPage === 'quotes' ? tr('Quotes widget') : settingsPage === 'clock' ? 'Relógio do Standby' : settingsPage === 'homeclock' ? 'Relógio da Área de Trabalho' : settingsPage === 'wallpaper' ? 'Personalizar Wallpaper' : tr('Home Settings')));
    var list = el('div', 'list', box), holder = el('div', 'rows', list);
    rowsNow = settingRows();
    list.style.height = Math.min(rowsNow.length, 7) * 78 + 'px';
    for (var i = 0; i < rowsNow.length; i++) {
      var r = rowsNow[i], row = el('div', 'row' + (r.dim ? ' dim' : ''), holder, I18N.name(r.label));
      if (r.toggle !== undefined) setClass(el('div', 'toggle', row), 'on', r.toggle);
      else {
        var v = el('span', 'value', row);
        if (r.value === '›') v.textContent = '›';
        else if (r.opens) { v.appendChild(document.createTextNode(I18N.name(r.value))); el('span', 'chev', v, '›'); }
        else if (r.okOnly) v.textContent = r.value;   // OK acts, the arrows don't: no chevrons
        else { el('span', 'chev', v, '‹'); v.appendChild(document.createTextNode(I18N.name(r.value))); el('span', 'chev', v, '›'); }
      }
      hover(row, Z.SETTINGS, i);
    }
    el('div','hint',box,settingsPage==='numbers'?'OK para editar · 0 alterna o Spotify':settingsPage==='assign'?'OK para salvar · Voltar para cancelar':tr('OK or the arrows change the value.'));
    updateFocus();
  }

  function syncSettingsRows() {
    var focusLabel = rowsNow[st.row] && rowsNow[st.row].label;
    if (settingRows().length === rowsNow.length) return;
    renderSettings();
    if (focusLabel) {
      for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].label === focusLabel) { st.row = i; break; }
    }
    st.row = Math.max(0, Math.min(rowsNow.length - 1, st.row));
    updateFocus();
  }

  function openSettings() {
    returnFromNumbers=false;
    st.zone = Z.SETTINGS;
    st.row = 0;
    settingsPage = '';
    renderSettings();
    setClass($('settings'), 'open', true);
    updateFocus();
  }

  // MARK: - Language: a list of every catalogue in its own name, as on Android (moving through it doesn't switch the app)

  var langHint = null;

  function languageChoices() {
    return ['auto'].concat(I18N.languages());
  }

  /** The language in use: "auto", or the catalogue the setting resolved to ("pt-BR" in config.properties is "pt"). */
  function pickedLanguage() {
    return Prefs.language() === 'auto' ? 'auto' : I18N.lang;
  }

  function renderLanguages() {
    var box = $('langpick').firstChild, choices = languageChoices(), current = choices.indexOf(pickedLanguage());
    box.innerHTML = '';
    el('div', 'title', box, tr('Language'));
    var list = el('div', 'list', box), holder = el('div', 'rows', list);
    list.style.height = Math.min(choices.length, 7) * 78 + 'px';
    for (var i = 0; i < choices.length; i++) {
      var row = el('div', 'row', holder, choices[i] === 'auto' ? tr('Automatic') : I18N.languageName(choices[i]));
      if (i === current) sym('check', el('span', 'value', row));
      hover(row, Z.LANG, i);
    }
    langHint = el('div', 'hint', box);
    updateFocus();
  }

  function openLanguages() {
    setClass($('settings'), 'open', false);
    st.zone = Z.LANG;
    st.lang = Math.max(0, languageChoices().indexOf(pickedLanguage()));
    renderLanguages();
    setClass($('langpick'), 'open', true);
    updateFocus();
  }

  /** OK: the language under the focus; Back: none. Either way, back to Home Settings, on the Language row. */
  function closeLanguages(pick) {
    setClass($('langpick'), 'open', false);
    langHint = null;
    var code = languageChoices()[st.lang];
    if (pick && code !== pickedLanguage()) {
      Prefs.set('language', code);
      I18N.set(Prefs.language());
      direction();
      renderAll();
      Data.refresh();   // the picks' titles and genres come in the new language
    }
    openSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].language) st.row = i;
    updateFocus();
  }

  // MARK: - Text fields: typed with the TV's keyboard (the city, the TMDB key)

  /** A row with a text field; on the TV, the focus in it brings up the keyboard. */
  function textField(holder, zone, value, placeholder, label) {
    var field = el('input', '', el('div', 'row field', holder));
    field.type = 'text';
    field.value = value;
    field.placeholder = placeholder;
    field.setAttribute('aria-label', label);
    field.setAttribute('autocomplete', 'off');
    field.setAttribute('spellcheck', 'false');
    hover(field.parentNode, zone, 0);
    return field;
  }

  function fieldOf(sheet) { return $(sheet).querySelector('input'); }

  function typingIn(sheet) { var f = fieldOf(sheet); return !!f && document.activeElement === f; }

  /** Into the field: the TV shows its keyboard. */
  function openField(sheet) {
    var f = fieldOf(sheet);
    if (!f) return;
    f.focus();
    try { f.setSelectionRange(f.value.length, f.value.length); } catch (e) {}
  }

  function closeField(sheet) {
    if (typingIn(sheet)) fieldOf(sheet).blur();
  }

  // MARK: - City: typed with the TV's keyboard, found by Open-Meteo, as on Android (the weather is for its coordinates)

  var cityFound = [], cityStatus = '', cityTimer = 0, citySeq = 0;

  /** The field to type in, the Search row, then the places found. */
  function cityRows() { return 2 + cityFound.length; }

  function renderCities() {
    var box = $('citypick').firstChild, old = fieldOf('citypick'), typed = old ? old.value : '', inField = typingIn('citypick');
    box.innerHTML = '';
    el('div', 'title', box, tr('City'));
    var list = el('div', 'list', box), holder = el('div', 'rows', list);
    list.style.height = Math.min(cityRows(), 7) * 78 + 'px';
    textField(holder, Z.CITY, typed, tr("Type the city's name"), tr('City'));
    var search = el('div', 'row', holder, tr('Search'));
    forward(el('span', 'value', search));
    hover(search, Z.CITY, 1);
    for (var i = 0; i < cityFound.length; i++) {
      var row = el('div', 'row', holder, cityFound[i].label);
      hover(row, Z.CITY, 2 + i);
    }
    el('div', 'hint', box, cityStatus || tr('OK picks, Back cancels.'));
    if (inField) openField('citypick');   // a message that went away while typing: the keyboard stays
    updateFocus();
  }

  function openCities() {
    setClass($('settings'), 'open', false);
    st.zone = Z.CITY;
    st.city = 0;
    cityFound = [];
    cityStatus = '';
    $('citypick').firstChild.innerHTML = '';
    renderCities();
    setClass($('citypick'), 'open', true);
    openField('citypick');
  }

  function setCityStatus(text) {
    cityStatus = text;
    clearTimeout(cityTimer);
    // Clears only the hint: a new render would rebuild the field and interrupt the TV's keyboard while someone types.
    if (text && text !== tr('Searching…')) cityTimer = setTimeout(function () {
      cityStatus = '';
      var hint = st.zone === Z.CITY && $('citypick').querySelector('.hint');
      if (hint) hint.textContent = tr('OK picks, Back cancels.');
    }, 4000);
    if (st.zone === Z.CITY) renderCities();
  }

  function searchCity() {
    var f = fieldOf('citypick'), name = f ? f.value : '';
    closeField('citypick');
    if (!name.trim()) { st.city = 0; openField('citypick'); updateFocus(); return; }
    if (cityStatus === tr('Searching…')) return;
    setCityStatus(tr('Searching…'));
    var mine = ++citySeq;   // an answer for a sheet already closed (and opened again) is dropped
    Data.findCity(name, function (err, found) {
      if (mine !== citySeq) return;
      if (st.zone !== Z.CITY) { cityStatus = ''; return; }
      cityFound = found || [];
      if (cityFound.length) st.city = 2;   // on the first place found
      setCityStatus(err ? trf("Couldn't search now: {error}", {error: err.message}) : cityFound.length ? '' : tr('No city with that name.'));
    });
  }

  /** OK on a place: the weather moves there. Back (pick false): nothing changes. Either way, back on the City row. */
  function closeCities(pick) {
    var place = pick && cityFound[st.city - 2];
    closeField('citypick');
    setClass($('citypick'), 'open', false);
    cityFound = [];
    citySeq++;
    clearTimeout(cityTimer);
    cityStatus = '';
    if (place) {
      Prefs.setCity(place.city, place.lat, place.lon);
      Data.cityChanged();
    }
    openSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].city) st.row = i;
    updateFocus();
  }

  function activateCity() {
    if (st.city === 0) openField('citypick');
    else if (st.city === 1) searchCity();
    else closeCities(true);
  }

  // MARK: - TMDB and Watchmode keys: typed on the TV, so builds without one (the releases) get them too; each service
  // checks its key first. One sheet for both: keyKind says which.

  var keyStatus = '', keyWarn = false, keyTimer = 0, keySeq = 0, keyAsking = false, keyKind = 'tmdb';

  /** What the sheet says and does for keyKind (each text a literal for tools/translate.py). */
  function keyText() {
    if (keyKind === 'jellyfin') {
      return {
        title: tr('Jellyfin server'), removeAsk: tr('Remove the Jellyfin server?'), checking: tr('Checking the server…'),
        bad: tr("That doesn't look like a server address."), refused: tr("That isn't a Jellyfin server."),
        unreachable: function (e) { return trf("Couldn't reach the server: {error}", {error: e}); }, saved: tr('Saved. Now sign in on the Jellyfin row.'),
        placeholder: 'http://192.168.1.20:8096', pref: 'jellyfinServer', onTV: Prefs.jellyfinServerOnTV(), remove: tr('Remove the address'),
        clean: Jellyfin.address, check: Jellyfin.checkServer, changed: Data.jellyfinChanged,
        steps: tr("Your Jellyfin server's address, as Litefin shows it. Signed in, the picks are only titles the server has.")
      };
    }
    if (keyKind === 'rpdb') {
      return {
        title: tr('RPDB key'), removeAsk: tr('Remove the RPDB key?'), checking: tr('Checking the key with RPDB…'),
        bad: tr("That doesn't look like an RPDB key."), refused: tr('RPDB refused this key.'),
        unreachable: function (e) { return trf("Couldn't reach RPDB: {error}", {error: e}); }, saved: tr('Saved. The posters change in a moment.'),
        placeholder: tr('RPDB key'), pref: 'rpdbKey', onTV: Prefs.rpdbKeyOnTV(),
        check: Data.checkRpdbKey, changed: Data.rpdbChanged,
        steps: tr("A key of your own RPDB plan, for the posters and ratings it adds. The free styles above need none.") + '\n'
          + I18N.digits(1) + '. ' + tr('Subscribe at ratingposterdb.com.') + '\n' + I18N.digits(2) + '. ' + tr('Copy the API key it gives you.')
      };
    }
    if (keyKind === 'watchmode') {
      return {
        title: tr('Watchmode key'), removeAsk: tr('Remove the Watchmode key?'), checking: tr('Checking the key with Watchmode…'),
        bad: tr("That doesn't look like a Watchmode key."), refused: tr('Watchmode refused this key.'),
        unreachable: function (e) { return trf("Couldn't reach Watchmode: {error}", {error: e}); }, saved: tr("Saved. The picks' pages arrive in a moment."),
        placeholder: tr('Watchmode key'), pref: 'watchmodeKey', onTV: Prefs.watchmodeKeyOnTV(),
        check: Data.checkWatchmodeKey, changed: Data.watchmodeKeyChanged,
        steps: tr("The key makes a pick open the title's page in its app, where the app allows it.") + '\n'
          + tr('Free, and it takes two minutes:') + '\n' + I18N.digits(1) + '. ' + tr('Create an account at api.watchmode.com.')
          + '\n' + I18N.digits(2) + '. ' + tr('Copy the API key it gives you.')
      };
    }
    return {
      title: tr('TMDB key'), removeAsk: tr('Remove the TMDB key?'), checking: tr('Checking the key with TMDB…'),
      bad: tr("That doesn't look like a TMDB key."), refused: tr('TMDB refused this key.'),
      unreachable: function (e) { return trf("Couldn't reach TMDB: {error}", {error: e}); }, saved: tr('Saved. The picks arrive in a moment.'),
      placeholder: tr('API Read Access Token or API Key'), pref: 'tmdbKey', onTV: Prefs.tmdbKeyOnTV(),
      check: Data.checkKey, changed: Data.keyChanged,
      steps: tr("The key brings the picks: what's trending on your streaming apps, with their photos on the screensaver.") + '\n'
        + tr('Free, and it takes two minutes:') + '\n' + I18N.digits(1) + '. ' + tr('Create an account at themoviedb.org.')
        + '\n' + I18N.digits(2) + '. ' + tr('Open Settings → API and request a developer key.')
    };
  }

  function keyRows() { return keyAsking ? 2 : keyText().onTV ? 3 : 2; }

  function renderKey() {
    var box = $('keypick').firstChild, old = fieldOf('keypick'), typed = old ? old.value : '', inField = typingIn('keypick');
    box.innerHTML = '';
    var kt = keyText();
    el('div', 'title', box, keyAsking ? kt.removeAsk : kt.title);
    var list = el('div', 'list', box), holder = el('div', 'rows', list);
    list.style.height = keyRows() * 78 + 'px';
    if (keyAsking) {
      hover(el('div', 'row', holder, tr('Cancel')), Z.KEY, 0);
      hover(el('div', 'row', holder, tr('Remove')), Z.KEY, 1);
      updateFocus();
      return;
    }
    var keyField = textField(holder, Z.KEY, typed, kt.placeholder, kt.title);
    // A v3 key is lowercase hex: the TV's keyboard mustn't capitalize it (the city's field wants capitals).
    keyField.setAttribute('autocapitalize', 'none');
    keyField.setAttribute('autocorrect', 'off');
    var save = el('div', 'row', holder, tr('Save'));
    forward(el('span', 'value', save));
    hover(save, Z.KEY, 1);
    if (kt.onTV) hover(el('div', 'row', holder, kt.remove || tr('Remove the key')), Z.KEY, 2);
    if (keyStatus) setClass(el('div', 'hint', box, keyStatus), 'warn', keyWarn);
    el('div', 'hint steps', box, kt.steps);
    if (inField) openField('keypick');
    updateFocus();
  }

  function openKey(kind) {
    keyKind = kind === 'watchmode' || kind === 'rpdb' || kind === 'jellyfin' ? kind : 'tmdb';
    setClass($('settings'), 'open', false);
    st.zone = Z.KEY;
    st.key = 0;
    keyStatus = '';
    keyAsking = false;
    $('keypick').firstChild.innerHTML = '';
    renderKey();
    setClass($('keypick'), 'open', true);
    openField('keypick');
  }

  function setKeyStatus(text, warn) {
    keyStatus = text;
    keyWarn = !!warn;
    clearTimeout(keyTimer);
    if (text && text !== keyText().checking) keyTimer = setTimeout(function () {
      keyStatus = '';
      var line = st.zone === Z.KEY && $('keypick').querySelector('.hint:not(.steps)');
      if (line) line.parentNode.removeChild(line);
    }, 6000);
    if (st.zone === Z.KEY) renderKey();
  }

  function cleanKey(typed) {
    var key = typed.replace(/\s+/g, '');
    return /^[A-Za-z0-9._-]{16,1024}$/.test(key) ? key : '';
  }

  function saveKey() {
    var f = fieldOf('keypick'), typed = f ? f.value : '', key = (keyText().clean || cleanKey)(typed);
    closeField('keypick');
    if (!typed.replace(/\s+/g, '')) { st.key = 0; openField('keypick'); updateFocus(); return; }
    var kt = keyText();
    if (keyStatus === kt.checking) return;
    if (!key) { setKeyStatus(kt.bad, true); return; }
    setKeyStatus(kt.checking);
    var mine = ++keySeq;   // an answer for a sheet already closed is dropped
    kt.check(key, function (err) {
      if (mine !== keySeq || st.zone !== Z.KEY) return;
      if (err) { setKeyStatus(err.rejected ? kt.refused : kt.unreachable(err.message), true); return; }
      Prefs.set(kt.pref, key);
      if (fieldOf('keypick')) fieldOf('keypick').value = '';
      kt.changed();
      setKeyStatus(kt.saved);
    });
  }

  /** Back to config.properties' key (none in the releases): the picks go. */
  function removeKey() {
    var kt = keyText();
    Prefs.set(kt.pref, undefined);   // left out of the saved settings
    closeKey();
    kt.changed();
  }

  /** Back on the key's row of Home Settings. */
  function closeKey() {
    closeField('keypick');
    setClass($('keypick'), 'open', false);
    keySeq++;
    clearTimeout(keyTimer);
    keyStatus = '';
    keyAsking = false;
    var f = fieldOf('keypick');
    if (f) f.value = '';
    openSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i][keyKind]) st.row = i;
    updateFocus();
  }

  function askRemoveKey(on) {
    keyAsking = on;
    keyStatus = '';
    clearTimeout(keyTimer);
    st.key = on ? 0 : 2;
    renderKey();
  }

  function activateKey() {
    if (keyAsking) { if (st.key === 1) removeKey(); else askRemoveKey(false); }
    else if (st.key === 0) openField('keypick');
    else if (st.key === 1) saveKey();
    else askRemoveKey(true);
  }

  // MARK: - About this TV: what to quote when reporting a problem, without LG's or Samsung's slow menus

  function renderAbout(info) {
    var box = $('about').firstChild;
    box.innerHTML = '';
    el('div', 'title', box, tr('About this TV'));
    var list = el('div', 'list', box), holder = el('div', 'rows', list);
    var rows = [
      [tr('Model'), info && info.model], [tr('Firmware'), info && info.firmware], [tr('System'), info && info.system],
      [tr('IP address'), info && info.ip], [tr('Time zone'), TV.zone()], ['Free My TV', info && info.version]
    ];
    for (var i = 0; i < rows.length; i++) {
      var row = el('div', 'row', holder), label = el('span', '', row, rows[i][0]);
      fitValue(row, label, el('span', 'value', row, info ? rows[i][1] || tr('Unavailable') : '…'));
    }
    el('div', 'hint', box, tr('Back closes.'));
  }

  /** A long value (Samsung's firmware) gets smaller instead of running over its label, and ends in "…" if even the smallest size is too wide. */
  function fitValue(row, label, value) {
    var room = row.clientWidth - label.offsetWidth - 2 * 24 - 24;   // the row's padding, and a gap after the label
    for (var size = 30; value.offsetWidth > room && size > 18; size -= 2) value.style.fontSize = size - 2 + 'px';
    if (value.offsetWidth > room) { value.style.maxWidth = room + 'px'; setClass(value, 'cut', true); }
  }

  function openAbout() {
    setClass($('settings'), 'open', false);
    st.zone = Z.ABOUT;
    renderAbout(null);
    setClass($('about'), 'open', true);
    updateFocus();
    TV.about(function (info) { if (st.zone === Z.ABOUT) renderAbout(info); });
  }

  function closeAbout() {
    setClass($('about'), 'open', false);
    openSettings();
    for (var i = 0; i < rowsNow.length; i++) if (rowsNow[i].about) st.row = i;
    updateFocus();
  }

  // MARK: - Shelf and inputs editors: which ones, in what order

  var editKind = 'shelf';   // which editor the sheet shows: 'shelf' (apps) or 'inputs'

  function editList() {
    var ids = shelf.map(function (a) { return a.id; });
    return {ids: ids, rows: apps.slice().sort(function (a, b) {
      var ia = ids.indexOf(a.id), ib = ids.indexOf(b.id);
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      return a.title.toLowerCase() < b.title.toLowerCase() ? -1 : 1;
    })};
  }

  /** The inputs editor's rows: the shown ones in their order, then the hidden ones as the TV lists them. */
  function inputsEditList() {
    var shown = orderedInputs(), hidden = Prefs.inputsHidden(), rows = shown.slice();
    for (var i = 0; i < inputs.length; i++) if (hidden.indexOf(inputs[i].key) >= 0) rows.push(inputs[i]);
    return {keys: shown.map(function (x) { return x.key; }), rows: rows};
  }

  function renderEdit() {
    var forInputs = editKind === 'inputs';
    var box = $('shelfedit').firstChild, e = forInputs ? inputsEditList() : editList();
    box.innerHTML = '';
    var title = el('div', 'title', box);
    sym(forInputs ? 'hdmi' : 'apps', title);
    title.appendChild(document.createTextNode(forInputs ? tr('Inputs') : 'Editar apps'));
    var list = el('div', 'list', box), holder = el('div', 'rows', list);
    list.style.height = Math.min(e.rows.length, 7) * 78 + 'px';
    for (var i = 0; i < e.rows.length; i++) {
      var item = e.rows[i], at = (forInputs ? e.keys : e.ids).indexOf(forInputs ? item.key : item.id);
      var row = el('div', 'row', holder, I18N.name(forInputs ? item.label || tr('Live TV') : item.title));
      var place = el('span', 'value', row, at >= 0 ? '#' + (at + 1) : (forInputs?tr('shelf|Off'):'＋ Adicionar'));
      if (at >= 0) sym('check', place).style[rtl ? 'marginRight' : 'marginLeft'] = '16px';   // shown: a check, as in the pickers
      hover(row, Z.EDIT, i);
    }
    if (forInputs) el('div', 'hint', box, tr('OK shows or hides an input. ← → change the order.'));
    else el('div', 'hint', box, 'OK adiciona ou remove   ·   ← → muda a ordem   ·   Voltar conclui');
    updateFocus();
  }

  function openEdit(kind) {
    setClass($('settings'), 'open', false);
    st.zone = Z.EDIT;
    st.edit = 0;
    editKind = kind;
    renderEdit();
    setClass($('shelfedit'), 'open', true);
    updateFocus();
  }

  function openShelfEdit() {
    openEdit('shelf');
  }

  function openInputsEdit() {
    openEdit('inputs');
  }

  function editShelf(dx) {
    var e = editList(), app = e.rows[st.edit];
    if (!app) return;
    var ids = e.ids.slice(), at = ids.indexOf(app.id);
    if (dx === 0) {
      if (at >= 0) ids.splice(at, 1);
      else ids.push(app.id);
    } else {
      if (at < 0) return;
      var to = Math.max(0, Math.min(ids.length - 1, at + dx));
      ids.splice(at, 1);
      ids.splice(to, 0, app.id);
    }
    Prefs.set('shelf', ids);
    pickShelf();
    renderShelf();
    var again = editList();
    for (var i = 0; i < again.rows.length; i++) if (again.rows[i].id === app.id) st.edit = i;
    renderEdit();
  }

  function editInputs(dx) {
    var e = inputsEditList(), x = e.rows[st.edit];
    if (!x) return;
    // The first change writes today's setup down, the Live TV switch's choice with it. So does every later one, for
    // an input the TV has started listing since: it's at the end, as the drawer shows it, and can then move or go.
    var order = (Prefs.inputsOrder() || []).slice(), hidden = Prefs.inputsHidden().slice();
    for (var k = 0; k < e.keys.length; k++) if (order.indexOf(e.keys[k]) < 0) order.push(e.keys[k]);
    if (dx === 0) {
      var at = order.indexOf(x.key);
      if (at >= 0) { order.splice(at, 1); hidden.push(x.key); }
      else {
        order.push(x.key);
        var h = hidden.indexOf(x.key);
        if (h >= 0) hidden.splice(h, 1);
      }
    } else {
      var at2 = e.keys.indexOf(x.key);
      if (at2 < 0) return;   // hidden inputs don't move
      var to = Math.max(0, Math.min(e.keys.length - 1, at2 + dx));
      if (to === at2) return;
      var at3 = order.indexOf(x.key);
      if (at3 >= 0) order.splice(at3, 1);
      var ni = order.indexOf(e.keys[to]);
      // An input the order doesn't know yet joins at the end, as the drawer shows it.
      if (ni < 0) order.push(x.key);
      else order.splice(dx > 0 ? ni + 1 : ni, 0, x.key);
    }
    Prefs.set('inputsOrder', order);
    Prefs.set('inputsHidden', hidden);
    renderDrawer();
    var again = inputsEditList();
    for (var i = 0; i < again.rows.length; i++) if (again.rows[i].key === x.key) st.edit = i;
    renderEdit();
  }

  // MARK: - Opening things

  /** Nuvio, when the TV has it: picks can open on its page there (Home Settings, Open picks in). LG only for now:
   *  Samsung's launch passes no data, so Nuvio would open on its Home. */
  function nuvio() {
    if (TV.name !== 'webos') return null;
    for (var i = 0; i < apps.length; i++) if (/nuvio/i.test(apps[i].id) || /^nuvio\b/i.test(apps[i].title)) return apps[i];
    return null;
  }

  function pickTarget(p) {
    if (!p) return null;
    // Nuvio's and Litefin's links take a TMDB id: TVmaze's picks (no TMDB key) open their streaming app.
    var choice = p.source === 'tvmaze' ? 'apps' : Prefs.openPicks();
    var via = choice === 'nuvio' ? nuvio() : choice === 'litefin' ? Data.litefin() : null;
    var app = via || Data.appFor(p.app);
    if (!app) return null;
    return {app: app, params: via ? openerParams(choice, p) : null};
  }

  function openerParams(choice, p) {
    if (choice === 'litefin') {
      var params = {tmdbId: p.id, mediaType: p.kind === 'tv' ? 'tv' : 'movie', title: p.title};
      if (p.jellyfinId) params.itemId = p.jellyfinId;
      if (p.play) params.play = true;
      return params;
    }
    // Nuvio's own link for the title, as on Android (nuvio://tmdb/movie/603); webOS apps get links as contentTarget.
    return {contentTarget: 'nuvio://tmdb/' + (p.kind === 'tv' ? 'series' : 'movie') + '/' + p.id};
  }

  /**
   * Opens a pick's target: in Nuvio as picked, else its app, on its title where this TV's app takes one and Watchmode
   * knows it (watchmode_key; TV.takesTitle: Prime Video on Samsung, Prime Video and Apple TV on LG).
   */
  function openTarget(p, target) {
    if (!target) return;
    if (target.params || !p || !TV.takesTitle(p.app)) { launcher(target.app.id, target.app.title, target.params)(); return; }
    var mine = p.kind + ':' + p.id;
    if (lookingUp === mine) return;   // OK again while Watchmode answers (up to 4 s): one lookup, one launch
    lookingUp = mine;
    Data.titleLink(p, function (link) {
      if (lookingUp !== mine) return;   // something else was opened meanwhile: that one stays in front
      launcher(target.app.id, target.app.title, link ? {link: link, service: p.app} : null)();
    });
  }

  var lookingUp = '';   // the pick whose title Watchmode is being asked for, until something is opened

  function launcher(id, name, params) {
    return function () {
      lookingUp = '';
      markExternalLaunch();
      TV.launch(id, params || null, function (ok) {
        if (!ok) toast(trf("Couldn't open {app}.", {app: I18N.name(name || id)}));
      });
    };
  }

  function tvSettings() {
    markExternalLaunch();
    TV.settings(function (ok) {
      if (!ok) toast(tr("Couldn't open TV Settings"));
    });
  }

  function smartHub() {
    lookingUp = '';
    allowOldHub = true;
    clearSelfHomeGuards();
    TV.smartHub(function (ok) {
      if (!ok) { allowOldHub = false; toast(trf("Couldn't open {app}.", {app: I18N.name('Smart Hub')})); }
    });
  }

  function inputByKey(key) {
    for (var i = 0; i < inputs.length; i++) if (inputs[i].key === key) return inputs[i];
    return null;
  }

  function liveTV() {
    return inputByKey('live');
  }

  /** The drawer's inputs: the person's order (Home Settings > Inputs), one the order doesn't know yet at the end,
   *  the hidden ones out. An input the TV no longer lists keeps its place in the saved order and is skipped here. */
  function orderedInputs() {
    var order = Prefs.inputsOrder(), hidden = Prefs.inputsHidden(), out = [], placed = {}, i, x;
    if (order) {
      for (i = 0; i < order.length; i++) {
        x = inputByKey(order[i]);
        if (x && !placed[x.key] && hidden.indexOf(x.key) < 0) { out.push(x); placed[x.key] = true; }
      }
    }
    for (i = 0; i < inputs.length; i++) {
      x = inputs[i];
      if (!placed[x.key] && hidden.indexOf(x.key) < 0) { out.push(x); placed[x.key] = true; }
    }
    return out;
  }

  /** Where the HDMI Inputs button lands in the drawer: the first HDMI port shown, wherever Home Settings > Inputs put
   *  it; with none shown, the drawer's first tile. */
  function firstPort() {
    var shown = orderedInputs();
    for (var i = 0; i < shown.length; i++) if (shown[i].key !== 'live') return i;
    return 0;
  }

  /** The Live TV button's choice as this TV can open it: Samsung TV Plus kept from a TV that had it counts as Live TV
   *  here (the tip, the icon and the row's next step agree), and comes back with the app. */
  function boxKey() {
    var k = Prefs.boxInput();
    return k === 'tvplus' && !TV.tvPlus() ? 'live' : k;
  }

  /** The input the first top button opens, picked in Home Settings > Live TV button: Live TV, an HDMI port or, on
   *  Samsung, Samsung TV Plus (an app, not a source: nothing is tuned for it). */
  function boxTV() {
    var want = boxKey();
    if (want === 'tvplus') return {id: TV.tvPlus(), key: 'tvplus', label: 'Samsung TV Plus'};
    for (var i = 0; i < inputs.length; i++) if (inputs[i].key === want) return inputs[i];
    return liveTV();
  }

  /** Its name, for the button's tip and the settings row: the TV's own ("HDMI 2", or a name the person gave the input). */
  function boxLabel() {
    var box = boxTV();
    return box && box !== liveTV() && box.label ? box.label : tr('Live TV');
  }

  function activate() {
    if(standbyOpen){actStandbyQR();return;}
    if(actionCard){actChoice();return;}
    if(perfFull){perfFull=false;closeDrawer();startMeasure();return;}
    switch (st.zone) {
      case Z.TOP:
        if (st.top === 0) { wholeCatalogue(); return; } if (st.top < 3) return;
        if (st.top === 3) { var box2 = boxTV(); if (box2) launcher(box2.id, boxLabel())(); }
        else if (st.top === 4) { st.zone = Z.SHELF; openDrawer(); st.drawer = firstPort(); updateFocus(); }
        else openSettings();
        return;
      case Z.CARDS:
        if(cards[st.card] && cards[st.card].source==='local'){optionsFor(cards[st.card]);return;}
        openTarget(cards[st.card], pickTarget(cards[st.card]));
        return;
      case Z.SHELF:
        if(st.shelf===shelf.length){editFromBar=true;openShelfEdit();return;}
        if (shelf[st.shelf]) launcher(shelf[st.shelf].id, shelf[st.shelf].title)();
        return;
      case Z.DRAWER:
        if (drawerItems[st.drawer]) drawerItems[st.drawer].run();
        return;
      case Z.APPS:
        if (others[st.grid]) launcher(others[st.grid].id, others[st.grid].title)();
        return;
      case Z.SETTINGS:
        if (rowsNow[st.row]) { rowsNow[st.row].step(1); if (st.zone === Z.SETTINGS) renderSettings(); }
        return;
      case Z.EDIT:
        if (editKind === 'inputs') editInputs(0);
        else editShelf(0);
        return;
      case Z.LANG:
        closeLanguages(true);
        return;
      case Z.CITY:
        activateCity();
        return;
      case Z.KEY:
        activateKey();
        return;
      case Z.ABOUT:
        closeAbout();
        return;
    }
  }

  function selectTab(i) {
    if (i === st.tab) return;
    st.tab = i;
    // A tab opens at its first pick, its row at the start: at once, as on Android, not sliding from the last tab's place.
    st.card = 0;
    var holder = $('cards');
    holder.style.webkitTransition = holder.style.transition = 'none';
    renderCards();
    layoutCards();   // renderCards returns early when this tab's picks are the same
    void holder.offsetWidth;   // the row is laid out where it lands before the slide comes back
    holder.style.webkitTransition = holder.style.transition = '';
  }

  function move(dx, dy) {
    if(standbyOpen){if(!standbyEditing && dx){standbyBtn=Math.max(0,Math.min(2,standbyBtn+dx));drawStandbyButtons();}return;}
    if(actionCard){if(dx){actionIndex=dx<0?0:1;drawChoice();}return;}
    if(perfFull){if(dy<0){perfFull=false;updateFPS();}return;}
    var tiles = $('tiles').children, cardNodes = $('cards').children;
    // Mirrored, the screen's left is the way forward: ← goes to the next one, and in the shelf's and the inputs' editors
    // to a later place (the rows they order run from the right). Settings' values keep their arrows.
    if (rtl && (st.zone === Z.SHELF || st.zone === Z.CARDS || st.zone === Z.TOP || st.zone === Z.DRAWER || st.zone === Z.APPS || st.zone === Z.EDIT)) dx = -dx;
    switch (st.zone) {
      case Z.SHELF:
        if (dx) st.shelf = Math.max(0, Math.min(shelf.length, st.shelf + dx));
        else if (dy > 0) { openDrawer(); return; }
        else if (dy < 0) {
          syncShelf(true);
          if (cards.length) {st.zone=Z.CARDS;st.card=serviceFocus?0:nearest(cardNodes, centerX(tiles[st.shelf]));}
          else { st.zone = Z.TOP; st.top = tabsOn() ? st.tab : 3; }
        }
        break;
      case Z.CARDS:
        if (dx) st.card = Math.max(0, Math.min(cards.length - 1, st.card + dx));
        else if (dy < 0) { st.zone = Z.TOP; st.top = tabsOn() ? st.tab : 3; }   // TVmaze's picks have no tabs
        else {st.zone=Z.SHELF; if(!serviceFocus && !combined)st.shelf=nearest(tiles,centerX(cardNodes[st.card]));}
        break;
      case Z.TOP:
        if (dx) {
          st.top = Math.max(tabsOn() ? 0 : 3, Math.min(5, st.top + dx));   // without the picks the tabs can't hold focus
          if (st.top < 3) selectTab(st.top);   // as on Apple TV: focusing a tab selects it
        } else if (dy > 0) {
          if (cards.length) { st.zone = Z.CARDS; st.card = Math.min(cards.length - 1, st.top < 3 ? 0 : cards.length - 1); }
          else st.zone = Z.SHELF;
        }
        break;
      case Z.DRAWER:
        if (dx) st.drawer = Math.max(0, Math.min(drawerItems.length - 1, st.drawer + dx));
        else if (dy < 0) { closeDrawer(); return; }
        else if(dy>0){perfFull=true;updateFPS();return;}
        break;
      case Z.APPS:
        var g = st.grid + dx + dy * 5;
        if (g >= 0 && g < others.length && (dx === 0 || Math.floor(g / 5) === Math.floor(st.grid / 5))) st.grid = g;
        break;
      case Z.SETTINGS:
        if (dy) { st.row = Math.max(0, Math.min(rowsNow.length - 1, st.row + dy)); accountStays(); }   // off the row: no sign-out pending
        else if (dx && rowsNow[st.row]) {
          var r = rowsNow[st.row];
          // A row that opens a list opens toward its chevron, which points left when mirrored.
          if (r.value !== '›' && !r.okOnly) { r.step(rtl && r.opens ? -dx : dx); if (st.zone === Z.SETTINGS) renderSettings(); }
        }
        break;
      case Z.EDIT:
        var editRows = editKind === 'inputs' ? inputsEditList().rows : editList().rows;
        if (dy) st.edit = Math.max(0, Math.min(editRows.length - 1, st.edit + dy));
        else if (dx) { if (editKind === 'inputs') editInputs(dx); else editShelf(dx); }
        break;
      case Z.LANG:
        if (dy) st.lang = Math.max(0, Math.min(languageChoices().length - 1, st.lang + dy));
        break;
      case Z.CITY:
        if (dy) st.city = Math.max(0, Math.min(cityRows() - 1, st.city + dy));
        break;
      case Z.KEY:
        if (dy) st.key = Math.max(0, Math.min(keyRows() - 1, st.key + dy));
        break;
    }
    updateFocus();
  }

  function back() {
    if(standbyOpen){if(standbyEditing){cancelStandbyServerEdit();}else{closeStandbyQR(true);}return;}
    if(actionCard){dismissChoice();return;}
    if(perfFull){perfFull=false;updateFPS();return;}
    if (st.zone === Z.EDIT) {
      setClass($('shelfedit'), 'open', false);
      if(editFromBar){ editFromBar=false;st.zone=Z.SHELF;st.shelf=shelf.length;updateFocus();return; }
      openSettings();
      // Back lands on the row that opened the editor, whatever follows it.
      for (var i = 0; i < rowsNow.length; i++) if (editKind === 'inputs' ? rowsNow[i].inputs : rowsNow[i].shelf) st.row = i;
      updateFocus();
      return;
    }
    if (st.zone === Z.LANG) { closeLanguages(false); return; }
    if (st.zone === Z.CITY) { closeCities(false); return; }
    if (st.zone === Z.KEY) { if (keyAsking) askRemoveKey(false); else closeKey(); return; }
    if (st.zone === Z.ABOUT) { closeAbout(); return; }
    if(st.zone===Z.SETTINGS && settingsPage==='assign'){openNumbers(editingNumber); return;}
    if(st.zone===Z.SETTINGS && settingsPage==='numbers'){
      if(returnFromNumbers){closeSheets();return;}
      settingsPage=''; renderSettings();
      for(var j=0;j<rowsNow.length;j++)if(rowsNow[j].numbers)st.row=j;
      updateFocus();return;
    }
    if (st.zone === Z.SETTINGS && settingsPage === 'quotes') { closeQuotes(); return; }
    if (st.zone === Z.SETTINGS && settingsPage === 'clock') { closeClockSettings(); return; }
    if (st.zone === Z.SETTINGS && settingsPage === 'homeclock') { closeHomeClockSettings(); return; }
    if (st.zone === Z.SETTINGS && settingsPage === 'wallpaper') { closeWallpaperSettings(); return; }
    if (sheetOpen()) { closeSheets(); return; }
    if (st.zone === Z.DRAWER) { closeDrawer(); return; }
    if (st.zone !== Z.SHELF) { st.zone = Z.SHELF; updateFocus(); return; }
    TV.back();
  }

  /** The pointer focuses what it's over (the Magic Remote, or a mouse when previewing). */
  function hover(node, zone, index) {
    node.onmouseover = function () {
      if(actionCard||perfFull||standbyOpen||ecoOn)return;
      if (saverOn || (sheetOpen() !== (zone === Z.APPS || zone === Z.SETTINGS || zone === Z.EDIT || zone === Z.LANG || zone === Z.CITY || zone === Z.KEY || zone === Z.ABOUT))) return;
      if (zone === Z.DRAWER && st.zone !== Z.DRAWER) return;
      if (zone !== Z.DRAWER && st.zone === Z.DRAWER && zone !== Z.SHELF) return;
      if (zone === Z.TOP && index < 3 && !tabsOn()) return;   // the tabs are hidden without the picks
      if (zone === Z.SHELF && st.zone === Z.DRAWER) closeDrawer();
      st.zone = zone;
      if (zone === Z.TOP) { st.top = index; if (index < 3) selectTab(index); }
      else if (zone === Z.CARDS) st.card = index;
      else if (zone === Z.SHELF) st.shelf = index;
      else if (zone === Z.DRAWER) st.drawer = index;
      else if (zone === Z.APPS) st.grid = index;
      else if (zone === Z.SETTINGS) { if (st.row !== index) { st.row = index; accountStays(); } }
      else if (zone === Z.EDIT) st.edit = index;
      else if (zone === Z.LANG) st.lang = index;
      else if (zone === Z.CITY) st.city = index;
      else if (zone === Z.KEY) st.key = index;
      updateFocus();
    };
    node.onclick = function () { if(!actionCard&&!perfFull&&!standbyOpen&&!ecoOn){node.onmouseover(); activate();} };
  }

  // MARK: - Toast

  var toastTimer = 0;
  function toast(text) {
    var t = $('toast');
    t.textContent = text;
    setClass(t, 'on', true);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { setClass(t, 'on', false); }, 6000);
  }

  // MARK: - Night, clock, screensaver

  var lastNight = null;

  function checkNight() {
    var night = Data.isNight(Date.now());
    setClass(body, 'night', night);
    if (night === lastNight) return;
    lastNight = night;
    applyHomeBgTheme();
    applyHomeClockVisuals();
    document.documentElement.style.background = night ? '#0B0B0D' : '';
    try { localStorage.setItem('fmtv.night', night ? 'true' : 'false'); } catch (e) {}   // for index.html, next start
  }

  var saverOn = false, idleAt = Date.now(), saverIndex = 0, saverTimer = 0, saverPick = null, SAVER_AFTER = 5 * 60000;

  /** "photos" (the picks' photos, as it always was) or "clock": what the screen shows when nobody touches it. */
  function saverMode() { return Prefs.saver(); }

  /** Dim, as the person picked it: off, low, medium, high, or automatic (medium from 22:00 to 07:00). */
  function dimName() {
    var v = Prefs.dim();
    return v === 'low' ? tr('dim|Low') : v === 'medium' ? tr('dim|Medium') : v === 'high' ? tr('dim|High')
      : v === 'auto' ? tr('Automatic') : tr('Off');
  }

  function dimLevel() {
    var v = Prefs.dim();
    if (v === 'auto') { var h = new Date().getHours(); return h >= 22 || h < 7 ? 2 : 0; }
    return v === 'low' ? 1 : v === 'medium' ? 2 : v === 'high' ? 3 : 0;
  }

  /** Home Settings > Thick focus frame, as a class on the body (home.css). */
  function applyFrame() { setClass(body, 'thick', Prefs.thickFocus()); }

  /** The panel's brightness is a private API: this is a black layer over the picture instead. */
  function applyDim() {
    var level = dimLevel();
    $('dim').className = 'layer' + (level ? ' d' + level : '');
  }

  /** The screensaver's photos: picks with an app on the TV, or from the Jellyfin server (those name no app). */
  function saverPhotos() {
    return Data.showcase().filter(function (p) { return p.backdrop && (p.source === 'jellyfin' || Data.usable(p.app)); });
  }

  function showSaver() { showCustomSaver(); }
  function _origShowSaver() {
    var photos = saverPhotos();
    saverOn = true;
    saverPick = null;
    var s = $('saver');
    s.innerHTML = '';
    var a = el('div', 'photo', s), b = el('div', 'photo', s);
    el('div', 'shade', s);
    var clock = el('div', 'clock', s);
    el('div', 'time', clock);
    el('div', 'date', clock);
    el('div', 'title', clock);
    var hint = el('div', 'hint', clock);
    var front = a;
    function next() {
      if (!saverOn) return;
      var p = photos.length ? photos[saverIndex++ % photos.length] : null;
      var back = front === a ? b : a;
      if (p) {
        back.style.backgroundImage = 'url(' + Data.image(p.backdrop, 'original') + ')';
        back.style.webkitTransform = back.style.transform = 'scale(1.0)';
        clock.children[2].textContent = I18N.name(p.title);
        saverPick = p;
        // With Watch from the screensaver on, OK opens this title's app (any other key only closes).
        var target = Prefs.saverWatch() ? pickTarget(p) : null;
        hint.textContent = target ? trf('Press OK to watch on {app} · any other button to close', {app: I18N.name(target.app.title)}) : '';
        setTimeout(function () {
          setClass(back, 'on', true);
          setClass(front, 'on', false);
          back.style.webkitTransform = back.style.transform = 'scale(1.08) translateX(-1.5%)';
          front = back;
        }, 60);
      }
      tickSaverClock(clock);
      saverTimer = setTimeout(next, 12000);
    }
    setClass(s, 'on', true);
    next();
  }

  function tickSaverClock(clock) {
    var d = new Date();
    clock.firstChild.textContent = formatStandbyTime(d);
    clock.children[1].textContent = formatDate('format|EEEE, MMMM d', d.getTime());
  }

  function hideSaver() {
    saverOn = false;updateFPS();
    clearTimeout(saverTimer);
    stopSaverVideos();
    setClass($('saver'), 'on', false);
    updateHomeBg(false);
    startHomeSecTicker();
  }

  // MARK: - The clock screensaver: a clock, the date and the weather, drifting slowly for OLED panels

  var ambientOn = false, ambientTimer = 0;

  function showAmbient() {
    if (ambientOn) return;
    var a = $('ambient');
    a.innerHTML = '';
    var shift = el('div', 'shift', a);
    el('div', 'clock', shift);
    el('div', 'date', shift);
    var side = el('div', 'side', shift);
    el('div', 'temp', side);
    el('div', 'cond', side);
    el('div', 'saver-dim', a); el('div', 'saver-hud', a);
    ambientOn = true;updateFPS();
    stopHomeBg();
    stopHomeSecTicker();
    setTVScreenSaver(false);
    applyClockVisuals(a);
    applySaverBrightness();
    startClockSecTicker();
    ambientTimer = setInterval(tickAmbient, 30000);
    tickAmbient();
  }

  function tickAmbient() {
    if (!ambientOn) return;
    var a = $('ambient'), d = new Date(), w = Prefs.weather() ? Data.weather : null;
    a.querySelector('.clock').textContent = formatStandbyTime(d);
    a.querySelector('.date').textContent = formatDate('format|EEEE, MMMM d', d.getTime());
    // The forecast as it is now (a new one comes every 30 minutes), and only with the weather card on, as on Android.
    a.querySelector('.temp').textContent = w ? Data.degrees(w.temp) : '';
    a.querySelector('.cond').textContent = w ? Data.condition(w.code, w.isDay) : '';
    // A clock that never moves burns into an OLED: the drift of Android's clock without photos (40 × 26 px, 10 minutes).
    var phase = 2 * Math.PI * (d.getTime() / 1000 % 600) / 600, shift = a.querySelector('.shift');
    shift.style.webkitTransform = shift.style.transform =
      'translate(' + Math.round(40 * Math.sin(phase)) + 'px,' + Math.round(26 * Math.sin(2 * phase + 0.7)) + 'px)';
  }

  function hideAmbient() {
    ambientOn = false;
    clearInterval(ambientTimer);
    clearInterval(clockSecTimer); clockSecTimer = 0;
    updateHomeBg(false);
    startHomeSecTicker();
    setClass($('ambient'), 'on', false);
  }

  function poke(ok) {
    cancelPowerAlert();
    idleAt = Date.now(); powerOffSent = false;
    if (ecoOn) { exitEcoMode(); return true; }
    if (ambientOn) { hideAmbient();updateFPS(); return true; }
    if (!saverOn) return false;
    var target = ok && Prefs.saverWatch() ? pickTarget(saverPick) : null, watched = saverPick;
    hideSaver();
    openTarget(watched, target);
    return true;
  }

  // MARK: - Keys
  var editingNumber=1,returnFromNumbers=false;
  function shortcutTargets(){
    var out=[{id:'__auto__',title:'Automático (barra de favoritos)'},{id:'',title:'Sem atalho'}];
    orderedInputs().forEach(function(x){out.push({id:'input:'+x.key,title:x.label||'TV ao vivo',target:x.id});});
    apps.forEach(function(x){out.push({id:'app:'+x.id,title:x.title,target:x.id});});
    return out;
  }
  function numberTarget(n,options){
    var map=Prefs.numberKeys(),id=map[n];
    if(id===undefined || id==='__auto__'){
      var fav=shelf[n-1];
      if(fav) return {id:'__auto__',title:fav.title+' (Favorito #'+n+')',appTitle:fav.title,target:fav.id,auto:true};
      return {id:'__auto__',title:'Sem favorito na posição '+n,auto:true};
    }
    if(!id)return options[1];
    for(var i=0;i<options.length;i++)if(options[i].id===id)return options[i];
    return {id:id,title:'Indisponível · editar'};
  }
  function openNumbers(n){
    if(st.zone!==Z.SETTINGS){returnFromNumbers=true;st.zone=Z.SETTINGS;setClass($('settings'),'open',true);}
    settingsPage='numbers';st.row=n;renderSettings();
  }
  function numberRows(){
    var opts=shortcutTargets(),rows=[{label:'0  ·  Spotify',value:speakerOn?'Caixinha ligada':'Caixinha desligada',okOnly:true,step:toggleSpeaker}];
    for(var n=1;n<=9;n++)(function(k){
      var current=numberTarget(k,opts);
      var focusIdx=current.auto?0:Math.max(0,opts.indexOf(current));
      rows.push({label:'Tecla '+k,value:current.title,opens:true,step:function(d){
        if(d<0)return; editingNumber=k;settingsPage='assign';st.row=focusIdx;renderSettings();
      }});
    })(n);
    return rows;
  }
  function assignRows(){
    var opts=shortcutTargets(),current=numberTarget(editingNumber,opts);
    return opts.map(function(item){return {label:item.title,okOnly:true,value:current.id===item.id?'✓ Atual':'',step:function(){
      var map=Object.assign({},Prefs.numberKeys());
      if(item.id==='__auto__') delete map[editingNumber];
      else map[editingNumber]=item.id;
      if(!Prefs.putShortcuts(map)){toast('Não foi possível gravar o atalho.');return;}
      openNumbers(editingNumber);toast('Tecla '+editingNumber+' · '+item.title);
    }};});
  }
  function numberPress(n){
    if(!n){handleMiniSpotKey(48);return;}
    var target=numberTarget(n,shortcutTargets());
    if(!target.target){openNumbers(n);return;}
    launcher(target.target,target.appTitle||target.title)();
  }
  document.addEventListener('keydown', function (e) {
    if(powerCountdown){cancelPowerAlert();poke(false);e.preventDefault();return;}
    lastInteraction=Date.now();
    var k=e.keyCode,field=e.target||document.activeElement;
    if(k>=96 && k<=105) k-=48;
    if(k>=48 && k<=57){
      if(standbyEditing || typing(k) || e.isComposing || (field && (/^(INPUT|TEXTAREA|SELECT)$/.test(field.tagName)||field.isContentEditable)))return;
      if(standbyOpen || actionCard || sheetOpen() || perfFull)return;
      e.preventDefault(); if(e.repeat)return;
      if(k===48){handleMiniSpotKey(48);return;}
      poke(false);numberPress(k-48);return;
    }
    if(handleMiniSpotKey(k)){e.preventDefault();return;}
    if (handleStandbyKey(k)) { e.preventDefault(); return; }
    if (poke(k === TV.keys.ok)) { e.preventDefault(); return; }   // the first press only wakes the screen (or OK watches)
    if (typing(k)) return;
    if (k === TV.keys.left) move(-1, 0);
    else if (k === TV.keys.right) move(1, 0);
    else if (k === TV.keys.up) move(0, -1);
    else if (k === TV.keys.down) move(0, 1);
    else if (k === TV.keys.ok) activate();
    else if (k === TV.keys.back || k === 27 || k === 8) back();
    else return;
    e.preventDefault();
  });
  document.addEventListener('mousemove', function () { poke(); });

  /**
   * In a text field, the keys type (← → move in the text, Delete erases). OK or the keyboard's Done searches (or saves); Back,
   * its Cancel or ↑ ↓ leave the field. Samsung's keyboard sends Done as 65376 and Cancel as 65385. True: handled here.
   */
  function typing(k) {
    if (standbyOpen && standbyEditing) {
      if (k === TV.keys.ok || k === 65376) saveStandbyServerEdit();
      else if (k === TV.keys.back || k === 27 || k === 65385) cancelStandbyServerEdit();
      return true;
    }
    var sheet = st.zone === Z.CITY ? 'citypick' : st.zone === Z.KEY ? 'keypick' : '';
    if (!sheet || !typingIn(sheet)) return false;
    if (k === TV.keys.ok || k === 65376) { if (st.zone === Z.CITY) searchCity(); else saveKey(); }
    else if (k === TV.keys.back || k === 27 || k === 65385) { closeField(sheet); updateFocus(); }
    else if (k === TV.keys.up || k === TV.keys.down) { closeField(sheet); move(0, k === TV.keys.up ? -1 : 1); }
    return true;   // anything else types into the field
  }

  // MARK: - Start

  function renderAll() {
    renderTop();
    renderQuotes();
    cards = [];
    if(st.zone===Z.SHELF) {serviceFocus=selectedService();shelfContext=shelf[st.shelf]?shelf[st.shelf].id:'+';refreshShelf=false;combined=false;}
    renderCards();
    renderShelf();
    renderDrawer();
    renderClock();
    checkNight();
    if (st.zone === Z.SETTINGS) renderSettings();
    updateFocus();
  }

  /** hide_apps in config.properties: left out of the shelf, All Apps and the picks, by id or name (part of it). */
  var HIDE = (CONFIG.hideApps || []).map(function (s) { return s.toLowerCase(); });
  function hidden(app) {
    var id = (app.id || '').toLowerCase(), title = (app.title || '').toLowerCase();
    for (var i = 0; i < HIDE.length; i++) if (id.indexOf(HIDE[i]) >= 0 || title.indexOf(HIDE[i]) >= 0) return true;
    return false;
  }

  function loadApps(done) {
    TV.returnHome(Prefs.homeReturns());
    TV.apps(function (list) {
      apps = list.filter(function (a) { return !hidden(a); });
      Data.setApps(apps);
      collectPicks();
      pickShelf();
      refreshShelf=true;
      st.shelf=Math.min(st.shelf,shelf.length);
      TV.inputs(function (list2) {
        inputs = list2;
        if (TV.snapshotRunning) TV.snapshotRunning(true);
        if (done) done();
      });
    });
  }

  /** Back to the home screen (the app was opened again): the shelf, everything closed, the first tab at its first pick. */
  function reset() {
    hideSaver();
    hideAmbient();
    closeSheets();
    st.zone = Z.SHELF;
    st.shelf = 0;
    st.card = 0;
    selectTab(0);
    updateFocus();
    restInDrawer();   // drawer_first: out again at once, not only after the TV lists its apps
  }

  Data.onChange(function () {
    renderQuotes();
    renderCards();
    renderPanels();
    if (st.zone === Z.SETTINGS) syncSettingsRows();
    checkNight();
  });

  /** drawer_first: the home screen rests with the drawer open (shelf in the middle, inputs and weather below). */
  function restInDrawer() {
    if (!CONFIG.drawerFirst || !drawerItems.length || st.zone !== Z.SHELF) return;
    st.zone = Z.DRAWER;
    st.drawer = 0;
    updateFocus();
  }

  /**
   * Samsung, behind another app: a build with samsung_home_button keeps the page running there (the others are paused
   * by the TV), and nothing is fetched or drawn for a screen nobody sees; coming back catches up (visibilitychange).
   */
  function resting() { return TV.name === 'tizen' && document.hidden; }

  function reopened() {
    // LG: with handlesRelaunch the app has to come to the front itself, or opening it again while it runs shows nothing.
    if (window.PalmSystem && window.PalmSystem.activate) window.PalmSystem.activate();
    TV.stopReturn();   // back in front: the service has nothing left to watch
    reset();
    loadApps(function () { renderShelf(); renderDrawer(); restInDrawer(); Data.refresh(); });
  }

  // Trakt: each step of a sign-in shows in its row, and how it ended in a toast; signing in or out brings the picks again.
  watchAccount(Trakt, Data.traktChanged);
  watchAccount(Jellyfin, Data.jellyfinChanged);

  window.addEventListener('resize', fit);
  document.addEventListener('webOSRelaunch', reopened);   // LG: opened again while running
  window.addEventListener('appcontrol', reopened);        // Samsung: the same
  document.addEventListener('visibilitychange', function () {
    // Going behind another app or coming back, the screensaver goes: coming back (Back from Netflix, say, which is no
    // relaunch) shows the home screen, never a screensaver that started while the app was out of sight.
    if(document.hidden){
      cancelPowerAlert();musicEpoch++;musicProbe=false;
      clearTimeout(shelfPending);shelfPending=0;clearTimeout(bgTimer);stopMeasure();
      disconnectTvEvents();
      stopSpotAudio();bgImg=null;bgUrl=null;
    }
    hideSaver();
    hideAmbient();
    exitEcoMode(); updateFPS(); if(document.hidden){layoutCards();dismissChoice();stopHomeBg();stopHomeSecTicker();if(spotAudioOn)stopSpotAudio();checkSelfHomeReturn();return;}
    clearSelfHomeGuards(); allowOldHub = false; if(TV.returnHome)TV.returnHome(Prefs.homeReturns()); if(TV.snapshotRunning)TV.snapshotRunning(true);
    shelfContext=null; idleAt = Date.now(); powerOffSent = false; setTVScreenSaver(false); updateHomeBg(false); startHomeSecTicker();
    if (window.StandbyMgr && window.StandbyMgr.isOnTvService()) {
      window.StandbyMgr.ensureTvService();
      connectTvEvents();
    }
    if(speakerOn && !spotAudioOn)startSpotAudio(); if(window.StandbyMgr)window.StandbyMgr.sync(false);
    TV.noteChannel();   // back from the viewer: the antenna channel it played, for Live TV
    if (TV.name === 'tizen') { renderClock(); checkNight(); applyDim(); }   // what resting() left as it was
    if (!apps.length || Date.now() - lastAppsLoadAt > 300000) { lastAppsLoadAt = Date.now(); loadApps(function () { renderShelf(); renderDrawer(); updateFocus(); if (homeShowsPicks()) Data.refresh(); }); } else { updateFocus(); if (homeShowsPicks()) Data.refresh(); }
  });

  $('goService').onclick=function(){actionIndex=0;actChoice();};
  $('saveLocal').onclick=function(){actionIndex=1;actChoice();};
  $('qrTestBtn').onclick=function(){standbyBtn=0;actStandbyQR();};
  $('qrSyncBtn').onclick=function(){standbyBtn=1;actStandbyQR();};
  $('qrEditBtn').onclick=function(){standbyBtn=2;actStandbyQR();};
  registerExtraTvKeys();
  setTVScreenSaver(false);
  var lastHomePicks = homeShowsPicks();
  if (window.StandbyMgr) {
    window.StandbyMgr.onChange(function () {
      if (standbyOpen) renderStandbyQR();
      if (st.zone === Z.SETTINGS) renderSettings();
      var nowPicks = homeShowsPicks();
      if (nowPicks !== lastHomePicks) { lastHomePicks = nowPicks; cards = []; shelfContext=null; renderCards(); updateHomeBg(true); }
      updateHomeBg(false);
      applyHomeClockVisuals();
      if (saverOn) { applyClockVisuals($('saver')); applySaverBrightness(); startClockSecTicker(); var sc=$('saver').querySelector('.clock'); if(sc)tickSaverClock(sc); }
      if (ambientOn) { applyClockVisuals($('ambient')); applySaverBrightness(); startClockSecTicker(); tickAmbient(); }
    });
    window.StandbyMgr.onTrigger(function () {
      if (!document.hidden) startStandbyNow();
    });
    window.StandbyMgr.onTvPrefsRestored(function () {
      try { location.reload(); } catch (e) {}
    });
    if (window.StandbyMgr.isOnTvService()) {
      setTimeout(connectTvEvents, 1100);
    }
    setInterval(function () {
      if (!document.hidden && !standbyOpen && !ecoOn) window.StandbyMgr.sync(false);
    }, 30000);
  }
  lightMode();
  I18N.set(Prefs.language());
  direction();
  I18N.setClock(Prefs.clockFormat());
  checkNight();   // now, from the last forecast: not after the TV lists its apps, with the day look until then
  // LG's screensaver waits only when ours will show: not under a sheet (ours waits there), and not without photos.
  TV.holdScreenSaver(function () { return !sheetOpen() && (saverMode() === 'clock' || saverPhotos().length > 0); });
  fit();
  renderTop();
  applyDim();
  applyFrame();
  tickClock();
  // Until Inter is in, the small clock has the fallback font's width: measured again then (and on every minute anyway).
  window.addEventListener('load', placeButtons);
  try { document.fonts.ready.then(placeButtons); } catch (e) {}
  lastAppsLoadAt = Date.now();
  loadApps(function () {
    renderAll();
    updateHomeBg(true);
    applyHomeClockVisuals();
    restInDrawer();
    Data.refresh();
  });
  var measureId=0;
  function stopMeasure(){if(measureId)window.cancelAnimationFrame(measureId);measureId=0;}
  function startMeasure(){
    stopMeasure();
    var start=null,prev=0,gaps=[],slow=0;
    function frame(t){
      measureId=0;
      if(document.hidden || saverOn || ambientOn || ecoOn)return;
      if(start===null)start=t;
      else{var gap=t-prev;gaps.push(gap);if(gap>50)slow++;}
      prev=t;
      if(t-start<30000){measureId=window.requestAnimationFrame(frame);return;}
      gaps.sort(function(a,b){return a-b;});
      var p95=gaps[Math.ceil(gaps.length*.95)-1]||0;
      toast('Free My TV · '+(1000*gaps.length/(t-start)).toFixed(1)+' FPS · P95 '+Math.round(p95)+' ms · Máx. '+Math.round(gaps[gaps.length-1]||0)+' ms · '+slow+' acima de 50 ms');
    }
    toast('Medindo por 30 s · navegue pela tela inicial');
    measureId=window.requestAnimationFrame(frame);
  }
  setInterval(function () {
    if(document.hidden || resting())return;
    if(speakerOn)refreshPlayback();
    var pOffLimit=(window.StandbyMgr && !window.StandbyMgr.isOnTvService()) ? window.StandbyMgr.powerOffMs():0;
    if(pOffLimit>0 && !powerOffSent && !musicBusy && Date.now()-idleAt>=pOffLimit-30000)powerAlert();
    if (ecoOn) return;
    checkNight();
    if (homeShowsPicks() || Prefs.weather() || Prefs.quotes()) Data.refresh();
    applyDim();
    // Only on screen: behind another app nobody presses our keys, so idleAt grows old and the screensaver would start
    // there, turning photos every 12 s for nothing while Netflix or YouTube plays.
    var ecoLimit = window.StandbyMgr ? window.StandbyMgr.ecoMs() : 600000;
    if (ecoLimit > 0 && !musicBusy && !powerCountdown && !document.hidden && Date.now() - idleAt >= ecoLimit) {
      enterEcoMode();
      return;
    }
    var idleLimit = window.StandbyMgr ? window.StandbyMgr.idleMs() : SAVER_AFTER;
    if (idleLimit > 0 && !document.hidden && !saverOn && !ambientOn && !actionCard && !standbyOpen && !sheetOpen() && Date.now() - idleAt >= idleLimit) {
      if (window.StandbyMgr && window.StandbyMgr.mode() === 'clock') showAmbient(); else showSaver();
    }
    if (saverOn) tickSaverClock($('saver').querySelector('.clock'));
    if (ambientOn) tickAmbient();
  }, 30000);

  // For the browser preview and tests.
  window.FreeMyTV = {state: st, move: move, activate: activate, back: back, showSaver: showSaver, hideSaver: hideSaver, toast: toast,
    showAmbient: showAmbient, hideAmbient: hideAmbient, applyDim: applyDim};
})();

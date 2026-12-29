/*
 * Animated ASCII Portrait
 * ---------------------
 * Turns a photo into ASCII characters on a <canvas> and brings it to life in a
 * cinematic full-window scene: a camera pull-back reveal, breathing, swaying hair,
 * blinking eyes that follow your cursor, a drifting ASCII backdrop with a beam
 * of light, film grain, a soft spotlight under the cursor, and click ripples.
 *
 * Canvas renderer with local MediaPipe face landmarks and video export.
 */
(() => {
  "use strict";

  // ---------- Settings you can tweak ----------
  // Light → dense. Plain keyboard characters, sorted by how much "ink" they use.
  const RAMP = "  .:-~=+*?!7%8@0";   // a space means "leave this spot black"
  const BG_RAMP = " .,:;~-";           // characters for the drifting backdrop
  const SCRAMBLE = "0123456789";
  const FONT = "'Courier New', ui-monospace, Menlo, monospace";
  const CHAR_ASPECT = 0.6;             // monospace glyph width ÷ height
  const CHAR_SIZE = 7.4;               // character height in px: smaller = more detail
  const REVEAL_SECONDS = 3.4;
  const REVEAL_END = REVEAL_SECONDS + 2;  // camera finishes after the last glyph settles
  const ZOOM_START = REVEAL_END + .55;
  const ZOOM_END = ZOOM_START + 3.2;
  const LIFT_START = ZOOM_END + .18;
  const LIFT_DURATION = 1.65;   // seconds; regular blinks have their own shorter timing
  const RETURN_START = LIFT_START + LIFT_DURATION + .65;
  const RETURN_END = RETURN_START + 3.4;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

  const canvas = document.getElementById("portrait");
  const ctx = canvas.getContext("2d");

  let settings = window.PORTRAIT_SETTINGS || {};
  let theme = localStorage.getItem("ascii-theme") || "dark"; // "dark" | "paper"
  let image = null;
  let cells = [];        // every visible character of the portrait
  let grid = [];         // grid[row][col] -> cell or null
  let eyes = [], eyelids = [];
  let cols = 0, rows = 0, cellW = 0, cellH = 0, offsetX = 0, offsetY = 0;
  // One landscape composition for the preview, PNG and video, even on a phone.
  const stage = { x: 0, y: 0, w: 1280, h: 720 };
  const aspect = stage.w / stage.h;
  canvas.width = 1920;
  canvas.height = 1080;
  ctx.scale(canvas.width / stage.w, canvas.height / stage.h);
  let bg = { cols: 0, rows: 0, w: 0, h: 0, skip: null };
  let mouseRadius = 180;
  let grain = null;
  let startTime = performance.now();
  let pausedAt = null;
  let redraw = false;
  let exporting = null;
  let loading = false;
  const detailLayer = document.createElement("canvas");

  // Mouse: raw position, a smoothed position that glides after it, and a 0..1
  // "presence" that fades in and out so the effect never pops.
  const mouse = { x: 0, y: 0, sx: 0, sy: 0, active: false, presence: 0 };
  const gaze = { x: 0, y: 0 };
  const ripples = [];
  const dust = Array.from({ length: 90 }, () => ({
    x: Math.random(), y: Math.random(), s: 0.2 + Math.random() * 0.8, p: Math.random() * 6.28,
  }));

  // ---------- Helpers ----------
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  // Ease the camera to rest with zero velocity and acceleration at each end.
  function cameraEase(start, end, time) {
    const u = clamp((time - start) / (end - start), 0, 1);
    return u * u * u * (10 + u * (6 * u - 15));
  }
  const hash = (a, b, c = 0) => {
    const s = Math.sin(a * 127.1 + b * 311.7 + c * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };

  // Is point (x, y) inside the polygon [[x, y], ...]?
  const pointInPoly = (x, y, poly) => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i], [xj, yj] = poly[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  };

  // Crop towards the face. Stop enlarging before the forehead or chin would
  // leave the shot, then extend the background into any remaining space.
  function landscapeFrame(width, height, source) {
    const ratio = width / height / aspect;
    const fit = Math.min(1, 1 / ratio);
    const fill = Math.max(1, 1 / ratio);
    const face = source.face;
    const limit = face ? Math.min(.395 / face.h, .44 / (face.w * ratio)) : fit;
    const h = clamp(limit, fit, fill), w = h * ratio;
    const place = (span, centre) => span <= 1 ? (1-span)/2 :
      clamp(.5 - centre*span, 1-span, 0);
    const x = place(w, face?.x ?? .5), y = place(h, face?.y ?? .5);
    const point = ([u,v]) => [x + w*u, y + h*v];
    const box = b => ({ ...b, x: x + b.x*w, y: y + b.y*h, w: b.w*w, h: b.h*h });
    const mapped = { ...source };
    if (face) mapped.face = box(face);
    mapped.eyes = (source.eyes || []).map(e => ({
      ...box(e), upper: e.upper?.map(point), lower: e.lower?.map(point)
    }));
    if (source.hand) mapped.hand = source.hand.map(point);
    for (const key of ["fingers","body"]) {
      if (source[key]) mapped[key] = source[key].map(line => line.map(point));
    }
    return { x, y, w, h, mapped };
  }

  function composeLandscape(photo, source) {
    const { x, y, w, h, mapped } = landscapeFrame(photo.width, photo.height, source);
    const frame = document.createElement("canvas");
    const W = frame.width = 2400, H = frame.height = 1350;
    const g = frame.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(photo, x*W, y*H, w*W, h*H);
    if (w < .9999 || h < .9999) {
      // Feather the photo into a low-resolution wash of its own colours.
      // Composite before sampling the ASCII grid so digits build the sides too.
      const horizontal = w < 1;
      const fade = horizontal ? g.createLinearGradient(x*W,0,(x+w)*W,0)
                              : g.createLinearGradient(0,y*H,0,(y+h)*H);
      fade.addColorStop(0, "transparent");
      fade.addColorStop(.1, "black");
      fade.addColorStop(.9, "black");
      fade.addColorStop(1, "transparent");
      g.globalCompositeOperation = "destination-in";
      g.fillStyle = fade;
      g.fillRect(0,0,W,H);
      const wash = document.createElement("canvas");
      wash.width = 160;
      wash.height = 90;
      const bg = wash.getContext("2d");
      bg.fillStyle = "#161622";
      bg.fillRect(0, 0, wash.width, wash.height);
      const scale = Math.max(236 / photo.width, 166 / photo.height);
      const bw = scale * photo.width, bh = scale * photo.height;
      bg.filter = "blur(17px) brightness(55%)";
      bg.drawImage(photo, clamp(80 - (source.face?.x ?? .5)*bw, 198-bw, -38),
                         clamp(45 - (source.face?.y ?? .5)*bh, 128-bh, -38), bw, bh);
      g.globalCompositeOperation = "destination-over";
      g.drawImage(wash,0,0,W,H);
    }
    image = frame;
    settings = mapped;
  }

  function build() {
    redraw = true;
    if (!image) return;
    const portraitH = stage.h;
    // Keep enough rows to show the pupils on more distant faces.
    const eyeHeight = settings.eyes?.[0]?.h || 1;
    const detail = Math.min(117, 4 / eyeHeight, portraitH / 5.3);
    rows = clamp(Math.round(Math.max(detail, portraitH / CHAR_SIZE)), 48, 148);
    cols = Math.round(rows * aspect / CHAR_ASPECT);
    cellH = portraitH / rows; cellW = stage.w / cols;
    mouseRadius = Math.max(100, stage.h * 0.16);

    // Shrink the photo to one pixel per character and read the pixels.
    const off = document.createElement("canvas");
    off.width = cols; off.height = rows;
    const octx = off.getContext("2d", { willReadFrequently: true });
    octx.imageSmoothingQuality = "high";
    octx.drawImage(image, 0, 0, cols, rows);
    const px = octx.getImageData(0, 0, cols, rows).data;
    const lumAt = (c, r) => {
      const j = (clamp(r, 0, rows - 1) * cols + clamp(c, 0, cols - 1)) * 4;
      return (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255;
    };
    const localMean = (c, r) => {
      let sum = 0, n = 0;
      for (let y = r - 2; y <= r + 2; y++) for (let x = c - 4; x <= c + 4; x++) { sum += lumAt(x, y); n++; }
      return sum / n;
    };

    // Background = transparent pixels, plus near-white pixels connected to the
    // photo's border (flood fill), so plain white backdrops disappear too.
    const isBackdrop = (c, r) => {
      const j = (r * cols + c) * 4;
      if (px[j + 3] < 200) return true;
      const sat = Math.max(px[j], px[j + 1], px[j + 2]) - Math.min(px[j], px[j + 1], px[j + 2]);
      return lumAt(c, r) > 0.8 && sat < 30;
    };
    const bgMask = new Uint8Array(cols * rows);
    const stack = [];
    for (let c = 0; c < cols; c++) stack.push(c, 0, c, rows - 1);
    for (let r = 0; r < rows; r++) stack.push(0, r, cols - 1, r);
    while (stack.length) {
      const r = stack.pop(), c = stack.pop();
      if (c < 0 || r < 0 || c >= cols || r >= rows || bgMask[r * cols + c] || !isBackdrop(c, r)) continue;
      bgMask[r * cols + c] = 1;
      stack.push(c + 1, r, c - 1, r, c, r + 1, c, r - 1);
    }
    const bgAt = (c, r) => c < 0 || r < 0 || c >= cols || r >= rows ? r < rows : bgMask[r * cols + c];

    const hand = settings.hand && settings.hand.length > 2 ? settings.hand : null;
    const fingers = (settings.fingers || []).map((line) => line.map(([x, y]) => [x * cols, y * rows]));
    // Distance from cell (c, r) to a finger line, plus position along it (0..1).
    const distToLine = (c, r, pts) => {
      let best = 1e9, bestU = 0, total = 0, run = 0;
      for (let i = 1; i < pts.length; i++) total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1], [bx, by] = pts[i];
        const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy, len = Math.sqrt(len2);
        const k = clamp(((c - ax) * dx + (r - ay) * dy) / len2, 0, 1);
        const d = Math.hypot((ax + dx * k - c) * CHAR_ASPECT, ay + dy * k - r);
        if (d < best) { best = d; bestU = (run + k * len) / total; }
        run += len;
      }
      return [best, bestU];
    };

    const face = settings.face || { x: 0.5, y: 0.35, w: 0.22, h: 0.28 };
    const fcx = face.x * cols, fcy = face.y * rows;
    cells = []; grid = Array.from({ length: rows }, () => new Array(cols).fill(null));

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 4;
        // Skip the background, and trim one cell off its edge to remove halos.
        if (bgAt(c, r) || bgAt(c - 1, r) || bgAt(c + 1, r) || bgAt(c, r - 1) || bgAt(c, r + 1)) continue;
        const R = px[i], G = px[i + 1], B = px[i + 2];
        // Brightness, with local contrast boosted so hair strands and features pop.
        const base = lumAt(c, r);
        const detail = base - localMean(c, r);
        const inHand = hand && pointInPoly(c / cols, r / rows, hand);
        const lum = clamp(base + detail * 1.6, 0, 1);

        const cell = { c, r, R, G, B, lum };
        // Face oval distance (1 = on the edge). Hair = darker cells outside the face.
        const fd = Math.hypot((c - fcx) / (face.w * cols), (r - fcy) / (face.h * rows));
        const onBody = (settings.body || []).some((poly) => pointInPoly(c / cols, r / rows, poly));
        cell.hair = fd > 1 && lum < 0.33 && !onBody ? clamp((fd - 1) * 1.4, 0, 1) * smooth(fcy - face.h * rows, rows * 0.7, r) : 0;
        cell.body = r / rows;   // 0 at the top → 1 at the bottom (used for breathing)
        // Reveal from the face outwards, with a little randomness.
        cell.delay = 0.4 + clamp(fd / 3.2, 0, 1) * (REVEAL_SECONDS - 1.2) + hash(c, r) * 0.6;
        cell.seed = hash(r, c, 7);
        if (inHand && fingers.length) {
          // Find the nearest finger line (distance in character heights) and how far along it we are.
          let d1 = 1e9, d2 = 1e9, best = -1, along = 0;
          fingers.forEach((line, fi) => {
            const [d, u] = distToLine(c, r, line);
            if (d < d1) { d2 = d1; d1 = d; best = fi; along = u; } else if (d < d2) d2 = d;
          });
          if (d1 < 2.2) {
            cell.finger = best;                 // which finger (0 = index)
            cell.along = along;                 // 0 at the knuckle → 1 at the tip
            cell.crease = d2 - d1 < 0.6;        // halfway between two fingers = the gap
            cell.core = d1 < 0.7;               // the middle of the finger
          }
        }
        if (cell.hair) {
          // Split hair into thin strands that follow the hair's gentle curve.
          // Every strand gets its own speed, swing and timing so they move independently.
          const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
          cell.sPhase = hash(strand, 1) * 6.283;
          cell.sSpeed = 0.6 + hash(strand, 2) * 0.8;
          // Only some strands catch the wind: about 1 in 4, plus loose strands at the outer
          // edge on the windward side. The rest stay almost still, like real hair.
          // (worked out below, once we know which cells are at the edge)
          cell.strand = strand;
          cell.windSide = smooth(face.x - 0.05, face.x + 0.3, c / cols);   // 0 = sheltered side
        }
        cells.push(cell);
        grid[r][c] = cell;
      }
    }

    // Backdrop grid: bigger, faint characters. Skip spots hidden behind the portrait.
    bg.h = Math.max(14, cellH * 2); bg.w = bg.h * CHAR_ASPECT;
    bg.cols = Math.ceil(stage.w / bg.w); bg.rows = Math.ceil(stage.h / bg.h);
    bg.skip = new Uint8Array(bg.cols * bg.rows);
    for (let r = 0; r < bg.rows; r++) for (let c = 0; c < bg.cols; c++) {
      const gc = Math.floor((stage.x + (c + 0.5) * bg.w - offsetX) / cellW);
      const gr = Math.floor((stage.y + (r + 0.5) * bg.h - offsetY) / cellH);
      if (grid[gr] && grid[gr][gc]) bg.skip[r * bg.cols + c] = 1;
    }

    // Stretch the tones so the darkest 3% and brightest 3% use the full ramp.
    const sorted = cells.map((k) => k.lum).sort((a, b) => a - b);
    const lo = sorted[Math.floor(sorted.length * 0.03)] || 0, hi = sorted[Math.floor(sorted.length * 0.97)] || 1;
    for (const k of cells) if (!k.hand) k.lum = clamp((k.lum - lo) / (hi - lo || 1), 0, 1);

    // Feather: how many cells each character is from the background (or the photo's edge).
    // Characters near the edge fade out, so the portrait melts into the backdrop.
    const FEATHER = clamp(Math.round(32 / cellH), 2, 8);
    const dist = new Float32Array(cols * rows).fill(FEATHER);
    const queue = [];
    for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (bgMask[i]) { dist[i] = 0; queue.push(i); }
      else {
        const edge = Math.min(c + 1, cols - c, r + 1, rows - r);   // distance to the photo's border
        if (edge < FEATHER) { dist[i] = edge; queue.push(i); }
      }
    }
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q], c = i % cols, r = (i / cols) | 0, d = dist[i] + 1;
      if (d >= FEATHER) continue;
      for (const j of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, r > 0 ? i - cols : -1, r < rows - 1 ? i + cols : -1]) {
        if (j >= 0 && dist[j] > d) { dist[j] = d; queue.push(j); }
      }
    }
    for (const k of cells) {
      const f = smooth(0, FEATHER, dist[k.r * cols + k.c]);
      k.fade = f;
      if (k.hair) {
        const loose = f < 0.9;
        const active = hash(k.strand, 4) > 0.75 || (loose && hash(k.strand, 5) > 0.4);
        k.sAmp = active ? (0.6 + hash(k.strand, 3) * 0.9) * (0.3 + 0.7 * k.windSide) : 0.08;
      }
    }

    // Preserve fine features between the characters, using the same edge fade
    // as the text so white backgrounds and transparent cutouts stay removed.
    const mask = octx.createImageData(cols, rows);
    for (const cell of cells) mask.data[(cell.r * cols + cell.c) * 4 + 3] = 255 * cell.fade;
    octx.putImageData(mask, 0, 0);
    const factor = Math.min(2, 2400 / Math.max(image.width, image.height));
    detailLayer.width = Math.round(image.width * factor);
    detailLayer.height = Math.round(image.height * factor);
    const layer = detailLayer.getContext("2d");
    layer.drawImage(image, 0, 0, detailLayer.width, detailLayer.height);
    layer.globalCompositeOperation = "destination-in";
    layer.drawImage(off, 0, 0, detailLayer.width, detailLayer.height);

    addFlyaways();
    applyTheme();
    buildEyes();
    prepareFlight();
  }

  // Flyaway hairs: thin strands that reach out over the photo's white background.
  // They are only a pixel or two wide, so we look at the photo in finer detail (4×4 samples
  // per character), measure how much of each background spot is covered by dark hair, and
  // work out which way the strand runs so it can be drawn as - / | \ .
  function addFlyaways() {
    const SUB = 4, w = cols * SUB, h = rows * SUB;
    const hi = document.createElement("canvas");
    hi.width = w; hi.height = h;
    const hctx = hi.getContext("2d", { willReadFrequently: true });
    hctx.drawImage(image, 0, 0, w, h);
    const d = hctx.getImageData(0, 0, w, h).data;
    const dark = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const j = i * 4;
      if (d[j + 3] < 128) continue;
      if ((0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) / 255 < 0.8) dark[i] = 1;
    }
    const face = settings.face || { x: 0.5 };
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (grid[r][c]) continue;   // already a normal character
        // Skip spots touching the hair's solid edge, otherwise the edge itself would be traced
        // as an outline. Real flyaways reach further out than that.
        let touching = false;
        for (let y = r - 1; y <= r + 1 && !touching; y++) for (let x = c - 1; x <= c + 1; x++) if (grid[y]?.[x]) { touching = true; break; }
        if (touching) continue;
        // How much of this spot is hair, and the average hair colour.
        let n = 0, R = 0, G = 0, B = 0;
        for (let y = r * SUB; y < (r + 1) * SUB; y++) for (let x = c * SUB; x < (c + 1) * SUB; x++) {
          const i = y * w + x;
          if (dark[i]) { n++; R += d[i * 4]; G += d[i * 4 + 1]; B += d[i * 4 + 2]; }
        }
        const cover = n / (SUB * SUB);
        if (cover < 0.06 || cover > 0.55) continue;   // thin strands only, not solid hair
        // Direction of the strand: spread of dark samples in a 3×3-character window.
        let m = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
        for (let y = (r - 1) * SUB; y < (r + 2) * SUB; y++) for (let x = (c - 1) * SUB; x < (c + 2) * SUB; x++) {
          if (x < 0 || y < 0 || x >= w || y >= h || !dark[y * w + x]) continue;
          const X = x * CHAR_ASPECT, Y = y;   // undo the narrow character shape
          m++; sx += X; sy += Y; sxx += X * X; syy += Y * Y; sxy += X * Y;
        }
        const mx = sx / m, my = sy / m;
        const cxx = sxx / m - mx * mx, cyy = syy / m - my * my, cxy = sxy / m - mx * my;
        const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);           // strand direction
        const spread = Math.sqrt((cxx - cyy) ** 2 + 4 * cxy * cxy) / (cxx + cyy + 1e-6);
        let ch = "~";
        if (spread > 0.35) {
          const a = ((angle % Math.PI) + Math.PI) % Math.PI;          // 0..π, y points down
          ch = a < Math.PI / 8 || a > (7 * Math.PI) / 8 ? "-" : a < (3 * Math.PI) / 8 ? "\\" : a < (5 * Math.PI) / 8 ? "|" : "/";
        }
        const strand = Math.floor((c + Math.sin(r * 0.08) * 2.5) / 1.5);
        cells.push({
          c, r, R: R / n, G: G / n, B: B / n, lum: 0.3, wisp: ch,
          fade: clamp(cover * 2.2, 0.25, 0.85),          // thin strands are faint
          hair: 1, strand, body: r / rows,
          sPhase: hash(strand, 1) * 6.283, sSpeed: 0.6 + hash(strand, 2) * 0.8,
          // Flyaways always catch the wind, more on the windward side.
          sAmp: (0.7 + hash(strand, 3) * 0.8) * (0.4 + 0.6 * smooth(face.x - 0.05, face.x + 0.3, c / cols)),
          delay: 0.4 + (REVEAL_SECONDS - 1.2) + hash(c, r) * 0.6, seed: hash(r, c, 7),
        });
      }
    }
  }

  // Character + colour for every cell depend on the theme.
  function colourCell(cell) {
      const { lum, R, G, B } = cell;
      // High contrast: shadows thin out, skin and highlights become bright solid glyphs.
      const n = clamp(((theme === "dark" ? lum : 1 - lum) - 0.04) / 0.92, 0, 1);
      // Dark hair still gets light strokes; edge characters get lighter so the outline dissolves.
      const ink = (0.2 + 0.8 * Math.pow(n, 0.85)) * (0.45 + 0.55 * cell.fade);
      cell.ink = ink;
      cell.ch = cell.wisp || RAMP[clamp(Math.round(ink * (RAMP.length - 1)), 0, RAMP.length - 1)];

      // Colour: the photo's own colour, a little more saturated, at the brightness of the tone.
      const grey = (R + G + B) / 3, sat = 1.35;
      let r = grey + (R - grey) * sat, g = grey + (G - grey) * sat, b = grey + (B - grey) * sat;
      const m = Math.max(r, g, b, 1);
      const value = theme === "dark" ? 120 + ink * 135 : 110 - ink * 100;
      r = clamp((r / m) * value, 0, 255) | 0; g = clamp((g / m) * value, 0, 255) | 0; b = clamp((b / m) * value, 0, 255) | 0;
      cell.color = `rgb(${r},${g},${b})`;
  }
  function applyTheme() {
    document.body.dataset.theme = theme;
    for (const cell of cells) {
      colourCell(cell);
      if (cell.lid) colourCell(cell.lid);
    }
    // Film grain texture, made once.
    grain = document.createElement("canvas");
    grain.width = grain.height = 160;
    const g = grain.getContext("2d");
    const img = g.createImageData(160, 160);
    for (let i = 0; i < img.data.length; i += 4) {
      const v = Math.random() * 255;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v; img.data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    grain = ctx.createPattern(grain, "repeat");
  }

  // Keep gaze motion near the iris and leave the corners of the eye fixed.
  function buildEyes() {
    eyes = settings.eyes || [];
    for (const e of eyes) {
      const rx = Math.max(1.6, e.w * cols / 2);
      const ry = Math.max(1.25, e.h * rows / 2);
      const cos = Math.cos(e.angle || 0), sin = Math.sin(e.angle || 0);
      for (const cell of cells) {
        const dx = (cell.c + .5 - e.x * cols) * cellW;
        const dy = (cell.r + .5 - e.y * rows) * cellH;
        const u = (cos * dx + sin * dy) / (rx * cellW);
        const v = (cos * dy - sin * dx) / (ry * cellH);
        const d2 = u * u + v * v;
        if (d2 > 1.6) continue;
        cell.delay = .48 + cell.seed * .31;
        cell.hair = 0;
        cell.eye = (1 - smooth(.05, 1.15, d2)) * Math.min(1, rx / 5);
      }
    }
    eyelids = eyes.map(makeEyelid);
  }

  function eyeOpenness(t, index) {
    // A nearly synchronous pair, easing into the lift and slowing at the top.
    const p = clamp((t - LIFT_START - index * .028) / LIFT_DURATION, 0, 1);
    if (p < 1) return smooth(0, 1, p) + .7 * p * p * (1 - p) ** 2;

    // Keep the first blink clear of the reveal. Closing is faster than reopening.
    const idle = t - (LIFT_START + LIFT_DURATION + 3);
    if (idle < 0 || (reduceMotion && !exporting)) return 1;
    const n = Math.floor(idle / 4.7);
    const elapsed = idle - n * 4.7 - hash(n, 3) * 1.7;
    const blink = x => smooth(0, .105, x) * (1 - smooth(.135, .37, x));
    return 1 - Math.max(blink(elapsed), hash(n, 9) > .76 ? blink(elapsed - .47) : 0);
  }

  // Each eyelid is a deformation of the original image. The contours come
  // from the two separate arcs of the eyelid, in the photo's coordinates.
  function makeEyelid(e) {
    const W = detailLayer.width, H = detailLayer.height;
    const layer = detailLayer.getContext("2d");
    const cx = e.x * W, cy = e.y * H;
    const cos = Math.cos(e.angle || 0), sin = Math.sin(e.angle || 0);
    const size = e.w * W / 1.17;
    const half = Math.ceil(size * .82);
    const x0 = Math.max(0, Math.floor(cx) - half), y0 = Math.max(0, Math.floor(cy) - half);
    const w = Math.min(W - x0, 2 * half), h = Math.min(H - y0, 2 * half);
    if (size < 4 || w <= 1 || h <= 1) return;
    const original = layer.getImageData(x0, y0, w, h);
    const pixels = original.data;
    const result = layer.createImageData(w, h);
    const out = result.data;
    out.set(pixels);

    function arc(points, sign) {
      // Optional older embedded settings contain only eye centres and sizes.
      if (!points) return x => sign * e.h * H * .4 * Math.max(0, 1 - (2*x / size)**2);
      const curve = points.map(([u,v]) => {
        const dx = u * W - cx, dy = v * H - cy;
        return [dx*cos + dy*sin, dy*cos - dx*sin];
      }).sort((a,b) => a[0] - b[0]);
      return x => {
        let i = 1;
        while (i < curve.length - 1 && x > curve[i][0]) i++;
        const a = curve[i-1], b = curve[i];
        const f = clamp((x-a[0]) / Math.max(.001,b[0]-a[0]), 0, 1);
        return a[1] + f * (b[1] - a[1]);
      };
    }
    const upper = arc(e.upper, -1), lower = arc(e.lower, 1);
    // The mesh can fall just inside a dark lash or iris. Find nearby skin
    // along the lid normal before stretching it, keeping the fold in place.
    function margin(curve, direction, padding) {
      const count = 96, offsets = [];
      for (let i = 0; i <= count; i++) {
        const u = (i / count - .5) * 1.48;
        const boundary = curve(u * size) / size;
        const light = distance => {
          const v = boundary + direction * distance;
          const x = clamp(Math.floor(cx - x0 + size*(u*cos - v*sin)), 0, w-1);
          const y = clamp(Math.floor(cy - y0 + size*(u*sin + v*cos)), 0, h-1);
          const j = 4 * (y*w + x);
          return .299*pixels[j] + .587*pixels[j+1] + .114*pixels[j+2];
        };
        const start = light(padding);
        let offset = padding;
        for (let step = 1; step <= 18; step++) {
          const d = padding + step * .012;
          if (light(d) > start * 1.45 + 14 && light(d+.012) > start * 1.35 + 10) {
            offset = d + .014;
            break;
          }
        }
        offsets.push(offset);
      }
      const filtered = offsets.map((_,i) => {
        let sum = 0;
        for (let j = -3; j <= 3; j++) sum += (4-Math.abs(j))*offsets[clamp(i+j,0,count)];
        return Math.max(sum / 16, offsets[i] * .94);
      });
      return u => {
        const index = clamp((u / 1.48 + .5)*count, 0, count-.001);
        const i = Math.floor(index);
        return filtered[i] + (filtered[i+1]-filtered[i])*(index-i);
      };
    }
    const aboveLashes = margin(upper, -1, .042);
    const belowLashes = margin(lower, 1, .035);
    // Precompute the strip of pixels that actually moves. Corners stay anchored.
    const field = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const dx = x + x0 + .5 - cx, dy = y + y0 + .5 - cy;
      const u = (dx*cos + dy*sin) / size, v = (dy*cos - dx*sin) / size;
      if (Math.abs(u) > .74) continue;
      const upperMargin = aboveLashes(u), lowerMargin = belowLashes(u);
      // Widen the blend only where a dark rim continues past a corner.
      const rim = smooth(.08, .13, upperMargin + lowerMargin);
      const edge = 1 - smooth(.43 + .19*rim, .61 + .13*rim, Math.abs(u));
      const a = upper(u * size) / size, b = lower(u * size) / size;
      const top = a - upperMargin * edge;
      const bottom = b + lowerMargin * edge;
      const gap = bottom - top;
      if (gap <= 0 || v < top - .16 || v > bottom + .14) continue;
      const blend = edge * smooth(top - .16, top - .045, v) * (1 - smooth(bottom + .03, bottom + .14, v));
      const seam = a + (b-a) * (.66 + .11 * Math.cos(u * Math.PI));
      field.push({ idx: (y*w+x)*4, x, y, v, top, bottom, seam, blend });
    }

    // The same moving pixels determine the colour of the overlying type.
    const glyphs = [];
    for (const cell of cells) {
      if (cell.eye === undefined) continue;
      const x = Math.floor((cell.c+.5) / cols * W) - x0;
      const y = Math.floor((cell.r+.5) / rows * H) - y0;
      if (x>=0 && x<w && y>=0 && y<h) glyphs.push({ cell, idx: (y*w+x)*4 });
    }
    let last = -1;
    return open => {
      if (last === open) return;
      last = open;
      if (open === 1) {
        layer.putImageData(original, x0, y0);
        for (const {cell} of glyphs) cell.lid = null;
        return;
      }
      const closed = 1 - open;
      const lowerClosed = 1 - smooth(.07, 1, open);
      const soft = Math.max(.009, .7 / size);
      for (const {idx,x,y,v,top,bottom,seam,blend} of field) {
        const upperLine = top + (seam-top)*closed;
        const lowerLine = bottom - (bottom-seam)*lowerClosed;
        const distance = Math.min(v-upperLine, lowerLine-v);
        const cover = 1 - smooth(-soft, soft, distance);
        // Trace the skin backwards along the normal. The original lid margin
        // tracks the moving edge, with progressively less stretch near the brow.
        const above = v < (upperLine + lowerLine) * .5;
        const travel = above ? upperLine - top : lowerLine - bottom;
        const depth = above ? upperLine - v : v - lowerLine;
        const span = Math.abs(travel) + (above ? .16 : .14);
        const t = clamp(1 - depth/span, 0, 1);
        // Keep the mapping monotonic even when there is a large eye opening.
        const slide = travel * t * (1 - (1-t) * (1 - Math.abs(travel)/span));
        const sx = clamp(x + slide*size*sin, 0, w-1.001);
        const sy = clamp(y - slide*size*cos, 0, h-1.001);
        const base = (Math.floor(sy)*w + Math.floor(sx))*4;
        const tx = sx % 1, ty = sy % 1, row = w*4;
        const lash = Math.exp(-(((v-upperLine) / Math.max(.014, .82/size))**2));
        const weight = blend * smooth(0,.24,closed) * Math.max(cover, lash);
        const shade = 1 - .61 * lash * (1 - smooth(.34, .55, Math.abs((x+x0-cx)/size)));
        for (let k = 0; k < 3; k++) {
          const j = base + k;
          const color = (pixels[j]*(1-tx)+pixels[j+4]*tx)*(1-ty) +
                        (pixels[j+row]*(1-tx)+pixels[j+row+4]*tx)*ty;
          out[idx+k] = pixels[idx+k] + (color * shade - pixels[idx+k]) * weight;
        }
      }
      layer.putImageData(result, x0, y0);
      for (const {cell,idx} of glyphs) {
        const R = out[idx], G = out[idx+1], B = out[idx+2];
        const lid = {R,G,B,lum:(.299*R+.587*G+.114*B)/255,fade:cell.fade};
        colourCell(lid);
        cell.lid = lid;
      }
    };
  }

  // Seed the paths once so Replay and the downloaded video use the same flight.
  function prepareFlight() {
    const { w, h } = stage;
    const density = clamp(w * h / (cells.length * 510), .045, .55);
    for (const k of cells) {
      const angle = hash(k.c,k.r,20) * 2 * Math.PI;
      const x = Math.cos(angle), y = Math.sin(angle);
      const distance = 1.12 / Math.max(Math.abs(x),Math.abs(y));
      const depth = hash(k.c,k.r,21);
      const end = 1.52 + k.delay * .77 + hash(k.c,k.r,22) * .96;
      const duration = Math.min(end + .18, 1.7 + depth * 1.2);
      k.flight = {
        x: w * .5 * (1 + distance*x), y: h * .5 * (1 + distance*y),
        bend: (.09 + hash(k.c,k.r,23) * .27) * (Math.sin(angle * 3) > 0 ? 1 : -1),
        digit: String(Math.floor(hash(k.c,k.r,24) * 10)),
        depth, duration, end, bright: hash(k.c,k.r,25) < density
      };
    }
  }

  function drawFlight(ctx, t, dark, toWorld) {
    if (t >= REVEAL_END || (reduceMotion && !exporting)) return;
    const palette = dark ? ["#b59bff","#9ce9ff","#f9f6ff"] : ["#6230c5","#175680","#211c34"];
    const sizes = [11, 16, 23];
    ctx.save();
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    // Sparse large digits establish depth. The finer ones carry the photo's colour.
    for (let tier = 0; tier < sizes.length; tier++) {
      ctx.font = "bold " + sizes[tier] + "px " + FONT;
      for (const cell of cells) {
        const f = cell.flight;
        if (!f.bright || Math.floor(f.depth ** 2 * 3) !== tier) continue;
        const p = 1 - (f.end - t) / f.duration;
        if (p < 0 || p >= 1) continue;
        const [sx,sy] = toWorld(f.x, f.y);
        const dx = offsetX + (cell.c+.5)*cellW - sx;
        const dy = offsetY + (cell.r+.5)*cellH - sy;
        const u = 1 - (1-p)**1.65;
        const bend = f.bend * 4 * u * (1-u);
        const x = sx + dx*u - dy*bend, y = sy + dy*u + dx*bend;
        const scale = 1 + (cellH/sizes[tier] - 1) * smooth(.16,1,p);
        const alpha = (.42 + f.depth*.54) * smooth(0,.14,p) * (1-smooth(.76,1,p));
        ctx.save();
        ctx.translate(x,y);
        ctx.scale(scale,scale);
        ctx.fillStyle = p < .65 ? palette[Math.floor(cell.seed*3)] : cell.color;
        if (tier && p < .78) {
          const trail = (1-u) * .026 / scale;
          ctx.globalAlpha = alpha*.21;
          ctx.fillText(f.digit,-dx*trail,-dy*trail);
        }
        ctx.globalAlpha = alpha;
        ctx.fillText(f.digit,0,0);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  // ---------- Draw one frame ----------
  function frame(now) {
    requestAnimationFrame(frame);
    if (exporting || !image || (pausedAt !== null && !redraw)) return;
    redraw = false;
    render(ctx, Math.max(0, ((pausedAt ?? now) - startTime) / 1000));
  }

  // The preview and the encoder use the same timeline, in seconds.
  function render(ctx, t) {
    const { w: W, h: H } = stage;
    const motion = reduceMotion && !exporting ? 0.2 : 1;
    const dark = theme === "dark";
    const S = stage;

    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.beginPath(); ctx.rect(S.x, S.y, S.w, S.h); ctx.clip();
    ctx.fillStyle = dark ? "#050505" : "#f2f2f2";
    ctx.fillRect(S.x, S.y, S.w, S.h);
    if (!cells.length) { ctx.restore(); return; }

    // Smooth mouse: glide toward the pointer, fade in/out.
    mouse.sx += (mouse.x - mouse.sx) * 0.14;
    mouse.sy += (mouse.y - mouse.sy) * 0.14;
    mouse.presence += ((mouse.active ? 1 : 0) - mouse.presence) * 0.06;

    drawBackdrop(ctx, t, motion, dark);

    // Finish the reveal, hold the entire portrait, then centre BOTH eyes.
    const face = settings.face || { x: .5, y: .35 };
    const eyeX = eyes.length ? eyes.reduce((sum, e) => sum + e.x, 0) / eyes.length : face.x;
    const eyeY = eyes.length ? eyes.reduce((sum, e) => sum + e.y, 0) / eyes.length : face.y;
    const fx = offsetX + eyeX * cols * cellW, fy = offsetY + eyeY * rows * cellH;
    const intro = (1 - cameraEase(.6, REVEAL_END, t)) * motion;
    const focus = eyes.length === 2 && motion === 1
      ? cameraEase(ZOOM_START, ZOOM_END, t) * (1 - cameraEase(RETURN_START, RETURN_END, t)) : 0;
    let closeZoom = 1;
    if (focus) {
      const [a,b] = eyes;
      const spanX = (Math.abs(a.x - b.x) + Math.max(a.w, b.w)) * cols * cellW;
      const spanY = (Math.abs(a.y - b.y) + Math.max(a.h, b.h)) * rows * cellH;
      closeZoom = clamp(Math.min(.73 * W / spanX, .47 * H / spanY), 1, 6);
    }
    const baseZoom = 1 + intro * .45 + motion * .028 * smooth(RETURN_END, RETURN_END + 6, t);
    // Interpolate the magnification ratio so wide and tight shots move evenly.
    const zoom = baseZoom * Math.pow(closeZoom / baseZoom, focus);
    const pan = intro + focus;
    const driftX = (W / 2 - fx) * pan + Math.sin(t * .21) * 6 * motion * (1 - focus);
    const driftY = (H / 2 - fy) * pan + Math.cos(t * .17) * 4 * motion * (1 - focus);
    const breathe = Math.sin(t * 1.25) * motion;  // ~12 breaths a minute
    ctx.save();
    ctx.translate(fx + driftX, fy + driftY);
    ctx.scale(zoom, zoom);
    ctx.translate(-fx, -fy);

    // Deform the source before compositing, so the camera and type stay aligned.
    eyelids.forEach((update,i) => update?.(eyeOpenness(t,i)));

    // Use more of the original detail in the close-up, with visible glyphs throughout.
    const resolve = smooth(3.3, REVEAL_END, t);
    const clarity = resolve * ((dark ? .54 : .62) + .31 * focus);
    const letterOpacity = 1 - resolve * (.21 + .54 * focus);
    if (clarity > 0) {
      ctx.globalAlpha = clarity;
      ctx.drawImage(detailLayer, offsetX, offsetY, cols * cellW, rows * cellH);
      ctx.globalAlpha = 1;
    }

    // Screen → portrait space (so the cursor lines up even while zoomed).
    const toWorld = (sx, sy) => [(sx - fx - driftX) / zoom + fx, (sy - fy - driftY) / zoom + fy];
    drawFlight(ctx, t, dark, toWorld);
    const [mx, my] = toWorld(mouse.sx, mouse.sy);
    const R = mouseRadius / zoom, pres = exporting ? 0 : mouse.presence * (1 - focus * .9);

    // Soft spotlight under the cursor.
    if (pres > 0.01) {
      const spot = ctx.createRadialGradient(mx, my, 0, mx, my, R * 1.3);
      spot.addColorStop(0, dark ? `rgba(255,255,255,${0.12 * pres})` : `rgba(255,255,255,${0.5 * pres})`);
      spot.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = spot;
      ctx.fillRect(mx - R * 1.3, my - R * 1.3, R * 2.6, R * 2.6);
    }

    // Eyes follow the cursor (or wander when idle).
    const eyeMidX = fx, eyeMidY = fy;
    const wanderX = Math.sin(t * 0.4) * 0.4, wanderY = Math.sin(t * 0.3) * 0.2;
    const targetX = wanderX + (clamp((mx - eyeMidX) / 300, -1, 1) - wanderX) * pres;
    const targetY = wanderY + (clamp((my - eyeMidY) / 300, -1, 1) - wanderY) * pres;
    gaze.x += (targetX - gaze.x) * 0.08; gaze.y += (targetY - gaze.y) * 0.08;
    const gazeWeight = smooth(LIFT_START + .8, LIFT_START + LIFT_DURATION + .4, t) * motion;
    const wind = settings.wind || { x: 1, y: 0 };
    const chestX = offsetX + cols * cellW * 0.5;

    for (let i = ripples.length - 1; i >= 0; i--) if (t - ripples[i].t > 2.5) ripples.splice(i, 1);
    const rippleWorld = ripples.map((rp) => { const [x, y] = toWorld(rp.x, rp.y); return { x, y, age: t - rp.t }; });

    ctx.font = `bold ${cellH * 1.1}px ${FONT}`;
    ctx.textBaseline = "top";
    let lastStyle = "";
    const glowing = [];   // characters to re-draw with a light overlay

    const left = (fx + (-fx - driftX) / zoom - offsetX - 36) / cellW;
    const right = (fx + (W - fx - driftX) / zoom - offsetX + 36) / cellW;
    const top = (fy + (-fy - driftY) / zoom - offsetY - 36) / cellH;
    const bottom = (fy + (H - fy - driftY) / zoom - offsetY + 36) / cellH;
    for (const cell of cells) {
      if (cell.c < left || cell.c > right || cell.r < top || cell.r > bottom) continue;
      const f = cell.flight;
      const p = 1 - (f.end - t) / f.duration;
      if (p < .73) continue;
      const glyph = cell.lid || cell;
      let ch = glyph.ch, color = glyph.color, alpha = cell.fade * letterOpacity;
      let x = offsetX + cell.c * cellW;
      let y = offsetY + cell.r * cellH;
      if (p < 1) {
        const q = (1-p)**1.65;
        const [sx,sy] = toWorld(f.x, f.y);
        const dx = x - sx, dy = y - sy;
        const bend = f.bend * 4 * (1-q) * q;
        x -= dx*q + dy*bend;
        y += dx*bend - dy*q;
        alpha *= smooth(.73, .96, p);
        ch = f.bright ? f.digit : SCRAMBLE[Math.floor(t*13+cell.seed*10)%10];
      }
      let glow = 0;

      // Shoulders rise and fall a little with each breath.
      // Breathing moves the whole lower body: the chest rises, widens slightly and settles,
      // and the shoulders sway a touch from side to side.
      const lower = cell.eye !== undefined ? 0 : smooth(0.45, 1, cell.body);
      y -= breathe * 3.2 * lower;
      x += (x - chestX) * 0.006 * breathe * lower + Math.sin(t * 0.55) * 1.6 * lower * motion;

      // Hair sways like it is caught in a soft breeze.
      // Hair: gusts push the strands that catch the wind in the wind's direction,
      // then they settle back. The push grows toward the tips.
      if (cell.hair) {
        const w = cell.hair * motion * cell.sAmp;
        const sp = cell.sSpeed, ph = cell.sPhase;
        const gust = Math.pow(0.5 + 0.5 * Math.sin(t * sp + ph - cell.r * 0.09), 2);   // 0..1
        const flutter = Math.sin(t * sp * 3.1 + cell.r * 0.35 + ph * 2) * 0.25;
        x += (wind.x * gust * 2.4 + flutter) * w * cellW;
        y += (wind.y * gust * 2.4) * w * cellH * 0.6;
      }

      // Fingers: a dark gap between them, a brighter core, and a glint that runs
      // from knuckle to fingertip, one finger after another.
      if (cell.finger !== undefined && p >= 1) {
        if (cell.crease) { ch = ":"; alpha *= 0.5; }
        else {
          if (cell.core) ch = "@";
          const wave = (t * 0.7 - cell.finger * 0.18) % 2.5;         // each finger a little later
          const glint = 1 - Math.abs(wave * 1.6 - cell.along) * 4;      // bright spot sliding along
          glow = Math.max(glow, cell.core ? 0.25 : 0.1, glint > 0 ? glint * 0.9 : 0);
        }
      }

      if (cell.eye && p >= 1) {
        x += gaze.x * cellW * 1.25 * cell.eye * gazeWeight;
        y += gaze.y * cellH * .42 * cell.eye * gazeWeight;
      }

      // Cursor: soft water-like ripples that keep rolling outward from the pointer.
      if (pres > 0.01) {
        const dx = x - mx, dy = y - my, d2 = dx * dx + dy * dy;
        if (d2 < R * R) {
          const d = Math.sqrt(d2) || 1;
          const f = Math.pow(1 - d2 / (R * R), 2) * pres;        // fades out toward the edge
          const wave = Math.sin(d * 0.09 - t * 6);               // rings moving outward
          const push = wave * f * 4.5 * motion;                  // small, subtle movement
          x += (dx / d) * push; y += (dy / d) * push;
          glow = Math.max(0, wave) * f * 0.6;                   // crests catch the light
        }
      }

      // Click ripples: an expanding ring that lifts and lights the characters.
      for (const rp of rippleWorld) {
        const radius = rp.age * 420;
        const rdx = x - rp.x, rdy = y - rp.y, rd = Math.hypot(rdx, rdy);
        const band = 1 - Math.abs(rd - radius) / 50;
        if (band > 0) {
          const k = band * band * (1 - rp.age / 2.5);
          x += (rdx / (rd || 1)) * k * 10; y += (rdy / (rd || 1)) * k * 10;
          glow = Math.max(glow, k);
        }
      }

      // Shimmer: a few random characters twinkle each moment.
      if (p >= 1 && hash(cell.c, cell.r, Math.floor(t * 4)) > 0.996) glow = Math.max(glow, 0.6);

      if (ch === " ") continue;
      if (color + alpha !== lastStyle) {
        ctx.fillStyle = color; ctx.globalAlpha = alpha; lastStyle = color + alpha;
      }
      ctx.fillText(ch, x, y);
      if (glow > 0.03) glowing.push(ch, x, y, glow * cell.fade);
    }

    // Light overlay for glowing characters: fades smoothly with the glow amount.
    ctx.fillStyle = dark ? "#ffffff" : "#000000";
    for (let i = 0; i < glowing.length; i += 4) {
      ctx.globalAlpha = Math.min(1, glowing[i + 3] * 0.8);
      ctx.fillText(glowing[i], glowing[i + 1], glowing[i + 2]);
    }
    ctx.globalAlpha = 1;

    ctx.restore();

    if (dark) drawBloom(ctx, W, H);
    drawLens(ctx, t, dark);
    ctx.restore();
  }

  // Faint drifting ASCII "fog" behind the portrait, brighter inside a beam of light.
  function drawBackdrop(ctx, t, motion, dark) {
    const S = stage;
    ctx.font = `${bg.h * 0.95}px ${FONT}`;
    ctx.textBaseline = "top";
    ctx.fillStyle = dark ? "rgb(200,200,200)" : "rgb(90,90,90)";
    const tm = t * motion;
    const fade = smooth(0, 1.5, t);
    for (let r = 0; r < bg.rows; r++) {
      for (let c = 0; c < bg.cols; c++) {
        if (bg.skip[r * bg.cols + c]) continue;
        // Layered waves = cheap smooth noise.
        const n = Math.sin(c * 0.09 + tm * 0.35) + Math.sin(r * 0.15 - tm * 0.25 + c * 0.03) +
                  Math.sin((c + r) * 0.05 + tm * 0.2);
        const v = (n + 3) / 6;                                   // 0..1
        // Diagonal beam from the top-left corner.
        const u = c / bg.cols, w = r / bg.rows;
        const beam = Math.exp(-Math.pow((u - 0.15 - w * 0.55) * 4.2, 2)) * (1 - w * 0.5);
        const level = v * (0.35 + beam * 0.9);
        if (level < 0.26) continue;
        ctx.globalAlpha = fade * clamp((level - 0.26) * (dark ? 0.9 : 0.6), 0, 0.45);
        ctx.fillText(BG_RAMP[clamp(Math.floor(level * BG_RAMP.length), 1, BG_RAMP.length - 1)], S.x + c * bg.w, S.y + r * bg.h);
      }
    }
    ctx.globalAlpha = 1;

    // Floating dust motes.
    ctx.fillStyle = dark ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.2)";
    for (const d of dust) {
      const x = S.x + ((d.x + t * 0.004 * d.s) % 1) * S.w;
      const y = S.y + ((d.y - t * 0.006 * d.s + 1) % 1) * S.h + Math.sin(t * 0.5 + d.p) * 8;
      ctx.fillRect(x, y, d.s * 1.8, d.s * 1.8);
    }
  }

  // Glow: a blurred copy of the frame added on top, so the white characters bloom
  // like a bright screen. Done at low resolution so it stays fast.
  const bloom = document.createElement("canvas");
  const bctx = bloom.getContext("2d");
  function drawBloom(ctx, W, H) {
    const bw = Math.ceil(W / 3), bh = Math.ceil(H / 3);
    if (bloom.width !== bw || bloom.height !== bh) { bloom.width = bw; bloom.height = bh; }
    bctx.drawImage(ctx.canvas, 0, 0, bloom.width, bloom.height);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.28;
    ctx.filter = "blur(5px)";
    ctx.drawImage(bloom, 0, 0, W, H);
    ctx.restore();
  }

  // Finishing touches over the whole frame: vignette, film grain, fade from black.
  function drawLens(ctx, t, dark) {
    const S = stage, cx = S.x + S.w / 2, cy = S.y + S.h / 2;
    const vig = ctx.createRadialGradient(cx, cy, S.h * 0.45, cx, cy, S.w * 0.66);
    vig.addColorStop(0, "rgba(0,0,0,0)");
    vig.addColorStop(1, dark ? "rgba(0,0,0,0.6)" : "rgba(0,0,0,0.25)");
    ctx.fillStyle = vig;
    ctx.fillRect(S.x, S.y, S.w, S.h);

    if (grain) {
      ctx.save();
      ctx.globalAlpha = 0.025;
      ctx.globalCompositeOperation = "overlay";
      ctx.translate(Math.random() * 160, Math.random() * 160);
      ctx.fillStyle = grain;
      ctx.fillRect(S.x - 160, S.y - 160, S.w + 160, S.h + 160);
      ctx.restore();
    }

    const fadeIn = 1 - smooth(0, .56, t);
    if (fadeIn > 0) { ctx.fillStyle = `rgba(0,0,0,${fadeIn})`; ctx.fillRect(S.x, S.y, S.w, S.h); }
  }

  // Detect once per photo. The model, runtime and input all stay on this device.
  let detectorPromise;
  async function createDetector() {
    const { FaceLandmarker, FilesetResolver } = await import("./vendor/mediapipe/vision_bundle.mjs");
    const files = await FilesetResolver.forVisionTasks("./vendor/mediapipe");
    return FaceLandmarker.createFromOptions(files, {
      baseOptions: { modelAssetPath: "./vendor/mediapipe/face_landmarker.task", delegate: "CPU" },
      runningMode: "IMAGE",
      numFaces: 1,
      minFaceDetectionConfidence: 0.45,
      minFacePresenceConfidence: 0.5
    });
  }

  async function detectEyes(photo, ticket) {
    detectorPromise ??= createDetector();
    const detector = await detectorPromise;
    if (ticket !== loadNumber) return null;
    // Bound the size of the texture sent to the detector, keeping its aspect ratio.
    const sample = document.createElement("canvas");
    const scale = Math.min(1, 1280 / Math.max(photo.width, photo.height));
    sample.width = Math.round(photo.width * scale);
    sample.height = Math.round(photo.height * scale);
    const context = sample.getContext("2d");
    context.fillStyle = "white";
    context.fillRect(0, 0, sample.width, sample.height);
    context.drawImage(photo, 0, 0, sample.width, sample.height);
    const face = detector.detect(sample).faceLandmarks[0];
    if (!face) return null;

    // Use the four corners and lid midpoints to fit a tilted mask for each eye.
    function eye(left, right, top, bottom, upper, lower) {
      const a = face[left], b = face[right], u = face[top], v = face[bottom];
      const dx = (b.x - a.x) * sample.width, dy = (b.y - a.y) * sample.height;
      const width = Math.hypot(dx, dy);
      const gap = Math.hypot((u.x - v.x) * sample.width, (u.y - v.y) * sample.height);
      return {
        x: (a.x + b.x + u.x + v.x) / 4,
        y: (u.y + v.y) / 2,
        w: width * 1.17 / sample.width,
        h: clamp(gap * 1.48, width * .39, width * .67) / sample.height,
        angle: Math.atan2(dy, dx),
        upper: upper.map(i => [face[i].x,face[i].y]),
        lower: lower.map(i => [face[i].x,face[i].y])
      };
    }
    const pair = [
      eye(33,133,159,145,[33,246,161,160,159,158,157,173,133],[33,7,163,144,145,153,154,155,133]),
      eye(362,263,386,374,[362,398,384,385,386,387,388,466,263],[362,382,381,380,374,373,390,249,263])
    ];
    if (!pair.every(e => e.x > 0 && e.x < 1 && e.y > 0 && e.y < 1 && e.w > 0)) return null;
    const roll = Math.atan2((pair[1].y - pair[0].y) * sample.height,
                            (pair[1].x - pair[0].x) * sample.width);
    for (const e of pair) e.angle = roll + .38 * (e.angle - roll);
    // Exclude the detected face from the wind field, even in an off-centre photo.
    const xs = face.map(p => p.x), ys = face.map(p => p.y);
    const left = Math.min(...xs), right = Math.max(...xs);
    const top = Math.min(...ys), bottom = Math.max(...ys);
    return {
      eyes: pair,
      face: { x: (left + right) / 2, y: (top + bottom) / 2,
              w: (right - left) * .53, h: (bottom - top) * .54 }
    };
  }

  // ---------- Loading photos ----------
  function load(src, newSettings) {
    if (exporting) return;
    loading = true;
    const img = new Image();
    const ticket = ++loadNumber;
    const release = () => { if (src.startsWith("blob:")) URL.revokeObjectURL(src); };
    img.onerror = () => {
      release();
      if (ticket === loadNumber) { loading = false; reportError(); }
    };
    img.onload = async () => {
      release();
      if (ticket !== loadNumber) return;
      if (!img.width || !img.height || img.width / img.height > 6 || img.height / img.width > 6) {
        loading = false;
        reportError("Choose a less narrow image or crop it closer to the face.");
        return;
      }
      showToast("Finding eyes…");
      let detected = null, failed = false;
      try {
        detected = await detectEyes(img, ticket);
      } catch (error) {
        detectorPromise = null;
        failed = true;
        console.warn("Local eye detector unavailable", error);
      }
      if (ticket !== loadNumber) return;
      showToast("");
      loading = false;
      composeLandscape(img, { wind: { x: 1, y: -.2 }, ...newSettings, ...detected });
      build();
      restart();
      welcome.hidden = true;
      controls.hidden = false;
      if (!cells.length) reportError("No visible detail found. Try a photo with more contrast.");
      else if (failed && !eyes.length) reportError("Eye detection unavailable. Open the app on localhost in a WebGL-enabled browser.");
      else if (!eyes.length) reportError("Couldn’t find both eyes. Try a clearer, front-facing photo.");
    };
    img.src = src;
  }

  // ---------- Choosing a photo in the browser ----------
  // Nothing is uploaded anywhere: the photo is read and drawn right here on your computer.
  let loadNumber = 0, toastTimer;
  const byId = (id) => document.getElementById(id);
  const welcome = byId("welcome");
  const controls = byId("controls");
  const drop = byId("drop");
  const motionButton = byId("motion");
  const toast = document.getElementById("toast");
  const showToast = (html, duration) => {
    clearTimeout(toastTimer);
    toast.innerHTML = html;
    toast.hidden = !html;
    if (duration) toastTimer = setTimeout(() => showToast(""), duration);
  };
  function reportError(message = "Couldn’t open that file. Try a JPG, PNG or WebP photo.") {
    showToast(message, 5500);
  }

  function loadFile(file) {
    if (!file || exporting) return;
    if (!file.type.startsWith("image/")) return reportError();
    load(URL.createObjectURL(file));
  }
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (!exporting && e.dataTransfer.types.includes("Files")) drop.hidden = false;
  });
  window.addEventListener("dragleave", (e) => { if (!e.relatedTarget) drop.hidden = true; });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.hidden = true;
    loadFile(e.dataTransfer.files[0]);
  });
  const picker = byId("picker");
  byId("choose").onclick = byId("change").onclick = () => picker.click();
  picker.onchange = () => { loadFile(picker.files[0]); picker.value = ""; };

  // ---------- Interaction ----------
  const setMouse = event => {
    const rect = canvas.getBoundingClientRect();
    const x = (event.clientX - rect.left) * stage.w / rect.width;
    const y = (event.clientY - rect.top) * stage.h / rect.height;
    if (!mouse.active && mouse.presence < 0.05) { mouse.sx = x; mouse.sy = y; }  // no swoop in from far away
    mouse.x = x; mouse.y = y; mouse.active = true;
  };
  canvas.addEventListener("pointermove", setMouse);
  canvas.addEventListener("pointerleave", () => { mouse.active = false; });
  document.addEventListener("pointerleave", () => { mouse.active = false; });
  window.addEventListener("blur", () => { mouse.active = false; });
  canvas.addEventListener("pointerdown", (e) => {
    if (exporting || pausedAt !== null) return;
    setMouse(e);
    ripples.push({ x: mouse.x, y: mouse.y, t: (performance.now() - startTime) / 1000 });
  });
  function setPaused(paused) {
    if (pausedAt !== null) startTime += performance.now() - pausedAt;
    pausedAt = paused ? performance.now() : null;
    revealControls();
    motionButton.querySelector("use").setAttribute("href", paused ? "#play" : "#pause");
    motionButton.setAttribute("aria-label", paused ? "Play animation" : "Pause animation");
  }
  function restart() {
    setPaused(false);
    ripples.length = 0;
    gaze.x = gaze.y = mouse.presence = 0;
    const skipIntro = RETURN_END + .1;
    startTime = performance.now() - (reduceMotion ? skipIntro * 1000 : 0);
  }
  async function downloadVideo() {
    if (exporting || !image) return;
    if (loading) return showToast("Please wait for the photo to load.", 2500);
    if (!cells.length) return reportError("Choose a photo with more detail.");
    const job = new AbortController();
    exporting = job;
    revealControls();
    const started = performance.now();
    const savedGaze = { ...gaze };
    const savedRipples = ripples.splice(0);
    const progress = byId("progress");
    const update = fraction => {
      progress.value = Math.round(fraction * 100);
      byId("percent").textContent = progress.value + "%";
    };
    showToast("");
    update(0);
    byId("exporting").hidden = false;
    controls.classList.add("busy");
    gaze.x = gaze.y = mouse.presence = 0;
    try {
      const { makeVideo } = await import("./video-export.js");
      const blob = await makeVideo(stage, render, update, job.signal);
      job.signal.throwIfAborted();
      if (!blob.size) throw new Error("Empty video");
      const link = document.createElement("a");
      const extension = blob.type === "video/mp4" ? "mp4" : "webm";
      link.download = "animated-ascii-portrait." + extension;
      link.href = URL.createObjectURL(blob);
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      showToast(extension.toUpperCase() + " video ready. Check your downloads.", 4000);
    } catch (error) {
      if (job.signal.aborted) showToast("Video export cancelled.", 2500);
      else {
        console.error("Video export failed", error);
        reportError("Couldn’t export the video. Try opening localhost in Chrome or Edge.");
      }
    } finally {
      exporting = null;
      revealControls();
      controls.classList.remove("busy");
      byId("exporting").hidden = true;
      Object.assign(gaze, savedGaze);
      ripples.push(...savedRipples);
      if (pausedAt === null) startTime += performance.now() - started;
      byId("video").focus();
    }
  }
  byId("video").onclick = downloadVideo;
  byId("cancel").onclick = () => exporting?.abort();
  const fullscreen = byId("fullscreen");
  let hideTimer;
  function revealControls() {
    clearTimeout(hideTimer);
    document.body.classList.remove("immersive");
    if (document.fullscreenElement && !exporting && pausedAt === null) {
      hideTimer = setTimeout(() => document.body.classList.add("immersive"), 1900);
    }
  }
  async function toggleFullscreen() {
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {
      showToast("Fullscreen is unavailable here. Try F11 in your browser.", 4500);
    }
  }
  document.addEventListener("fullscreenchange", () => {
    const active = !!document.fullscreenElement;
    fullscreen.setAttribute("aria-label", active ? "Exit fullscreen" : "Fullscreen");
    fullscreen.title = active ? "Exit fullscreen (Esc)" : "Fullscreen (F)";
    revealControls();
  });
  window.addEventListener("pointermove", revealControls);
  window.addEventListener("pointerdown", revealControls);
  window.addEventListener("keydown", revealControls);
  fullscreen.onclick = toggleFullscreen;
  const actions = {
    f: toggleFullscreen,
    v: downloadVideo,
    p: () => setPaused(pausedAt === null),
    t: () => {
      theme = theme === "dark" ? "paper" : "dark";
      localStorage.setItem("ascii-theme", theme);
      applyTheme();
      redraw = true;
    },
    s: () => {
      const a = document.createElement("a");
      a.download = "animated-ascii-portrait.png";
      a.href = canvas.toDataURL("image/png");
      a.click();
    },
    r: restart,
  };

  motionButton.onclick = actions.p;
  byId("replay").onclick = actions.r;
  byId("theme").onclick = actions.t;
  byId("save").onclick = actions.s;
  window.addEventListener("keydown", (e) => {
    if (!image || e.ctrlKey || e.metaKey || e.altKey || e.repeat) return;
    const key = e.key.toLowerCase();
    if (exporting) { if (key === "escape") exporting.abort(); return; }
    if (Object.hasOwn(actions, key)) actions[key]();
  });

  // Warm up during photo selection. Retry on demand if initialization fails.
  if (location.protocol !== "file:") {
    detectorPromise = createDetector();
    detectorPromise.catch(() => { detectorPromise = null; });
  }
  if (window.PORTRAIT_SRC) load(window.PORTRAIT_SRC, window.PORTRAIT_SETTINGS);
  requestAnimationFrame(frame);
})();

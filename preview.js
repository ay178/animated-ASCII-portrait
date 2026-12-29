// Rasterize a continuous 3D knot into a shallow grid of shaded characters.
(() => {
  const canvas = document.getElementById("preview");
  const ctx = canvas.getContext("2d");
  const button = document.getElementById("previewMotion");
  const welcome = document.getElementById("welcome");
  const ramp = ".,:;~+*!=x%#8@";
  const palette = ["#37236a","#53329c","#744acc","#8c60ea","#a177fc",
    "#b090ff","#c2a7ff","#d7beff","#e0cbff","#f2e7ff","#fffaff"];
  let playing = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  let width, height, scale, cols, rows, depth, shades;
  let time = 0, previous = 0, timer;

  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(devicePixelRatio, 2);
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    scale = Math.min(width, height) / 8;
    const fontSize = Math.max(7, scale * .156);
    ctx.font = "bold " + fontSize + "px Consolas, monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    cols = Math.floor(width / (fontSize * .6));
    rows = Math.floor(height / fontSize);
    depth = new Float32Array(cols * rows);
    shades = new Float32Array(cols * rows);
    draw();
  }

  function draw() {
    if (!width || !height) return;
    ctx.clearRect(0, 0, width, height);
    const dx = width / cols, dy = height / rows;
    const radius = .78;
    const tilt = .24 * Math.cos(time * .42);
    const turn = .18 + time * .11;
    depth.fill(-Infinity);
    // Sample overlapping spheres along the trefoil. Keep the front surface per glyph.
    for (let i = 0; i < 560; i++) {
      const u = i * Math.PI / 280;
      const x = Math.sin(u) + 2 * Math.sin(2*u);
      const y = Math.cos(u) - 2 * Math.cos(2*u);
      const z = -Math.sin(3*u);
      const v = y * Math.cos(tilt) - z * Math.sin(tilt);
      const cx = (x * Math.cos(turn) - v * Math.sin(turn)) * scale + width / 2;
      const cy = (x * Math.sin(turn) + v * Math.cos(turn)) * scale + height / 2;
      const cz = z * Math.cos(tilt) + y * Math.sin(tilt);
      const first = Math.max(0, Math.floor((cx - radius * scale) / dx));
      const last = Math.min(cols, Math.ceil((cx + radius * scale) / dx));
      for (let r = Math.max(0, Math.floor((cy - radius * scale) / dy));
           r < rows && r * dy < cy + radius * scale; r++) {
        const ny = ((r + .5) * dy - cy) / (scale * radius);
        for (let c = first; c < last; c++) {
          const nx = ((c + .5) * dx - cx) / (scale * radius);
          const nz2 = 1 - nx*nx - ny*ny;
          if (nz2 <= 0) continue;
          const nz = Math.sqrt(nz2), heightZ = cz + radius * nz;
          const id = r * cols + c;
          if (heightZ <= depth[id]) continue;
          depth[id] = heightZ;
          const light = -.48*nx - .69*ny + .54*nz;
          shades[id] = .16 + .12*heightZ + .59*Math.max(0, light) + .3*(1-nz)**3;
        }
      }
    }
    for (let j = 0; j < depth.length; j++) {
      if (depth[j] === -Infinity) continue;
      const value = Math.max(0, Math.min(.999, shades[j]));
      ctx.fillStyle = palette[Math.floor(value * palette.length)];
      const glyph = Math.floor(value * (ramp.length - 1) + .5);
      ctx.fillText(ramp[glyph], (j % cols + .5) * dx, (Math.floor(j / cols) + .5) * dy);
    }
  }

  function tick(now) {
    if (!playing || welcome.hidden) return;
    if (now - previous > 48) {
      time += Math.min(.1, (now - previous) / 1000);
      previous = now;
      draw();
    }
    timer = requestAnimationFrame(tick);
  }
  function update() {
    cancelAnimationFrame(timer);
    button.setAttribute("aria-label", playing ? "Pause preview" : "Play preview");
    button.querySelector("use").setAttribute("href", playing ? "#pause" : "#play");
    if (playing) timer = requestAnimationFrame(tick);
  }
  button.onclick = () => { playing = !playing; update(); };
  new ResizeObserver(resize).observe(canvas);
  update();
})();

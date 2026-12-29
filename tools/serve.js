// Run with node tools/serve.js. Only the browser assets are served.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const assets = new Map([
  ["/index.html", "text/html"],
  ["/style.css", "text/css"],
  ["/portrait.js", "text/javascript"],
  ["/my-portrait.js", "text/javascript"],
  ["/preview.js", "text/javascript"],
  ["/animated-ascii.js", "text/javascript"],
  ["/video-export.js", "text/javascript"],
  ["/vendor/mediabunny/mediabunny.min.mjs", "text/javascript"],
  ["/vendor/mediapipe/vision_bundle.mjs", "text/javascript"],
  ["/vendor/mediapipe/face_landmarker.task", "application/octet-stream"],
  ["/vendor/mediapipe/vision_wasm_internal.js", "text/javascript"],
  ["/vendor/mediapipe/vision_wasm_internal.wasm", "application/wasm"],
  ["/vendor/mediapipe/vision_wasm_nosimd_internal.js", "text/javascript"],
  ["/vendor/mediapipe/vision_wasm_nosimd_internal.wasm", "application/wasm"],
]);
const port = Number(process.argv[2] || 5173);
const server = http.createServer((req, res) => {
  const route = req.url.split("?")[0];
  const file = route === "/" ? "/index.html" : route;
  if (!assets.has(file) || !["GET", "HEAD"].includes(req.method)) {
    res.writeHead(404).end();
    return;
  }
  res.setHeader("Cache-Control", file.startsWith("/vendor/") ? "private, max-age=86400" : "no-store");
  const type = assets.get(file);
  res.setHeader("Content-Type", type.startsWith("text/") ? type + "; charset=utf-8" : type);
  fs.readFile(path.join(__dirname, "..", file), (err, data) => {
    if (err && err.code === "ENOENT" && file === "/my-portrait.js") {
      res.writeHead(200).end(""); // Optional local settings.
    } else if (err) {
      res.writeHead(404).end();
    } else {
      res.end(data);
    }
  });
});
server.listen(port, "127.0.0.1", () => console.log("Open http://localhost:" + port));

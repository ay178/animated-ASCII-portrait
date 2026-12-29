// Only the browser assets below are public. Never include an embedded photo.
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");
const out = path.join(root, "dist");
const assets = [
  "style.css", "portrait.js", "animated-ascii.js", "preview.js", "video-export.js", "LICENSE",
  "vendor/mediabunny/mediabunny.min.mjs", "vendor/mediabunny/LICENSE",
  "vendor/mediapipe/face_landmarker.task", "vendor/mediapipe/vision_bundle.mjs",
  "vendor/mediapipe/vision_wasm_internal.js", "vendor/mediapipe/vision_wasm_internal.wasm",
  "vendor/mediapipe/vision_wasm_nosimd_internal.js", "vendor/mediapipe/vision_wasm_nosimd_internal.wasm",
  "vendor/mediapipe/mediapipe-license.txt"
];
for (const file of assets) {
  const destination = path.join(out, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.copyFileSync(path.join(root, file), destination);
}
const html = fs.readFileSync(path.join(root, "index.html"), "utf8")
  .replace(/^.*<script src="my-portrait\.js".*$/m, "");
fs.writeFileSync(path.join(out, "index.html"), html);
console.log(`Built ${assets.length + 1} static assets in dist.`);

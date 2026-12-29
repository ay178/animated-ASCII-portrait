// Encode the whole timeline locally. The HTML controls never enter this canvas.
import { BufferTarget, CanvasSource, Mp4OutputFormat, WebMOutputFormat,
         Output, canEncodeVideo } from "./vendor/mediabunny/mediabunny.min.mjs";

const FPS = 24;
const DURATION = 18;
const frames = DURATION * FPS;
const yieldToUI = () => new Promise(resolve => setTimeout(resolve, 0));

export async function makeVideo(stage, render, progress, signal) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1920 / Math.max(stage.w, stage.h), Math.sqrt(1920 * 1080 / (stage.w * stage.h)));
  const even = n => Math.max(2, 2 * Math.floor(n * scale / 2));
  canvas.width = even(stage.w);
  canvas.height = even(stage.h);
  const ctx = canvas.getContext("2d", { alpha: false });
  ctx.scale(canvas.width / stage.w, canvas.height / stage.h);
  const options = { width: canvas.width, height: canvas.height, bitrate: 12_000_000 };
  for (const codec of ["avc", "vp9", "vp8"]) {
    signal.throwIfAborted();
    if (!await canEncodeVideo(codec, options)) continue;
    const format = codec === "avc" ? new Mp4OutputFormat() : new WebMOutputFormat();
    const target = new BufferTarget();
    const output = new Output({ format, target });
    const source = new CanvasSource(canvas, { codec, bitrate: options.bitrate, keyFrameInterval: 2 });
    output.addVideoTrack(source, { frameRate: FPS });
    try {
      await output.start();
      for (let i = 0; i < frames; i++) {
        signal.throwIfAborted();
        render(ctx, i / FPS);
        await source.add(i / FPS, 1 / FPS);
        if (i % 3 === 0) {
          progress(i / frames);
          await yieldToUI();
        }
      }
      await output.finalize();
      return new Blob([target.buffer], { type: codec === "avc" ? "video/mp4" : "video/webm" });
    } catch (error) {
      if (output.state === "started") await output.cancel().catch(() => {});
      signal.throwIfAborted();
      console.warn("Could not encode " + codec, error);
    }
  }
  return recordCanvas(canvas, ctx, render, progress, signal);
}

// Older browsers may expose MediaRecorder but no WebCodecs encoder.
async function recordCanvas(canvas, ctx, render, progress, signal) {
  if (!globalThis.MediaRecorder || !canvas.captureStream) throw new Error("Recording unavailable");
  const mimeType = ["video/mp4", "video/webm;codecs=vp9", "video/webm"]
    .find(type => MediaRecorder.isTypeSupported(type));
  if (!mimeType) throw new Error("No supported video format");
  const stream = canvas.captureStream(FPS);
  try {
    const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 12_000_000 });
    const chunks = [];
    let error;
    const stopped = new Promise(resolve => {
      recorder.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
      recorder.onerror = e => { error = e.error || new Error("Recording failed"); };
      recorder.onstop = resolve;
    });
    recorder.start();
    const start = performance.now();
    while (recorder.state === "recording" && !signal.aborted) {
      const t = (performance.now() - start) / 1000;
      if (t >= DURATION) break;
      render(ctx, t);
      progress(t / DURATION);
      await new Promise(resolve => setTimeout(resolve, 1000 / FPS));
    }
    if (recorder.state !== "inactive") recorder.stop();
    await stopped;
    signal.throwIfAborted();
    if (error) throw error;
    return new Blob(chunks, { type: mimeType.split(";")[0] });
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

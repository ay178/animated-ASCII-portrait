# Animated ASCII Portrait

Numbers fly from the edges of the screen and settle into an animated ASCII portrait. Use a photo with open eyes. The animation follows the upper and lower eyelid contours and moves the photo's own texture as the eyes open. The portrait breathes, blinks and follows your cursor.

## Run locally

Run `node tools/serve.js` in this directory and visit [localhost](http://localhost:5173) in a modern browser. The detector needs HTTP to load the bundled WebAssembly files. No package installation or external service is required.

1. Choose a photo or drop it on the page. An evenly lit, front-facing photo with a light background works best.
2. The app automatically frames one face in a 16:9 landscape shot. It crops around the face and blends a soft background into any remaining space. Once the full portrait appears, the camera zooms in on both eyes. The eyelids rise over 1.65 seconds, then the camera pulls back. If detection fails, the other effects continue without the close-up. Try a closer crop with both eyes clearly visible.
3. Press **F** for fullscreen. The controls fade when the pointer is still. Move the pointer to show them, click for a ripple or use **Replay** to restart the reveal.

The system's reduced motion preference skips the opening sequence in the preview and softens the background motion.

## Download a video

Choose **Download video** to render the entire 18-second sequence from the beginning in your current theme. Both the video and PNG use a 1920 × 1080 landscape frame regardless of window size. The file contains the portrait animation without sound, controls, or live pointer interactions. The preview pauses during export. Use **Cancel** or Escape to stop.

The browser chooses MP4 when H.264 encoding is supported, otherwise WebM. The frame-by-frame exporter uses 24 fps. Older browsers may record in real time instead. Keep the tab open until the download starts. For a single still image choose **Save PNG**.

Photos selected in the browser stay on your device and are forgotten when you reload the page.

| Control | Action |
| --- | --- |
| P | Pause or resume animation |
| F | Toggle fullscreen |
| R | Replay the reveal and eye opening |
| V | Download the full video |
| T | Switch between dark and paper themes |
| S | Save the current frame as a PNG |

## Optional embedded photo

Run `node tools/embed-photo.js my-photo.jpg` to embed a local photo. Keep the generated `my-portrait.js` private because it contains the photo. Older embedded eye coordinates are used only if automatic detection fails.

## Vercel

Run `node tools/build-static.js` to check the deployment build locally. Vercel runs the same command and publishes the `dist` directory. The public build excludes the optional embedded photo script. Each visitor chooses their own photo in the browser.

## Credits

Video export uses [Mediabunny 1.28.0](https://www.npmjs.com/package/mediabunny/v/1.28.0) under the [Mozilla Public License 2.0](vendor/mediabunny/LICENSE). The unmodified source is included in the linked npm package.

Original project by [@aiwithaarzoo](https://www.instagram.com/aiwithaarzoo/). See the [MIT license](LICENSE).

The local detector uses [MediaPipe Tasks Vision 0.10.22-rc.20250304](https://www.npmjs.com/package/@mediapipe/tasks-vision/v/0.10.22-rc.20250304) and Google's [Face Landmarker float16 v1 model](https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task). The runtime and model are bundled in `vendor/mediapipe`. See the [MediaPipe license](vendor/mediapipe/mediapipe-license.txt).

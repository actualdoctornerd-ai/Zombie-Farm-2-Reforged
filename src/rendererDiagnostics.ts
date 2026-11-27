// Renderer facts for the diagnostics report, plus GPU context-loss capture.
//
// Why: "the whole battle is plain green, during and after, in every browser" is the
// Pixi clear colour with nothing drawn on it. A stalled scene build (see the green-screen
// note in breadcrumbs.ts' history) shows the same colour, but leaves `battle:ready`
// missing from the activity trail. When `battle:ready` IS there, the scene is up and the
// GPU is the suspect: a lost WebGL context, or a device that cannot draw what a raid
// uploads. Neither throws anywhere the error buffer can see, so both are recorded here.
import { crumb } from "./breadcrumbs";
import { recordDiagnostic } from "./diagnostics";

let line = "unknown";
let lost = 0;

/** Describe the canvas's context and start counting context losses. Call once, right
 *  after the Pixi Application is initialised. Never throws. */
export function watchRenderer(
  canvas: HTMLCanvasElement,
  rendererName: string,
  gl: WebGLRenderingContext | WebGL2RenderingContext | null | undefined,
): void {
  try {
    if (gl) {
      const version = typeof WebGL2RenderingContext !== "undefined" &&
        gl instanceof WebGL2RenderingContext ? "webgl2" : "webgl1";
      const info = gl.getExtension("WEBGL_debug_renderer_info");
      const gpu = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "gpu hidden";
      const maxTex = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE));
      line = `${rendererName} ${version}, max texture ${maxTex}, ${gpu.slice(0, 120)}`;
    } else {
      line = rendererName;
    }
  } catch {
    line = rendererName;
  }
  canvas.addEventListener("webglcontextlost", () => {
    lost++;
    crumb("gpu:context-lost", `#${lost}`);
    recordDiagnostic({
      at: Date.now(),
      kind: "error",
      message: `WebGL context lost (#${lost})`,
      where: location.pathname,
    });
  });
  canvas.addEventListener("webglcontextrestored", () => crumb("gpu:context-restored", `#${lost}`));
}

/** The `renderer:` line of the diagnostics report. */
export function rendererLine(): string {
  return lost ? `${line}; context lost ${lost}x this session` : line;
}

// Whether the graph can be drawn at all, known without loading the renderer: sigma 4 needs WebGL 2,
// and the renderer with sigma is loaded only by the views that draw (decision 5.1), so the view
// asks here first and, without WebGL, offers the Library instead (BRIEF.md section 12).

/** There is no WebGL 2 to draw with: the browser has it turned off, or the graphics driver is blocked. */
export class WebGLUnavailable extends Error {
  override name = 'WebGLUnavailable';
}

/** Whether this browser gives WebGL 2. The context asked for is given back at once. */
export function canDraw(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

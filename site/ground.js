// The board's dotted ground, drawn under the camera. Dots keep one size on the screen at any distance, as on the
// board; far away every second row of them fades. Light, ripples and the ribbon's last colours fall on it.
window.A52Ground = function (canvas) {
  'use strict';
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'high-performance' });
  if (!gl) return null;
  const vertex = `#version 300 es
in vec2 p; void main(){ gl_Position = vec4(p, 0., 1.); }`;
  const fragment = `#version 300 es
precision highp float;
uniform vec2 uSize; uniform float uDpr, uAlpha, uWarm, uFall, uGrid;
uniform vec2 uOrigin; uniform mat3 uPlane; uniform vec4 uLight; uniform vec4 uRing[4]; uniform vec3 uTone[3];
out vec4 colour;
float hash(vec2 v){ vec3 q = fract(vec3(v.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float squared(vec2 v){ return dot(v, v); }
void main(){
  vec2 px = vec2(gl_FragCoord.x, uSize.y - gl_FragCoord.y) / uDpr;
  vec3 h = uPlane * vec3(px - uOrigin, 1.);
  vec3 ground = vec3(10., 10., 11.) / 255.;
  float lit = 0.; vec3 tone = vec3(.69, .69, .72);
  if (h.z > 0.) {
    vec2 w = h.xy / h.z;
    vec2 dx = dFdx(w) * uDpr, dy = dFdy(w) * uDpr;
    float area = abs(dx.x * dy.y - dx.y * dy.x);
    // CSS pixels between two dots, across the narrower direction.
    float reach = max(length(vec2(dx.x, dy.x)), length(vec2(dx.y, dy.y)));
    float level = max(0., log2(15. * reach / uGrid)), low = floor(level), part = level - low;
    float g = uGrid * exp2(low);
    vec2 node = floor(w / g + .5), off = w - node * g;
    mat2 back = inverse(mat2(dx, dy));
    float d = length(back * off);
    float seed = hash(node);
    float keep = all(lessThan(abs(mod(node, 2.)), vec2(.5))) ? 1. : 1. - smoothstep(.1, .9, part);
    vec2 at = node * g;
    float light = uLight.w * exp(-squared(at - uLight.xy) / (uLight.z * uLight.z));
    float ring = 0.;
    for (int i = 0; i < 4; i++) if (uRing[i].w > 0.) {
      float from = distance(at, uRing[i].xy) - uRing[i].z;
      ring += uRing[i].w * exp(-from * from / 5200.);
    }
    // The ribbon's last cells: each dot starts as a bright square in its colour and cools into the ground.
    float warm = clamp(uWarm * 1.7 - seed * .7, 0., 1.);
    float r = .82 + .5 * ring + 1.9 * warm + .16 * light;
    float disc = 1. - smoothstep(r - .55, r + .55, d);
    vec2 sq = abs(back * off);
    float square = 1. - smoothstep(r * 1.15 - .4, r * 1.15 + .4, max(sq.x, sq.y));
    lit = mix(disc, square, step(.04, warm));
    float far = smoothstep(26., 7., reach);
    float a = .29 + .5 * light + .8 * ring + .7 * warm;
    vec2 s = px / (uSize / uDpr);
    vec3 band = mix(uTone[0], uTone[1], smoothstep(.25, .62, s.x + .22 * (s.y - .5)));
    band = mix(band, uTone[2], smoothstep(.6, .95, s.x + .22 * (s.y - .5)));
    tone = mix(tone, mix(vec3(1.), band, .82), clamp(warm * 1.3, 0., 1.));
    tone = mix(tone, vec3(1.), clamp(ring, 0., 1.) * .7);
    // At the end the dots sink towards the tide, row after row.
    float gone = smoothstep(-.12, .02, uFall * 1.2 - s.y - .1 * seed);
    float edge = exp(-pow((uFall * 1.2 - s.y - .1 * seed) * 14., 2.)) * step(.001, uFall);
    lit *= keep * far * min(1., a + edge * .8) * (1. - gone);
  }
  vec3 c = mix(ground, tone, clamp(lit, 0., 1.));
  colour = vec4(c, 1.) * uAlpha;
}`;
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(kind);
    gl.shaderSource(shader, source); gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) { console.warn(gl.getShaderInfoLog(shader)); return null; }
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program); gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0); gl.bindAttribLocation(program, 0, 'p'); gl.vertexAttribPointer(gl.getAttribLocation(program, 'p'), 2, gl.FLOAT, false, 0, 0);
  const at = {};
  for (const name of ['uSize', 'uDpr', 'uAlpha', 'uWarm', 'uFall', 'uGrid', 'uOrigin', 'uPlane', 'uLight', 'uRing', 'uTone']) at[name] = gl.getUniformLocation(program, name);
  let dpr = 1;
  return {
    resize(w, h, ratio) { dpr = ratio; canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); },
    draw({ alpha, warm = 0, fall = 0, grid = 24, origin, plane, light, rings, tones }) {
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(at.uSize, canvas.width, canvas.height); gl.uniform1f(at.uDpr, dpr);
      gl.uniform1f(at.uAlpha, alpha); gl.uniform1f(at.uWarm, warm); gl.uniform1f(at.uFall, fall); gl.uniform1f(at.uGrid, grid);
      gl.uniform2f(at.uOrigin, origin[0], origin[1]); gl.uniformMatrix3fv(at.uPlane, false, plane);
      gl.uniform4fv(at.uLight, light); gl.uniform4fv(at.uRing, rings); gl.uniform3fv(at.uTone, tones);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
};
// The inverse of a camera on the ground's plane, for the shader. The camera is the page's: a perspective of 1500 px,
// turned by `rx` and `ry`, at the scale `s` over the point `x`, `y`. The ground lies a little behind the things on it.
Object.assign(window.A52Ground, {
  FLOOR: -150,
  lay: (() => {
    const plane = new Float32Array(9), DEPTH = 1500, rad = Math.PI / 180;
    return ({ x, y, s, rx = 0, ry = 0 }) => {
      const ca = Math.cos(rx * rad), sa = Math.sin(rx * rad), cb = Math.cos(ry * rad), sb = Math.sin(ry * rad);
      const x0 = -s * x, y0 = -s * y, z0 = s * window.A52Ground.FLOOR, x1 = x0 * cb + z0 * sb, z1 = -x0 * sb + z0 * cb;
      const [a, b, c, d, e, f, g, h, i] = [s * cb, 0, x1, s * sb * sa, s * ca, y0 * ca - z1 * sa, s * sb * ca / DEPTH, -s * sa / DEPTH, 1 - (y0 * sa + z1 * ca) / DEPTH];
      const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = 1 / (a * A + b * B + c * C);
      plane.set([A * det, B * det, C * det, (c * h - b * i) * det, (a * i - c * g) * det, (b * g - a * h) * det, (b * f - c * e) * det, (c * d - a * f) * det, (a * e - b * d) * det]);
      return plane;
    };
  })(),
});

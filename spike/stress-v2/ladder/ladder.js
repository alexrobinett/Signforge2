// The capacity ladder: one track at a time adds load in steps until the box cannot hold its refresh rate.
//
//   index.html?track=photo|video|canvas2d|webgl|webgpu|html|hdr [&codec=h264-2160p30] [&settle=4&measure=10] [&steps=1,2,4]
//
// Each step builds its scene, lets it settle (entrances play), then measures for `measure` seconds; verdict.js says
// whether it held. A step that misses is measured once more and judged on both windows pooled. A track stops at its
// first failure, and its score is the last step that held. The HDR track measures every step once and stops at none.
// Frames are counted as the player counts them (packages/player/src/main.ts, the frame monitor): the display's interval
// is the median of the first 120 frames, on the idle page before the track draws, and a frame d ms after the one before
// misses round(d / interval) - 1. Results are in window.__ladder for ladder.py.
const q = new URLSearchParams(location.search);
const TRACK = q.get('track') || 'photo';
const SETTLE = Number(q.get('settle') || 4) * 1000;
const MEASURE = Number(q.get('measure') || 10) * 1000;
const CODEC = q.get('codec') || 'h264-1080p30';
// Measure every step, past the first miss (the score is still the last step held before it): for a display whose
// frame pacing says nothing, such as a Mac's, where the decoders' counts are what is left to read.
const ALL = q.get('all') === '1';
const PHOTOS = ['river-4k', 'snow-4k', 'kitchen-4k', 'ember-4k', 'berries-1080', 'strawberries-1080'];
const CAPTIONS = [
  ['Go further', '2/$5'],
  ['First snow', '$3.49'],
  ['Hot and ready', '$4.49'],
  ['Ember', ''],
  ['Fresh picked', '$3.99'],
  ['Sweet season', '$4.99'],
];
const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const state = (window.__ladder = {
  track: TRACK,
  codec: TRACK === 'video' ? CODEC : undefined,
  state: 'starting',
  step: null,
  results: [],
  score: null,
  info: { ua: navigator.userAgent, screen: `${screen.width}x${screen.height}`, viewport: `${innerWidth}x${innerHeight}`, dpr: devicePixelRatio },
});

// ------------------------------------------------------------------ frames
const frames = { phase: 'warmup', interval: 0, warm: [], last: 0, by: {} };
function monitor(t) {
  if (frames.last) {
    const d = t - frames.last;
    if (!frames.interval) {
      frames.warm.push(d);
      if (frames.warm.length === 120) frames.interval = frames.warm.slice().sort((a, b) => a - b)[60];
    } else {
      const p = (frames.by[frames.phase] ??= { count: 0, dropped: 0, maxMs: 0, stalls: 0, deltas: [] });
      p.count++;
      p.deltas.push(d);
      p.dropped += Math.max(0, Math.round(d / frames.interval) - 1);
      p.maxMs = Math.max(p.maxMs, Math.round(d));
      if (d > 50) p.stalls++;
    }
  }
  frames.last = t;
  requestAnimationFrame(monitor);
}
requestAnimationFrame(monitor);
const pct = (p) => (p ? (100 * p.dropped) / Math.max(1, p.count + p.dropped) : 0);

// -------------------------------------------------------------------- HUD
const UNITS = { photo: 'cards', video: 'videos', canvas2d: 'particles', webgl: 'particles', webgpu: 'particles', html: 'cards', hdr: '' };
const NAMES = {
  photo: 'Photo cards',
  video: 'Video wall',
  canvas2d: 'Particles · Canvas 2D',
  webgl: 'Particles · WebGL2',
  webgpu: 'Particles · WebGPU',
  html: 'HTML in canvas',
  hdr: 'HDR10 video',
};
const short = (n) => (typeof n !== 'number' ? n : n >= 1e6 ? `${n / 1e6}M` : n >= 1e3 ? `${n / 1e3}k` : String(n));
function hud(steps) {
  $('#hud .track').textContent = NAMES[TRACK] + (TRACK === 'video' ? ` · ${CODEC}` : '');
  $('#hud .unit').textContent = UNITS[TRACK];
  $('#hud .steps').innerHTML = steps.map(() => '<i></i>').join('');
  let lastCount = 0,
    lastAt = performance.now();
  setInterval(() => {
    const p = frames.by[frames.phase];
    const now = performance.now();
    const n = p ? p.count : 0;
    $('#hud .fps').textContent = n >= lastCount ? ((1000 * (n - lastCount)) / (now - lastAt)).toFixed(0) : '–';
    lastCount = n;
    lastAt = now;
    $('#hud .drop').textContent = p ? `${pct(p).toFixed(2)}%` : '–';
    $('#hud .worst').textContent = p ? `${p.maxMs} ms` : '–';
    const marks = $('#hud .steps').children;
    state.results.forEach((r, i) => (marks[i].className = r.pass ? 'pass' : 'fail'));
    if (state.state === 'running' && marks[state.results.length]) marks[state.results.length].className = 'now';
  }, 500);
}
const show = (num, phase) => {
  $('#hud .num').textContent = num;
  $('#hud .phase').textContent = phase;
};

// ----------------------------------------------------------------- tracks
// Each returns { steps, label?, info?, enter(step) -> Promise, leave?() } or { unsupported: reason }.
const media = (name) => `media/${name}`;
// A video as a blob, as the player plays one: seeking works whatever the server (player_web.py answers no Range
// requests), and neither the disk nor HTTP is part of what is measured.
// One per file for the page's life: the HDR track plays each clip again at a later step.
const blobs = {};
const blobUrl = (name) => (blobs[name] ??= fetch(media(name)).then(async (r) => URL.createObjectURL(await r.blob())));
// A removed <video> keeps its decoder until it is collected; emptying it frees the decoder now, before the next step.
const unload = (v) => {
  v.pause();
  v.removeAttribute('src');
  v.load();
  v.remove();
};
const loadImg = async (name) => {
  const img = new Image();
  img.src = media(`${name}.jpg`);
  await img.decode();
  return img;
};

const tracks = {};

tracks.photo = async () => {
  const stage = $('#stage');
  const imgs = await Promise.all(PHOTOS.map(loadImg));
  let rng = 7;
  const rand = () => (rng = (rng * 16807) % 2147483647) / 2147483647;
  return {
    steps: [1, 2, 4, 8, 16, 32, 64],
    async enter(n) {
      // Keep the cards already up; add the new ones on a stagger, each at a depth of its own.
      const first = stage.children.length;
      for (let i = first; i < n; i++) {
        const fig = document.createElement('figure');
        fig.className = 'card';
        const k = i % PHOTOS.length;
        fig.append(imgs[k].cloneNode());
        const cap = document.createElement('figcaption');
        cap.innerHTML = `${CAPTIONS[k][0]}${CAPTIONS[k][1] ? `<b>${CAPTIONS[k][1]}</b>` : ''}`;
        fig.append(cap);
        const depth = rand();
        const s = 0.55 + depth * 0.6;
        Object.entries({
          '--x': `${(rand() * 85 - 8).toFixed(1)}vw`,
          '--y': `${(rand() * 80 - 10).toFixed(1)}vh`,
          '--r': `${(rand() * 12 - 6).toFixed(1)}deg`,
          '--s': s.toFixed(2),
          '--dx': `${(rand() * 6 - 3).toFixed(1)}vw`,
          '--dy': `${(rand() * 6 - 3).toFixed(1)}vh`,
          '--o': (0.75 + rand() * 0.25).toFixed(2),
          '--period': `${(5 + rand() * 4).toFixed(1)}s`,
          '--delay': `${((i - first) * 60) % 1800}ms`,
        }).forEach(([k2, v]) => fig.style.setProperty(k2, v));
        fig.style.zIndex = String(Math.round(depth * 100));
        stage.append(fig);
      }
    },
  };
};

tracks.video = async () => {
  // Each reel's codec string (its profile and level, as the file's own avcC or hvcC has it; reels.test.mjs checks the
  // HEVC ones) and bitrate, as scripts/stress-v2-media.sh encodes it.
  const reels = {
    'h264-1080p30': ['avc1.640029', 10e6],
    'h264-1080p60': ['avc1.64002a', 15e6],
    'h264-2160p30': ['avc1.640033', 25e6],
    'h264-2160p60': ['avc1.640034', 40e6],
    'hevc-2160p30': ['hvc1.1.6.L150.90', 15e6],
    'hevc-2160p60': ['hvc1.1.6.L153.90', 25e6],
    'av1-2160p30': ['av01.0.12M.08', 12e6],
    'av1-2160p60': ['av01.0.13M.08', 20e6],
  };
  if (!reels[CODEC]) throw new Error(`no reel ${CODEC}`);
  const [w, h] = CODEC.includes('1080p') ? [1920, 1080] : [3840, 2160];
  const fps = CODEC.endsWith('60') ? 60 : 30;
  const info = await navigator.mediaCapabilities.decodingInfo({
    type: 'file',
    video: { contentType: `video/mp4; codecs="${reels[CODEC][0]}"`, width: w, height: h, bitrate: reels[CODEC][1], framerate: fps },
  });
  const decode = { supported: info.supported, smooth: info.smooth, powerEfficient: info.powerEfficient };
  if (!info.supported) return { unsupported: `${CODEC} cannot be decoded here`, info: { decode } };
  const wall = document.createElement('div');
  wall.id = 'wall';
  document.body.prepend(wall);
  const layouts = { 1: [1, 1], 2: [2, 1], 3: [3, 1], 4: [2, 2], 6: [3, 2], 9: [3, 3] };
  const videos = [];
  const src = await blobUrl(`${CODEC}.mp4`);
  return {
    steps: [1, 2, 3, 4, 6, 9],
    info: { decode },
    video: (n) => ({ streams: n, fps }),
    async enter(n) {
      const [cols, rows] = layouts[n];
      wall.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
      wall.style.gridTemplateRows = `repeat(${rows}, 1fr)`;
      while (videos.length < n) {
        const i = videos.length;
        const tile = document.createElement('div');
        tile.className = 'tile';
        tile.style.setProperty('--delay', `${(i % 4) * 90}ms`);
        const v = document.createElement('video');
        Object.assign(v, { muted: true, loop: true, playsInline: true, preload: 'auto', src });
        tile.append(v);
        wall.append(tile);
        videos.push(v);
        await new Promise((r, j) => {
          v.oncanplay = r;
          v.onerror = () => j(new Error(`${CODEC}: ${v.error?.message || 'error'}`));
        });
        // Each tile from its own point in the 12 s reel, so the wall shows all three scenes.
        v.currentTime = (i * 2.7) % 12;
        await new Promise((r) => {
          v.onseeked = r;
        });
        await v.play();
      }
    },
    // Frames the decoder dropped or never decoded in time, across the tiles, during the measure window.
    quality: () =>
      videos.reduce(
        (a, v) => {
          const p = v.getVideoPlaybackQuality();
          return { decoded: a.decoded + p.totalVideoFrames, dropped: a.dropped + p.droppedVideoFrames };
        },
        { decoded: 0, dropped: 0 },
      ),
  };
};

// A flow field: particles drift along a slowly turning field of sines and leave light trails.
const field = (x, y, t) => Math.sin(x * 0.0021 + t * 0.00011) * 2.1 + Math.cos(y * 0.0017 - t * 0.00007) * 1.7 + Math.sin((x + y) * 0.0009) * 1.3;
const PALETTE = ['#1aa39a', '#58e1d1', '#ff7a59', '#ffb347', '#a78bfa', '#f5f7fb'];

tracks.canvas2d = async () => {
  const c = document.createElement('canvas');
  c.className = 'full';
  document.body.prepend(c);
  const W = (c.width = Math.round(innerWidth * devicePixelRatio));
  const H = (c.height = Math.round(innerHeight * devicePixelRatio));
  const ctx = c.getContext('2d');
  let n = 0;
  let px = new Float32Array(0),
    py = new Float32Array(0);
  const draw = (t) => {
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = 'rgba(7, 11, 24, 0.12)';
    ctx.fillRect(0, 0, W, H);
    ctx.globalCompositeOperation = 'lighter';
    const size = 2 * devicePixelRatio;
    for (let band = 0; band < PALETTE.length; band++) {
      ctx.fillStyle = PALETTE[band];
      ctx.globalAlpha = 0.55;
      for (let i = band; i < n; i += PALETTE.length) {
        const a = field(px[i], py[i], t);
        px[i] += Math.cos(a) * 1.6 * devicePixelRatio;
        py[i] += Math.sin(a) * 1.6 * devicePixelRatio;
        if (px[i] < 0 || px[i] > W || py[i] < 0 || py[i] > H) {
          px[i] = Math.random() * W;
          py[i] = Math.random() * H;
        }
        ctx.fillRect(px[i], py[i], size, size);
      }
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  return {
    steps: [1000, 2000, 5000, 10000, 25000, 50000],
    async enter(next) {
      const ox = px,
        oy = py;
      px = new Float32Array(next);
      py = new Float32Array(next);
      px.set(ox);
      py.set(oy);
      for (let i = n; i < next; i++) {
        px[i] = Math.random() * W;
        py[i] = Math.random() * H;
      }
      n = next;
    },
  };
};

// Additive particles wash out to white as they multiply: each is dimmer the more there are, so the field keeps its colour.
const gain = (n) => 0.6 * Math.min(1, Math.sqrt(25_000 / Math.max(1, n)));

tracks.webgl = async () => {
  const c = document.createElement('canvas');
  c.className = 'full';
  document.body.prepend(c);
  c.width = Math.round(innerWidth * devicePixelRatio);
  c.height = Math.round(innerHeight * devicePixelRatio);
  const gl = c.getContext('webgl2', { antialias: false, alpha: false });
  if (!gl) return { unsupported: 'no WebGL2' };
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  // Every particle's path is a function of its seed and the time, on the GPU: the CPU sends one uniform a frame.
  const vs = `#version 300 es
    in vec2 seed; uniform float t; uniform vec2 res; out vec3 col;
    vec3 pal(float k) { return mix(mix(vec3(0.10,0.64,0.60), vec3(1.0,0.48,0.35), smoothstep(0.3,0.7,k)), vec3(0.65,0.55,0.98), smoothstep(0.75,1.0,k)); }
    void main() {
      float s = seed.x * 6.2831; float r = seed.y;
      vec2 p = vec2(sin(s * 3.0 + t * (0.05 + r * 0.08)) * (0.3 + r * 0.7), cos(s * 2.0 + t * (0.04 + r * 0.06)) * (0.25 + r * 0.6));
      p += 0.08 * vec2(sin(p.y * 7.0 + t * 0.3), cos(p.x * 6.0 - t * 0.25));
      gl_Position = vec4(p * vec2(1.0, res.x / res.y * 0.56), 0.0, 1.0);
      gl_PointSize = 1.5 + 2.5 * r;
      col = pal(fract(seed.x + t * 0.01));
    }`;
  const fs = `#version 300 es
    precision mediump float; in vec3 col; uniform float gain; out vec4 o;
    void main() { float d = length(gl_PointCoord - 0.5); o = vec4(col * (1.0 - smoothstep(0.1, 0.5, d)) * gain, 1.0); }`;
  const prog = gl.createProgram();
  for (const [type, src] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  gl.useProgram(prog);
  const MAX = 1_000_000;
  const seeds = new Float32Array(MAX * 2);
  for (let i = 0; i < seeds.length; i++) seeds[i] = Math.random();
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(prog, 'seed');
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  const uT = gl.getUniformLocation(prog, 't');
  const uGain = gl.getUniformLocation(prog, 'gain');
  gl.uniform2f(gl.getUniformLocation(prog, 'res'), c.width, c.height);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);
  gl.viewport(0, 0, c.width, c.height);
  let n = 0;
  const draw = (t) => {
    gl.clearColor(0.027, 0.043, 0.094, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uT, t / 1000);
    gl.drawArrays(gl.POINTS, 0, n);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  const track = {
    steps: [10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000],
    info: { renderer },
    async enter(next) {
      n = next;
      gl.uniform1f(uGain, gain(n));
    },
  };
  // A lost context draws nothing while the frames keep coming: it fails the step it happens in, and every one after.
  c.addEventListener('webglcontextlost', () => {
    track.lost = 'the WebGL context was lost';
  });
  return track;
};

tracks.webgpu = async () => {
  if (!navigator.gpu) return { unsupported: 'no navigator.gpu' };
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return { unsupported: 'navigator.gpu gave no adapter' };
  const device = await adapter.requestDevice();
  const a = adapter.info || {};
  const info = { adapter: [a.vendor, a.architecture, a.device, a.description].filter(Boolean).join(' ') };
  const c = document.createElement('canvas');
  c.className = 'full';
  document.body.prepend(c);
  c.width = Math.round(innerWidth * devicePixelRatio);
  c.height = Math.round(innerHeight * devicePixelRatio);
  const ctx = c.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });
  const MAX = 1_000_000;
  // Each particle: position and velocity, moved by a compute pass every frame along the same flow field.
  const init = new Float32Array(MAX * 4);
  for (let i = 0; i < MAX; i++) init.set([Math.random() * 2 - 1, Math.random() * 2 - 1, 0, 0], i * 4);
  const particles = device.createBuffer({ size: init.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(particles, 0, init);
  const uniforms = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  // The compute pass moves the particles; the vertex stage may only read them, so each stage declares the buffer its own way.
  const shared = `
    struct P { pos: vec2f, vel: vec2f };
    struct U { t: f32, n: u32, aspect: f32, gain: f32 };
    @group(0) @binding(1) var<uniform> u: U;`;
  const computeCode = `${shared}
    @group(0) @binding(0) var<storage, read_write> ps: array<P>;
    @compute @workgroup_size(64) fn step(@builtin(global_invocation_id) id: vec3u) {
      if (id.x >= u.n) { return; }
      var p = ps[id.x];
      let a = sin(p.pos.x * 3.1 + u.t * 0.11) * 2.1 + cos(p.pos.y * 2.7 - u.t * 0.07) * 1.7 + sin((p.pos.x + p.pos.y) * 1.3) * 1.3;
      p.vel = mix(p.vel, vec2f(cos(a), sin(a)) * 0.002, 0.08);
      p.pos += p.vel;
      if (abs(p.pos.x) > 1.0 || abs(p.pos.y) > 1.0) { p.pos = fract(p.pos * 0.5 + vec2f(f32(id.x % 97u) * 0.37, f32(id.x % 89u) * 0.29)) * 2.0 - 1.0; }
      ps[id.x] = p;
    }`;
  const renderCode = `${shared}
    @group(0) @binding(0) var<storage, read> ps: array<P>;
    struct V { @builtin(position) pos: vec4f, @location(0) col: vec3f, @location(1) uv: vec2f };
    @vertex fn vs(@builtin(vertex_index) vi: u32, @builtin(instance_index) ii: u32) -> V {
      var corners = array(vec2f(-1, -1), vec2f(1, -1), vec2f(-1, 1), vec2f(-1, 1), vec2f(1, -1), vec2f(1, 1));
      let corner = corners[vi];
      let p = ps[ii];
      var o: V;
      o.pos = vec4f(p.pos + corner * vec2f(0.003 / u.aspect, 0.003), 0, 1);
      let k = fract(f32(ii) * 0.618);
      o.col = mix(mix(vec3f(0.10, 0.64, 0.60), vec3f(1.0, 0.48, 0.35), smoothstep(0.3, 0.7, k)), vec3f(0.65, 0.55, 0.98), smoothstep(0.75, 1.0, k));
      o.uv = corner;
      return o;
    }
    @fragment fn fs(v: V) -> @location(0) vec4f { return vec4f(v.col * (1.0 - smoothstep(0.2, 1.0, length(v.uv))) * u.gain, 1); }`;
  // The async forms reject on a shader or pipeline error, so a broken pipeline fails the track instead of drawing nothing.
  const compute = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code: computeCode }), entryPoint: 'step' },
  });
  const module = device.createShaderModule({ code: renderCode });
  const render = await device.createRenderPipelineAsync({
    layout: 'auto',
    vertex: { module, entryPoint: 'vs' },
    fragment: {
      module,
      entryPoint: 'fs',
      targets: [{ format, blend: { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } } }],
    },
  });
  const bind = (pipe) =>
    device.createBindGroup({
      layout: pipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: particles } },
        { binding: 1, resource: { buffer: uniforms } },
      ],
    });
  const cb = bind(compute),
    rb = bind(render);
  let n = 0;
  const draw = (t) => {
    const u = new ArrayBuffer(16);
    new Float32Array(u, 0, 1)[0] = t / 1000;
    new Uint32Array(u, 4, 1)[0] = n;
    new Float32Array(u, 8, 2).set([c.width / c.height, gain(n)]);
    device.queue.writeBuffer(uniforms, 0, u);
    const enc = device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(compute);
    cp.setBindGroup(0, cb);
    cp.dispatchWorkgroups(Math.ceil(n / 64));
    cp.end();
    const rp = enc.beginRenderPass({
      colorAttachments: [{ view: ctx.getCurrentTexture().createView(), clearValue: { r: 0.027, g: 0.043, b: 0.094, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
    });
    rp.setPipeline(render);
    rp.setBindGroup(0, rb);
    rp.draw(6, n);
    rp.end();
    device.queue.submit([enc.finish()]);
    requestAnimationFrame(draw);
  };
  requestAnimationFrame(draw);
  const track = {
    steps: [10_000, 25_000, 50_000, 100_000, 250_000, 500_000, 1_000_000],
    info,
    async enter(next) {
      n = next;
    },
  };
  // As for WebGL: a lost device or a GPU error draws nothing while the frames keep coming.
  device.lost.then((l) => {
    track.lost = `the WebGPU device was lost: ${l.message || l.reason}`;
  });
  device.addEventListener('uncapturederror', (e) => {
    track.lost ??= `WebGPU error: ${e.error.message}`;
  });
  return track;
};

// HTML-in-canvas: real DOM cards (photo, type, price) laid out inside the canvas and drawn into it every frame, each
// with its own transform and alpha. Chromium 157+ ships it (content="drawable"); 147 to 156 have it behind
// --enable-features=CanvasDrawElement with the older attribute, layoutsubtree. Both are set; the method decides.
tracks.html = async () => {
  const c = document.createElement('canvas');
  c.id = 'hic';
  c.setAttribute('content', 'drawable');
  c.setAttribute('layoutsubtree', '');
  document.body.prepend(c);
  const ctx = c.getContext('2d');
  if (typeof ctx.drawElementImage !== 'function') {
    c.remove();
    return { unsupported: 'no HTML-in-canvas (CanvasRenderingContext2D.drawElementImage)' };
  }
  const W = (c.width = Math.round(innerWidth * devicePixelRatio));
  const H = (c.height = Math.round(innerHeight * devicePixelRatio));
  // Card-sized photos (twice the card's width), as a screen gets them: a 4K source redrawn into every card each frame
  // would measure image resampling, not the drawing of DOM.
  const imgs = await Promise.all(
    PHOTOS.map(async (name) => {
      const big = await loadImg(name);
      const small = document.createElement('canvas');
      small.width = 1040;
      small.height = Math.round((1040 * big.naturalHeight) / big.naturalWidth);
      small.getContext('2d').drawImage(big, 0, 0, small.width, small.height);
      const img = new Image();
      img.src = URL.createObjectURL(await new Promise((r) => small.toBlob(r, 'image/jpeg', 0.9)));
      await img.decode();
      return img;
    }),
  );
  const cards = [];
  let rng = 11;
  const rand = () => (rng = (rng * 16807) % 2147483647) / 2147483647;
  const draw = (t) => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#070b18';
    ctx.fillRect(0, 0, W, H);
    for (const k of cards) {
      const age = Math.min(1, (t - k.born) / 900);
      const ease = 1 - (1 - age) ** 4;
      const s = k.s * (0.7 + 0.3 * ease) * (1 + 0.03 * Math.sin((t / 1000) * k.w + k.p));
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.translate(
        k.x + Math.sin((t / 1700) * k.w + k.p) * 30 * devicePixelRatio,
        k.y + (1 - ease) * H * 0.4 + Math.cos((t / 2100) * k.w) * 24 * devicePixelRatio,
      );
      ctx.rotate(k.r * (1 - 2 * ease) + Math.sin(t / 2500 + k.p) * 0.05);
      ctx.scale(s * devicePixelRatio, s * devicePixelRatio);
      ctx.globalAlpha = ease * (0.8 + 0.2 * Math.sin(t / 1300 + k.p));
      ctx.drawElementImage(k.el, -260, -160);
    }
  };
  // The documented loop: draw on each paint event and ask for the next one. Builds without it get requestAnimationFrame.
  if (typeof c.requestPaint === 'function') {
    c.onpaint = () => {
      draw(performance.now());
      c.requestPaint();
    };
    c.requestPaint();
  } else {
    const loop = (t) => {
      draw(t);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }
  return {
    steps: [1, 2, 4, 8, 16, 32, 64],
    info: { api: typeof c.requestPaint === 'function' ? 'paint event' : 'requestAnimationFrame' },
    async enter(n) {
      while (cards.length < n) {
        const i = cards.length;
        const el = document.createElement('article');
        el.setAttribute('drawable', '');
        const k = i % PHOTOS.length;
        el.append(imgs[k].cloneNode());
        el.insertAdjacentHTML(
          'beforeend',
          `<h2>${CAPTIONS[k][0]}</h2><p>Fresh this week, in store now</p>${CAPTIONS[k][1] ? `<span>${CAPTIONS[k][1]}</span>` : ''}`,
        );
        c.append(el);
        cards.push({
          el,
          born: performance.now() + (i % 8) * 80,
          x: rand() * W,
          y: rand() * H,
          r: rand() * 0.2 - 0.1,
          s: 0.45 + rand() * 0.6,
          w: 0.6 + rand(),
          p: rand() * 6.28,
        });
      }
    },
  };
};

// HDR10: a capability probe, then 10-bit PQ video solo and in a continuous crossfade, per codec.
const HDR_CODECS = { hevc: 'hvc1.2.4.L153.B0', av1: 'av01.0.12M.10.0.110.09.16.09.0', vp9: 'vp09.02.51.10.01.09.16.09.00' };
async function hdrProbe() {
  const mq = (m) => matchMedia(m).matches;
  const decode = {};
  for (const [name, codec] of Object.entries(HDR_CODECS)) {
    try {
      const r = await navigator.mediaCapabilities.decodingInfo({
        type: 'file',
        video: {
          contentType: `video/mp4; codecs="${codec}"`,
          width: 3840,
          height: 2160,
          bitrate: 20e6,
          framerate: 30,
          hdrMetadataType: 'smpteSt2086',
          colorGamut: 'rec2020',
          transferFunction: 'pq',
        },
      });
      decode[name] = { supported: r.supported, smooth: r.smooth, powerEfficient: r.powerEfficient };
    } catch (e) {
      decode[name] = { error: String(e) };
    }
  }
  return {
    dynamicRangeHigh: mq('(dynamic-range: high)'),
    videoDynamicRangeHigh: mq('(video-dynamic-range: high)'),
    gamut: mq('(color-gamut: rec2020)') ? 'rec2020' : mq('(color-gamut: p3)') ? 'p3' : 'srgb',
    colorDepth: screen.colorDepth,
    decode,
  };
}

tracks.hdr = async () => {
  const probe = await hdrProbe();
  const box = document.createElement('div');
  box.id = 'hdr';
  box.innerHTML = '<div class="neon">HDR10</div><div class="still"><img alt=""></div>';
  document.body.prepend(box);
  box.querySelector('img').src = media('hdr-ember.avif');
  const steps = Object.keys(HDR_CODECS)
    .filter((k) => probe.decode[k]?.supported)
    .flatMap((k) => [`${k} solo`, `${k} crossfade`]);
  if (!steps.length) return { unsupported: 'no HDR10 decode for HEVC, AV1 or VP9', info: { probe } };
  let videos = [];
  const play = async (name, cls) => {
    const v = document.createElement('video');
    Object.assign(v, { muted: true, loop: true, playsInline: true, src: await blobUrl(name) });
    if (cls) v.className = cls;
    box.insertBefore(v, box.querySelector('.neon'));
    await new Promise((r, j) => {
      v.oncanplay = r;
      v.onerror = () => j(new Error(`${name}: ${v.error?.message || 'error'}`));
    });
    await v.play();
    return v;
  };
  return {
    steps,
    stopOnFail: false,
    info: { probe },
    video: (step) => ({ streams: step.endsWith('crossfade') ? 2 : 1, fps: 30 }),
    async enter(step) {
      const [codec, mode] = step.split(' ');
      videos.forEach(unload);
      videos = [await play(`hdr-ember-${codec}.mp4`)];
      if (mode === 'crossfade') videos.push(await play(`hdr-aurora-${codec}.mp4`, 'top'));
    },
    quality: () =>
      videos.reduce(
        (a, v) => {
          const p = v.getVideoPlaybackQuality();
          return { decoded: a.decoded + p.totalVideoFrames, dropped: a.dropped + p.droppedVideoFrames };
        },
        { decoded: 0, dropped: 0 },
      ),
  };
};

// ------------------------------------------------------------------ the run
async function run() {
  const make = tracks[TRACK];
  if (!make) throw new Error(`no track ${TRACK}`);
  // The display's interval is read before the track exists: a canvas track draws from the moment it is made, and on a
  // box that cannot draw it in one refresh the warm-up would take 33 ms for the display's interval and pass 30 fps.
  // No animation frames means nothing can be measured: a hidden or covered window, or a display that is asleep.
  for (let waited = 0; !frames.interval; waited += 100) {
    if (waited > 15_000) throw new Error('no animation frames for 15 s: the page is hidden, covered or the display is off');
    await sleep(100);
  }
  const t = await make();
  if (t.unsupported) {
    Object.assign(state, { state: 'unsupported', reason: t.unsupported, info: { ...state.info, ...t.info } });
    $('#hud .track').textContent = NAMES[TRACK];
    show('n/a', `Unsupported: ${t.unsupported}. ${navigator.userAgent.match(/Chrom\w+\/[\d.]+/)?.[0] ?? ''}`);
    return;
  }
  Object.assign(state.info, t.info);
  state.options = { settle: SETTLE / 1000, measure: MEASURE / 1000, all: ALL };
  const steps = q.get('steps')
    ? q
        .get('steps')
        .split(',')
        .map((s) => (Number.isNaN(Number(s)) ? s : Number(s)))
    : t.steps;
  state.steps = steps;
  hud(steps);
  state.info.frameIntervalMs = Number(frames.interval.toFixed(3));
  state.state = 'running';
  // One measured window: frames counted as the player counts them, and the decoders' counts over the same time.
  const measure = async (phase) => {
    const q0 = t.quality?.();
    frames.phase = phase;
    await sleep(MEASURE);
    const m = frames.by[phase] ?? { count: 0, dropped: 0, maxMs: 0, stalls: 0, deltas: [] };
    const q1 = t.quality?.();
    return {
      count: m.count,
      dropped: m.dropped,
      maxMs: m.maxMs,
      stalls: m.stalls,
      // A display that changes its refresh rate while this plays (a Mac's ProMotion with video, say) shows here as a
      // median frame far from the interval measured at the start; a kiosk's fixed 60 Hz does not.
      medianMs: m.deltas.length ? Number(m.deltas.sort((a, b) => a - b)[m.deltas.length >> 1].toFixed(2)) : null,
      ...(q0 ? { decoded: q1.decoded - q0.decoded, decoderDropped: q1.dropped - q0.dropped } : {}),
    };
  };
  const judge = (step, windows) => ladderVerdict({ windows, intervalMs: frames.interval, measureMs: MEASURE, video: t.video?.(step), lost: t.lost });
  let missed = false;
  for (const step of steps) {
    state.step = step;
    show(short(step), 'Settling: the new load enters');
    frames.phase = `enter ${step}`;
    await t.enter(step);
    await sleep(SETTLE);
    show(short(step), `Measuring for ${MEASURE / 1000} s`);
    const windows = [await measure(`measure ${step}`)];
    let v = judge(step, windows);
    // A step that misses is measured once more and judged on both windows together, so a one-off hiccup is diluted
    // but a second window never passes a step alone.
    if (!v.pass && t.stopOnFail !== false && !ALL) {
      show(short(step), 'Missed: measuring again to confirm');
      windows.push(await measure(`again ${step}`));
      v = judge(step, windows);
    }
    const e = frames.by[`enter ${step}`] ?? { count: 0, dropped: 0, maxMs: 0 };
    const r = {
      step,
      ...v,
      windows,
      enterDroppedPct: Number(pct(e).toFixed(2)),
      enterWorstMs: e.maxMs,
      // The output as the page sees it at this step: a supervisor that sets the mode back changes it mid-run.
      screen: `${screen.width}x${screen.height}@${devicePixelRatio}`,
      viewport: `${innerWidth}x${innerHeight}`,
      heapMb: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1048576) : null,
    };
    state.results.push(r);
    if (r.pass && !missed) state.score = step;
    missed ||= !r.pass;
    if (missed && t.stopOnFail !== false && !ALL) break;
  }
  frames.phase = 'done';
  state.state = 'done';
  $('#hud').classList.add('done');
  const passed = state.results.filter((r) => r.pass).length;
  show(
    state.score === null ? '0' : short(state.score),
    t.stopOnFail === false || ALL ? `${passed} of ${state.results.length} held` : `Capacity: the last step that held`,
  );
}
run().catch((e) => {
  Object.assign(state, { state: 'error', reason: String(e?.message ?? e) });
  show('!', state.reason);
});

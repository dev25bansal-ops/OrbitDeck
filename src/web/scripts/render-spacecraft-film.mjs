// Offline authoring tool. The website serves the encoded film, not this renderer.
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, resolve, sep } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const three = resolve(root, 'node_modules/three');
const out = resolve(process.argv[2] ?? resolve(root, 'public/brief'));
const mode = process.argv[3] ?? 'full'; // study (5 stills), sample (first 36 frames), full
const width = 960, height = 640, fps = 30, seconds = 9;
if (!['study', 'sample', 'full'].includes(mode)) throw new Error(`Unknown render mode: ${mode}`);

const html = `<!doctype html><meta charset="utf-8"><title>OrbitDeck model film render</title>
<script type="importmap">{"imports":{"three":"/three/build/three.module.min.js"}}</script>
<script type="module">
import * as T from 'three';
import { GLTFLoader } from '/three/examples/jsm/loaders/GLTFLoader.js';
import { RoomEnvironment } from '/three/examples/jsm/environments/RoomEnvironment.js';
const width=${width}, height=${height};
const renderer = new T.WebGLRenderer({ alpha:true, antialias:true });
renderer.setSize(width, height, false);
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.97;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFShadowMap;
const scene = new T.Scene();
const generator = new T.PMREMGenerator(renderer), room = new RoomEnvironment();
scene.environment = generator.fromScene(room, .05).texture;
scene.environmentIntensity = .6;
room.dispose();
generator.dispose();
const model = (await new GLTFLoader().loadAsync('/satellite.glb')).scene;
scene.add(model);
const finishes = {
  MLI_GOLD:[0xc1a886,.48,.65], GOLD_PLATING:[0xb9a78e,.40,.72], MLI_SILVER:[0xc8d6df,.40,.76],
  DISH_MESH:[0xbcc8ce,.53,.62], WHITE_PAINT:[0xd7dce3,.61,.10], SOLAR_CELL:[0x26415f,.48,.34],
  BOOM_ROD_COPPER:[0xb38c74,.38,.66], LED_BEACON_MAT:[0x645347,.5,.1], LENS_GLASS:[0x122438,.15,.66],
};
const painted = new Set();
model.traverse((part) => {
  if (!part.isMesh) return;
  part.castShadow = part.receiveShadow = true;
  for (const material of [part.material].flat()) {
    if (!material || painted.has(material)) continue;
    painted.add(material);
    const finish = finishes[material.name];
    if (finish) {
      material.color.setHex(finish[0]);
      material.roughness = finish[1];
      material.metalness = finish[2];
    }
    material.emissive?.setScalar(0);
    const treatment = {
      SOLAR_CELL: 'vec2 u=(vFilmPos.xy+1.0)*vec2(2.5,6.0); vec2 f=fract(u); vec2 fw=fwidth(u); float gap=max(1.0-smoothstep(.013,.05+fw.x*.38,min(f.x,1.0-f.x)),1.0-smoothstep(.018,.048+fw.y*.38,min(f.y,1.0-f.y))); float tile=fract(sin(dot(floor(u),vec2(30.43,74.25)))*10017.43); diffuseColor.rgb*=.94+tile*.13; diffuseColor.rgb+=vec3(.017,.022,.031)*gap;',
      MLI_GOLD: 'vec3 grain=vFilmPos*vec3(18.0,14.0,16.0); diffuseColor.rgb*=.95+.034*sin(dot(grain,vec3(.69,1.11,1.43)))*sin(dot(grain,vec3(1.28,.83,.52)))+.016*sin(dot(grain,vec3(3.1,3.9,4.7)));',
    }[material.name];
    if (!treatment) continue;
    material.customProgramCacheKey = () => material.name;
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = 'varying vec3 vFilmPos;\\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\\nvFilmPos = position;');
      shader.fragmentShader = 'varying vec3 vFilmPos;\\n' + shader.fragmentShader.replace('#include <color_fragment>', '#include <color_fragment>\\n' + treatment);
    };
  }
});
function light(color, intensity) {
  const source = new T.DirectionalLight(color, intensity);
  scene.add(source);
  return source;
}
const key = light(0xf4eee3, 2.25), fill = light(0xc5d8ed, .48), rim = light(0xe3edff, 1.48);
key.castShadow = true;
key.shadow.mapSize.set(1024,1024);
Object.assign(key.shadow.camera, { left:-4, right:4, top:4, bottom:-4, near:1, far:20 });
key.shadow.normalBias = .008;
key.shadow.bias = -.00012;
key.shadow.intensity = .65;
const camera = new T.PerspectiveCamera(27, width / height, .1, 100);
const frame = document.createElement('canvas');
frame.width = width;
frame.height = height;
const ctx = frame.getContext('2d', { alpha:false });
document.body.append(frame);
const scale = width / 600;
function guides(phase) {
  ctx.save();
  ctx.scale(scale, scale);
  ctx.strokeStyle = '#192a39';
  ctx.lineWidth = .52;
  ctx.beginPath();
  for (let x=42;x<=558;x+=24) { ctx.moveTo(x,32); ctx.lineTo(x,368); }
  for (let y=32;y<=368;y+=24) { ctx.moveTo(42,y); ctx.lineTo(558,y); }
  ctx.stroke();
  const cx=300, cy=202, tilt=-.35;
  function arc(rx, ry, color, from=0, to=2*Math.PI, weight=.6) {
    ctx.strokeStyle=color;
    ctx.lineWidth=weight;
    ctx.beginPath();
    ctx.ellipse(cx,cy,rx,ry,tilt,from,to);
    ctx.stroke();
  }
  arc(251,97,'#324b61');
  arc(214,72,'#203447',-.28,3.32);
  arc(251,97,'#7896b3', phase-.15,phase+.15, .85);
  const ox = cx+251*Math.cos(phase)*Math.cos(tilt)-97*Math.sin(phase)*Math.sin(tilt);
  const oy = cy+251*Math.cos(phase)*Math.sin(tilt)+97*Math.sin(phase)*Math.cos(tilt);
  ctx.fillStyle='#a1b8ce';
  ctx.beginPath(); ctx.arc(ox,oy,1.35,0,Math.PI*2); ctx.fill();
  ctx.strokeStyle='#536d84'; ctx.lineWidth=.75; ctx.beginPath();
  for(const x of [42,558]) for(const y of [33,367]) {
    const sx=x<300?1:-1, sy=y<200?1:-1;
    ctx.moveTo(x,y+10*sy); ctx.lineTo(x,y); ctx.lineTo(x+10*sx,y);
  }
  for(const y of [49,351]) { ctx.moveTo(296,y); ctx.lineTo(304,y); }
  ctx.stroke();
  ctx.restore();
}
const vec = new T.Vector3();
window.renderFrame = (progress) => {
  const cycle = progress * Math.PI * 2;
  const yaw = .62 + .51*Math.sin(cycle) + .05*(1-Math.cos(cycle));
  const tilt = .40 + .11*Math.sin(cycle+.28);
  const radius = 10.92 + .42*(1-Math.cos(cycle));
  camera.position.set(Math.sin(yaw)*Math.cos(tilt),Math.sin(tilt),Math.cos(yaw)*Math.cos(tilt)).multiplyScalar(radius);
  camera.lookAt(0,.03,0);
  camera.rotateZ(.11 - .085*Math.sin(cycle));
  key.position.copy(vec.set(-3-.55*Math.sin(cycle),5,5).applyQuaternion(camera.quaternion));
  fill.position.copy(vec.set(4,-2,3).applyQuaternion(camera.quaternion));
  rim.position.copy(vec.set(0,3,-5).applyQuaternion(camera.quaternion));
  renderer.render(scene,camera);
  ctx.fillStyle='#0c1621';
  ctx.fillRect(0,0,width,height);
  guides(cycle + 1.11);
  ctx.drawImage(renderer.domElement, -19*scale, -15*scale);
  return frame.toDataURL('image/png').split(',')[1];
};
</script>`;

const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html' }).end(html);
  const file = path === '/satellite.glb' ? resolve(root, 'public/models/satellite/satellite.glb') : resolve(three, '.' + path.slice('/three'.length));
  if (path !== '/satellite.glb' && (!path.startsWith('/three/') || !file.startsWith(three + sep) || !file.endsWith('.js'))) return res.writeHead(404).end();
  const source = createReadStream(file);
  source.once('open', () => {
    res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'model/gltf-binary');
    source.pipe(res);
  });
  source.once('error', () => res.writeHead(404).end());
});

function encoder(args) {
  const process = spawn('ffmpeg', ['-hide_banner','-loglevel','error','-y', ...args], { stdio: ['pipe','inherit','inherit'] });
  const finished = new Promise((ok, fail) => {
    process.once('error', fail);
    process.once('close', (exit) => exit === 0 ? ok() : fail(new Error(`ffmpeg exited with ${exit}`)));
    process.stdin.on('error', fail);
  });
  finished.catch(() => undefined); // propagate through the render loop or final await
  return { input: process.stdin, finished, abort: () => process.kill() };
}

await mkdir(out, { recursive:true });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.ORBITDECK_RENDER_CHROMIUM,
    args: ['--enable-unsafe-swiftshader','--use-angle=swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('pageerror', (error) => console.error(error));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => typeof window.renderFrame === 'function');
  const render = async (phase) => Buffer.from(await page.evaluate((value) => window.renderFrame(value), phase), 'base64');
  const still = await render(0);
  if (mode === 'study') {
    for (const [i, phase] of [0, .25, .5, .75, 1].entries()) {
      await writeFile(resolve(out, `film-study-${i}.png`), i === 0 ? still : await render(phase));
    }
    console.log(`Five framing studies written to ${out}`);
  } else {
    const poster = encoder(['-f','image2pipe','-c:v','png','-i','pipe:0','-frames:v','1','-vf','scale=1200:800','-c:v','libwebp','-quality','88',resolve(out, 'spacecraft-orbit.webp')]);
    poster.input.end(still);
    await poster.finished;
    const path = resolve(out, 'spacecraft-orbit.mp4');
    const film = encoder(['-f','image2pipe','-framerate',String(fps),'-c:v','png','-i','pipe:0','-an','-c:v','libx264','-preset','medium','-crf','22','-pix_fmt','yuv420p','-movflags','+faststart','-threads','3',path]);
    try {
      const count = mode === 'sample' ? 36 : fps * seconds;
      for (let i = 0; i < count; i++) {
        const data = i === 0 ? still : await render(i / (fps * seconds));
        if (!film.input.write(data)) await Promise.race([once(film.input, 'drain'), film.finished]);
        if ((i + 1) % 30 === 0 || i + 1 === count) console.log(`${i + 1}/${count} frames`);
      }
      film.input.end();
      await film.finished;
      console.log(path);
    } catch (error) {
      film.abort();
      throw error;
    }
  }
} finally {
  await browser?.close();
  server.close();
}

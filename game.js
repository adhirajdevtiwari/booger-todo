/*  Booger & Todo - a tiny two-player 3D world.
    three.js from a CDN, PeerJS over the public broker. No build step, no keys, no backend. */
import * as THREE from 'three';

/* ------------------------------------------------------------------ helpers */
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const damp = (a, b, l, dt) => lerp(a, b, 1 - Math.exp(-l * dt));
const $ = (s) => document.querySelector(s);
const TAU = Math.PI * 2;

function angLerp(a, b, t) {
  let d = ((b - a + Math.PI) % TAU + TAU) % TAU - Math.PI;
  return a + d * t;
}

const COL = {
  ink: 0x2b1a3d, floorHub: 0xe0a061, floorMuseum: 0x8d7bab,
  wallHub: 0xffeccd, wallMuseum: 0xefe7fb, trim: 0x2b1a3d, gold: 0xd9a441
};

/* ------------------------------------------------------------------ dom */
const dom = {
  canvas: $('#gl'), join: $('#join'), hud: $('#hud'), nameInput: $('#nameInput'),
  pickBooger: $('#pickBooger'), pickTodo: $('#pickTodo'), createBtn: $('#createBtn'),
  joinBtn: $('#joinBtn'), codeInput: $('#codeInput'), joinStatus: $('#joinStatus'),
  roomText: $('#roomText'), dot: $('#dot'), copyBtn: $('#copyBtn'),
  chatLog: $('#chatLog'), chatInput: $('#chatInput'), sendBtn: $('#sendBtn'),
  joy: $('#joy'), knob: $('#knob'), caption: $('#caption'), hint: $('#hint'),
  fatal: $('#fatal'), fatalMsg: $('#fatalMsg')
};

function fatal(msg) {
  dom.fatal.classList.add('on');
  dom.fatalMsg.textContent = msg;
}

/* ------------------------------------------------------------------ room code */
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode = () => Array.from({ length: 4 }, () =>
  CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]).join('');
const PEER_NS = 'boogertodo-v1-';

const qs = new URLSearchParams(location.search);
let linkCode = (qs.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
if (linkCode) dom.codeInput.value = linkCode;

/* ------------------------------------------------------------------ three boot */
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas: dom.canvas, antialias: true, powerPreference: 'high-performance' });
} catch (e) {
  fatal('This browser will not start WebGL, so the little world cannot open. Try Chrome or Safari.');
  throw e;
}
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0xbfe3f4);
scene.fog = new THREE.Fog(0xd8eef9, 40, 74);

const camera = new THREE.PerspectiveCamera(58, 1, 0.1, 200);
camera.position.set(0, 3, 8);

/* lights: warm, flat, cheap (no shadow maps, blob shadows instead) */
scene.add(new THREE.AmbientLight(0xfff3e2, 0.85));
const hemi = new THREE.HemisphereLight(0xfff1dc, 0xc79a76, 1.05);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff6e8, 1.35);
sun.position.set(8, 16, 10);
scene.add(sun);
const hubLamp = new THREE.PointLight(0xffd9a0, 8, 24, 2);
hubLamp.position.set(0, 2.3, 0);
scene.add(hubLamp);
const museumLamp = new THREE.PointLight(0xfff0d6, 7, 28, 2);
museumLamp.position.set(0, 2.9, -21);
scene.add(museumLamp);

/* ------------------------------------------------------------------ world */
const colliders = [];      // {x1,z1,x2,z2} axis aligned
const wallMeshes = [];     // for camera occlusion raycasts
const paintings = [];      // {pos, data}
const clouds = [];
let museumSock = null;

const mat = {
  hubWall: new THREE.MeshStandardMaterial({ color: COL.wallHub, roughness: 0.95 }),
  museumWall: new THREE.MeshStandardMaterial({ color: COL.wallMuseum, roughness: 0.95 }),
  trim: new THREE.MeshStandardMaterial({ color: COL.trim, roughness: 0.8 }),
  wood: new THREE.MeshStandardMaterial({ color: 0xc98b52, roughness: 0.85, flatShading: true }),
  woodDark: new THREE.MeshStandardMaterial({ color: 0x8a5a34, roughness: 0.9, flatShading: true }),
  gold: new THREE.MeshStandardMaterial({ color: COL.gold, roughness: 0.45, metalness: 0.35 }),
  leaf: new THREE.MeshStandardMaterial({ color: 0x59b36b, roughness: 0.9, flatShading: true }),
  pot: new THREE.MeshStandardMaterial({ color: 0xe07a5f, roughness: 0.9 }),
  cream: new THREE.MeshStandardMaterial({ color: 0xfff6e8, roughness: 0.9 }),
  rug: new THREE.MeshStandardMaterial({ color: 0xff9aa2, roughness: 1 }),
  rug2: new THREE.MeshStandardMaterial({ color: 0x8ecae6, roughness: 1 }),
  bulb: new THREE.MeshStandardMaterial({ color: 0xfff3c4, emissive: 0xffe08a, emissiveIntensity: 1.4, roughness: 0.4 })
};

function box(w, h, d, material, x, y, z, parent) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set(x, y, z);
  (parent || scene).add(m);
  return m;
}

/* a wall segment between two XZ points, thickness t */
function wallSeg(ax, az, bx, bz, h, material, { collide = true, solid = true } = {}) {
  const t = 0.4;
  const w = Math.abs(bx - ax) || t;
  const d = Math.abs(bz - az) || t;
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.position.set((ax + bx) / 2, h / 2, (az + bz) / 2);
  scene.add(m);
  wallMeshes.push(m);
  if (collide) {
    colliders.push({
      x1: (ax + bx) / 2 - w / 2 - 0.02, x2: (ax + bx) / 2 + w / 2 + 0.02,
      z1: (az + bz) / 2 - d / 2 - 0.02, z2: (az + bz) / 2 + d / 2 + 0.02
    });
  }
  if (solid) return m;
  return m;
}

function floorPlane(w, d, x, z, material) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), material);
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, 0, z);
  scene.add(m);
  return m;
}

function ceiling(w, d, x, z, y, color) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d),
    new THREE.MeshStandardMaterial({ color, roughness: 1, side: THREE.DoubleSide }));
  m.rotation.x = Math.PI / 2;
  m.position.set(x, y, z);
  scene.add(m);
  return m;
}

/* ---- floors ---- */
floorPlane(17.2, 17.2, 0, 0, new THREE.MeshStandardMaterial({ color: COL.floorHub, roughness: 0.95 }));
floorPlane(3.4, 5.4, 0, -10.5, new THREE.MeshStandardMaterial({ color: 0xd79a63, roughness: 0.95 }));
floorPlane(22.4, 16.4, 0, -21, new THREE.MeshStandardMaterial({ color: COL.floorMuseum, roughness: 0.9 }));

/* ---- hub: 16 x 16, walls at +/-8, door in the north wall ---- */
const HUB = 8, HUBH = 3.2;
wallSeg(-HUB, HUB, HUB, HUB, HUBH, mat.hubWall);            // south
wallSeg(-HUB, -HUB, -HUB, HUB, HUBH, mat.hubWall);          // west
wallSeg(HUB, -HUB, HUB, HUB, HUBH, mat.hubWall);            // east
wallSeg(-HUB, -HUB, -1.7, -HUB, HUBH, mat.hubWall);         // north left
wallSeg(1.7, -HUB, HUB, -HUB, HUBH, mat.hubWall);           // north right
/* doorway lintel over the north door */
box(3.8, 0.5, 0.44, mat.hubWall, 0, 2.95, -HUB);
/* door frame posts */
box(0.3, 2.7, 0.5, mat.trim, -1.85, 1.35, -HUB);
box(0.3, 2.7, 0.5, mat.trim, 1.85, 1.35, -HUB);

/* ---- corridor ---- */
const MUSEUM_Z = -13, MUSEUM_H = 4.2;
wallSeg(-1.7, -HUB, -1.7, MUSEUM_Z, 3.0, mat.hubWall);
wallSeg(1.7, -HUB, 1.7, MUSEUM_Z, 3.0, mat.hubWall);
ceiling(3.4, 5.4, 0, -10.5, 3.0, 0xf2cf9f);

/* ---- museum: 22 x 16, x in [-11,11], z in [-29,-13] ---- */
wallSeg(-11, MUSEUM_Z, -1.7, MUSEUM_Z, MUSEUM_H, mat.museumWall);   // south left
wallSeg(1.7, MUSEUM_Z, 11, MUSEUM_Z, MUSEUM_H, mat.museumWall);     // south right
wallSeg(-11, -29, 11, -29, MUSEUM_H, mat.museumWall);               // north
wallSeg(-11, -29, -11, MUSEUM_Z, MUSEUM_H, mat.museumWall);         // west
wallSeg(11, -29, 11, MUSEUM_Z, MUSEUM_H, mat.museumWall);           // east
ceiling(22.4, 16.4, 0, -21, MUSEUM_H, 0xbdb0d9);
/* door frame into the museum */
box(3.8, 0.55, 0.44, mat.museumWall, 0, MUSEUM_H - 0.27, MUSEUM_Z);
box(0.34, MUSEUM_H, 0.5, mat.gold, -1.9, MUSEUM_H / 2, MUSEUM_Z);
box(0.34, MUSEUM_H, 0.5, mat.gold, 1.9, MUSEUM_H / 2, MUSEUM_Z);
/* chair rail down the long walls */
box(22, 0.12, 0.08, mat.gold, 0, 1.15, -28.9);
box(0.08, 0.12, 16, mat.gold, -10.9, 1.15, -21);
box(0.08, 0.12, 16, mat.gold, 10.9, 1.15, -21);
/* skirting boards for a bit of shape */
box(22, 0.22, 0.1, mat.gold, 0, 0.11, -28.85);
box(0.1, 0.22, 16, mat.gold, -10.85, 0.11, -21);
box(0.1, 0.22, 16, mat.gold, 10.85, 0.11, -21);

/* baseboards in the hub so the walls read at phone size */
box(16, 0.24, 0.12, mat.woodDark, 0, 0.12, HUB - 0.18);
box(0.12, 0.24, 16, mat.woodDark, -HUB + 0.18, 0.12, 0);
box(0.12, 0.24, 16, mat.woodDark, HUB - 0.18, 0.12, 0);
box(6.3, 0.24, 0.12, mat.woodDark, -4.85, 0.12, -HUB + 0.18);
box(6.3, 0.24, 0.12, mat.woodDark, 4.85, 0.12, -HUB + 0.18);
/* doormat in front of the museum door */
box(3.0, 0.05, 1.1, new THREE.MeshStandardMaterial({ color: 0x5ec9a6, roughness: 1 }), 0, 0.03, -7.1);

/* ---- rugs ---- */
const rugHub = new THREE.Mesh(new THREE.CircleGeometry(3.1, 36), mat.rug);
rugHub.rotation.x = -Math.PI / 2; rugHub.position.set(0, 0.015, 0.5); scene.add(rugHub);
const rugHub2 = new THREE.Mesh(new THREE.RingGeometry(3.2, 3.7, 36), mat.rug2);
rugHub2.rotation.x = -Math.PI / 2; rugHub2.position.set(0, 0.012, 0.5); scene.add(rugHub2);
const runner = new THREE.Mesh(new THREE.PlaneGeometry(2.2, 12), new THREE.MeshStandardMaterial({ color: 0xb98cc9, roughness: 1 }));
runner.rotation.x = -Math.PI / 2; runner.position.set(0, 0.02, -21); scene.add(runner);

/* ---- hub furniture ---- */
(function hubStuff() {
  // low table + two cups
  box(2.0, 0.14, 1.1, mat.wood, 0, 0.62, 0.5);
  [[-0.8, 0.1], [0.8, 0.1], [-0.8, 0.9], [0.8, 0.9]].forEach(([x, z]) => box(0.14, 0.6, 0.14, mat.woodDark, x, 0.3, z));
  const cupGeo = new THREE.CylinderGeometry(0.11, 0.09, 0.16, 10);
  [[-0.5, 0.45], [0.45, 0.6]].forEach(([x, z]) => {
    const c = new THREE.Mesh(cupGeo, mat.cream); c.position.set(x, 0.77, z); scene.add(c);
  });
  // bean bags
  const bagGeo = new THREE.SphereGeometry(0.55, 10, 7);
  const bagA = new THREE.Mesh(bagGeo, new THREE.MeshStandardMaterial({ color: 0x8ecae6, roughness: 0.95, flatShading: true }));
  bagA.position.set(-3.4, 0.32, 2.4); bagA.scale.set(1, 0.6, 1); scene.add(bagA);
  const bagB = bagA.clone(); bagB.material = new THREE.MeshStandardMaterial({ color: 0xffd166, roughness: 0.95, flatShading: true });
  bagB.position.set(3.4, 0.32, 2.6); bagB.rotation.y = 1.2; scene.add(bagB);
  // plant
  const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.26, 0.5, 12), mat.pot);
  pot.position.set(-6.4, 0.25, -6.4); scene.add(pot);
  for (let i = 0; i < 5; i++) {
    const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.18, 0.9, 6), mat.leaf);
    const a = (i / 5) * TAU;
    leaf.position.set(-6.4 + Math.cos(a) * 0.14, 0.9, -6.4 + Math.sin(a) * 0.14);
    leaf.rotation.set(Math.cos(a) * 0.35, 0, -Math.sin(a) * 0.35);
    scene.add(leaf);
  }
  // string lights across the ceiling
  const bulbGeo = new THREE.SphereGeometry(0.09, 8, 6);
  for (let i = 0; i < 9; i++) {
    const t = i / 8;
    const b = new THREE.Mesh(bulbGeo, mat.bulb);
    b.position.set(-7 + t * 14, 2.95 - Math.sin(t * Math.PI) * 0.4, -6.6 + Math.sin(t * Math.PI) * 0.4);
    scene.add(b);
  }
  // a big friendly sign over the south wall
  const signTex = new THREE.CanvasTexture(paintCanvas(1024, 256, (g, w, h) => {
    g.fillStyle = '#fff6e8'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#2b1a3d'; g.lineWidth = 14; g.strokeRect(10, 10, w - 20, h - 20);
    g.fillStyle = '#2b1a3d'; g.font = '900 96px ui-rounded, system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('OUR PLACE', w / 2, h / 2 + 4);
  }));
  signTex.colorSpace = THREE.SRGBColorSpace;
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 1.15),
    new THREE.MeshStandardMaterial({ map: signTex, roughness: 0.9 }));
  sign.position.set(0, 2.3, HUB - 0.21); sign.rotation.y = Math.PI; scene.add(sign);
  // a warm ceiling keeps the room cosy instead of a big empty sky
  ceiling(17.2, 17.2, 0, 0, 3.5, 0xfff1d8);
  const beamMat = new THREE.MeshStandardMaterial({ color: 0xd8a26a, roughness: 0.9, flatShading: true });
  [-4.6, 0, 4.6].forEach((z) => box(17, 0.16, 0.26, beamMat, 0, 3.4, z));
})();

/* ---- museum stuff ---- */
(function museumStuff() {
  // bench
  box(3.4, 0.18, 0.7, mat.woodDark, 0, 0.62, -21);
  [[-1.5, 0], [1.5, 0]].forEach(([x]) => box(0.18, 0.6, 0.6, mat.woodDark, x, 0.3, -21));
  // pedestal with a sock
  const ped = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, 1.0, 12), mat.cream);
  ped.position.set(5.4, 0.5, -17.4); scene.add(ped);
  const sock = new THREE.Group();
  const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.5, 8),
    new THREE.MeshStandardMaterial({ color: 0xffb3c1, roughness: 0.95, flatShading: true }));
  leg.position.y = 0.3; sock.add(leg);
  const foot = new THREE.Mesh(new THREE.SphereGeometry(0.16, 8, 6),
    new THREE.MeshStandardMaterial({ color: 0xffb3c1, roughness: 0.95, flatShading: true }));
  foot.scale.set(1.4, 0.8, 1); foot.position.set(0.1, 0.06, 0); sock.add(foot);
  sock.position.set(5.4, 1.0, -17.4); sock.userData.baseY = 1.0;
  scene.add(sock); museumSock = sock;
  // downlights on the ceiling
  const bulbGeo = new THREE.SphereGeometry(0.12, 8, 6);
  [[-6, -17], [6, -17], [-6, -25], [6, -25], [0, -28]].forEach(([x, z]) => {
    const b = new THREE.Mesh(bulbGeo, mat.bulb); b.position.set(x, MUSEUM_H - 0.2, z); scene.add(b);
  });
})();

/* ---- paintings ---- */
function paintCanvas(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d');
  draw(g, w, h);
  return c;
}

const ART = [
  {
    title: 'Boy With Too Many Teeth',
    med: 'Oil on canvas, 1998',
    blurb: 'He was told to smile for the portrait. Nobody told him when to stop.',
    draw(g, w, h) {
      const bg = g.createRadialGradient(w / 2, h / 2, 40, w / 2, h / 2, w * 0.7);
      bg.addColorStop(0, '#ffd9c9'); bg.addColorStop(1, '#c98b7a');
      g.fillStyle = bg; g.fillRect(0, 0, w, h);
      g.fillStyle = '#f2c1a0';
      g.beginPath(); g.ellipse(w / 2, h * 0.5, w * 0.28, h * 0.34, 0, 0, TAU); g.fill();
      g.fillStyle = '#3b2b2b';
      g.beginPath(); g.arc(w * 0.42, h * 0.38, 9, 0, TAU); g.fill();
      g.beginPath(); g.arc(w * 0.58, h * 0.38, 9, 0, TAU); g.fill();
      // the mouth: far too many teeth
      g.fillStyle = '#7a2b2b';
      g.beginPath(); g.ellipse(w / 2, h * 0.62, w * 0.2, h * 0.14, 0, 0, TAU); g.fill();
      g.fillStyle = '#fffdf7';
      for (let row = 0; row < 3; row++) {
        for (let i = 0; i < 8; i++) {
          const tw = w * 0.042, th = h * 0.035;
          const x = w / 2 - w * 0.18 + i * (w * 0.046) + (row % 2) * 4;
          const y = h * 0.545 + row * (h * 0.05);
          g.fillRect(x, y, tw, th);
        }
      }
      g.fillStyle = '#f2c1a0';
      g.fillRect(0, 0, w, h * 0.06);
    }
  },
  {
    title: 'Banana, Alone',
    med: 'Acrylic on board, 2016',
    blurb: 'A meditation on being the last one in the bowl. Critics called it "very yellow".',
    draw(g, w, h) {
      const bg = g.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, '#1c2a52'); bg.addColorStop(1, '#0e1630');
      g.fillStyle = bg; g.fillRect(0, 0, w, h);
      for (let i = 0; i < 40; i++) {
        g.fillStyle = 'rgba(255,255,255,' + (0.1 + Math.random() * 0.5) + ')';
        g.fillRect(Math.random() * w, Math.random() * h * 0.7, 2, 2);
      }
      g.save();
      g.translate(w / 2, h * 0.55); g.rotate(-0.25);
      g.fillStyle = '#ffd93d';
      g.beginPath();
      g.moveTo(-w * 0.24, 0);
      g.quadraticCurveTo(0, -h * 0.3, w * 0.24, 0);
      g.quadraticCurveTo(0, -h * 0.12, -w * 0.24, 0);
      g.fill();
      g.fillStyle = '#c9a227';
      g.beginPath(); g.arc(w * 0.24, 0, 8, 0, TAU); g.fill();
      g.beginPath(); g.arc(-w * 0.24, 0, 6, 0, TAU); g.fill();
      g.restore();
      g.fillStyle = 'rgba(0,0,0,0.35)';
      g.beginPath(); g.ellipse(w / 2, h * 0.78, w * 0.2, 14, 0, 0, TAU); g.fill();
    }
  },
  {
    title: 'The Last Slice',
    med: 'Oil on regret, 2020',
    blurb: 'Painted the morning after. The artist has declined to comment further.',
    draw(g, w, h) {
      const bg = g.createLinearGradient(0, 0, w, h);
      bg.addColorStop(0, '#ffb703'); bg.addColorStop(1, '#e85d04');
      g.fillStyle = bg; g.fillRect(0, 0, w, h);
      g.save(); g.translate(w / 2, h * 0.52);
      g.fillStyle = '#ffd166';
      g.beginPath(); g.moveTo(0, -h * 0.32); g.lineTo(w * 0.22, h * 0.26); g.lineTo(-w * 0.22, h * 0.26); g.closePath(); g.fill();
      g.fillStyle = '#c1121f';
      g.beginPath(); g.arc(0, -h * 0.06, 9, 0, TAU); g.fill();
      g.beginPath(); g.arc(-w * 0.08, h * 0.02, 7, 0, TAU); g.fill();
      g.beginPath(); g.arc(w * 0.07, h * 0.08, 6, 0, TAU); g.fill();
      g.fillStyle = '#3b2b2b';
      g.beginPath(); g.arc(-w * 0.05, -h * 0.12, 5, 0, TAU); g.fill();
      g.beginPath(); g.arc(w * 0.05, -h * 0.12, 5, 0, TAU); g.fill();
      g.strokeStyle = '#3b2b2b'; g.lineWidth = 4;
      g.beginPath(); g.arc(0, -h * 0.02, 0.06 * w, Math.PI * 0.15, Math.PI * 0.85); g.stroke();
      g.fillStyle = '#8ecae6';
      g.beginPath(); g.ellipse(w * 0.07, -h * 0.04, 6, 10, 0, 0, TAU); g.fill();
      g.restore();
    }
  },
  {
    title: 'Duck At The Bus Stop',
    med: 'Gouache on paper, 2014',
    blurb: 'The 47 has not come for eleven years. The duck remains hopeful, and extremely yellow.',
    draw(g, w, h) {
      g.fillStyle = '#bfe3f2'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#8ac926'; g.fillRect(0, h * 0.72, w, h * 0.28);
      g.fillStyle = '#5c677d'; g.fillRect(0, h * 0.7, w, h * 0.03);
      // distant bus
      g.fillStyle = '#e63946'; g.fillRect(w * 0.66, h * 0.58, w * 0.16, h * 0.1);
      g.fillStyle = '#cbd5e1';
      g.fillRect(w * 0.68, h * 0.6, w * 0.035, h * 0.04);
      g.fillRect(w * 0.73, h * 0.6, w * 0.035, h * 0.04);
      g.fillStyle = '#1b1b1b';
      g.beginPath(); g.arc(w * 0.7, h * 0.69, 6, 0, TAU); g.fill();
      g.beginPath(); g.arc(w * 0.79, h * 0.69, 6, 0, TAU); g.fill();
      // bus stop sign
      g.fillStyle = '#adb5bd'; g.fillRect(w * 0.26, h * 0.4, 8, h * 0.34);
      g.fillStyle = '#457b9d'; g.beginPath(); g.arc(w * 0.26 + 4, h * 0.37, 26, 0, TAU); g.fill();
      g.fillStyle = '#fff'; g.font = '900 22px system-ui, sans-serif'; g.textAlign = 'center';
      g.fillText('47', w * 0.26 + 4, h * 0.39);
      // the duck
      g.save(); g.translate(w * 0.44, h * 0.66);
      g.fillStyle = '#ffd93d';
      g.beginPath(); g.ellipse(0, 0, 44, 30, 0, 0, TAU); g.fill();
      g.beginPath(); g.arc(24, -30, 21, 0, TAU); g.fill();
      g.fillStyle = '#f77f00';
      g.beginPath(); g.moveTo(42, -32); g.lineTo(66, -26); g.lineTo(42, -22); g.closePath(); g.fill();
      g.fillStyle = '#1b1b1b';
      g.beginPath(); g.arc(31, -36, 4, 0, TAU); g.fill();
      g.restore();
    }
  },
  {
    title: 'Study In Beige',
    med: 'House paint on beige, 2021',
    blurb: 'The gift shop sells a print for 400 rupees. The print is also beige.',
    draw(g, w, h) {
      g.fillStyle = '#e3d5b8'; g.fillRect(0, 0, w, h);
      g.fillStyle = '#ddd0b1'; g.fillRect(w * 0.18, h * 0.16, w * 0.64, h * 0.68);
      g.strokeStyle = '#cfc1a1'; g.lineWidth = 2;
      g.strokeRect(w * 0.18, h * 0.16, w * 0.64, h * 0.68);
      g.strokeStyle = '#c8b996'; g.lineWidth = 1;
      g.beginPath(); g.moveTo(w * 0.18, h * 0.5); g.lineTo(w * 0.82, h * 0.5); g.stroke();
    }
  }
];

function addPainting(def, x, y, z, rotY, w, h) {
  const g = new THREE.Group();
  const tex = new THREE.CanvasTexture(paintCanvas(720, 540, def.draw));
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  const frame = new THREE.Mesh(new THREE.BoxGeometry(w + 0.22, h + 0.22, 0.12), mat.gold);
  frame.position.z = -0.02;
  g.add(frame);
  const canvasMesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }));
  canvasMesh.position.z = 0.05;
  g.add(canvasMesh);
  // little brass plaque
  const plaque = box(0.9, 0.16, 0.04, mat.gold, 0, -h / 2 - 0.28, 0.06, g);
  plaque.material = new THREE.MeshStandardMaterial({ color: 0xe0b96a, roughness: 0.4, metalness: 0.4 });
  g.position.set(x, y, z);
  g.rotation.y = rotY;
  scene.add(g);
  paintings.push({ group: g, def, pos: new THREE.Vector3(x, y, z), normal: new THREE.Vector3(Math.sin(rotY), 0, Math.cos(rotY)) });
  return g;
}

/* left wall faces +x (rotY = +PI/2), right wall faces -x (rotY = -PI/2), north wall faces +z (rotY = 0) */
addPainting(ART[0], -10.78, 2.35, -16.6, Math.PI / 2, 2.0, 1.5);   // boy with too many teeth
addPainting(ART[4], -10.78, 2.35, -24.4, Math.PI / 2, 2.0, 1.5);   // study in beige
addPainting(ART[1], 10.78, 2.35, -16.6, -Math.PI / 2, 2.0, 1.5);   // banana, alone
addPainting(ART[2], 10.78, 2.35, -24.4, -Math.PI / 2, 2.0, 1.5);   // the last slice
addPainting(ART[3], 0, 2.6, -28.78, 0, 3.0, 2.1);                  // duck at the bus stop, the big one

/* MUSEUM sign over the doorway */
(function signOverDoor() {
  const tex = new THREE.CanvasTexture(paintCanvas(512, 160, (g, w, h) => {
    g.fillStyle = '#2b1a3d'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#d9a441'; g.lineWidth = 8; g.strokeRect(8, 8, w - 16, h - 16);
    g.fillStyle = '#ffd166'; g.font = '900 64px ui-rounded, system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('MUSEUM', w / 2, h / 2 + 2);
  }));
  tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 0.8),
    new THREE.MeshStandardMaterial({ map: tex, roughness: 0.8, emissive: 0x332244, emissiveIntensity: 0.35 }));
  m.position.set(0, 2.35, -7.72);
  scene.add(m);
})();

/* ------------------------------------------------------------------ characters */
const eyeWhite = new THREE.MeshStandardMaterial({ color: 0xfffdf7, roughness: 0.35 });
const eyeDark = new THREE.MeshStandardMaterial({ color: 0x1b1220, roughness: 0.25 });

function addBlobShadow(group, r) {
  const s = new THREE.Mesh(new THREE.CircleGeometry(r, 20),
    new THREE.MeshBasicMaterial({ color: 0x2b1a3d, transparent: true, opacity: 0.16, depthWrite: false }));
  s.rotation.x = -Math.PI / 2;
  s.position.y = 0.02;
  group.add(s);
  return s;
}

function makeLabel(text) {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 128;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  spr.scale.set(1.05, 0.263, 1);
  spr.userData = { canvas: c, tex };
  setLabelText(spr, text);
  return spr;
}

function setLabelText(spr, text) {
  const c = spr.userData.canvas, g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.font = '900 56px ui-rounded, system-ui, -apple-system, sans-serif';
  const label = (text || '').slice(0, 16);
  const w = Math.min(480, g.measureText(label).width + 56);
  const x = (c.width - w) / 2, y = 20, h = 88, r = 34;
  g.fillStyle = 'rgba(43,26,61,0.72)';
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + w - r, y); g.quadraticCurveTo(x + w, y, x + w, y + r);
  g.lineTo(x + w, y + h - r); g.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  g.lineTo(x + r, y + h); g.quadraticCurveTo(x, y + h, x, y + h - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
  g.closePath(); g.fill();
  g.fillStyle = '#fff6e8'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText(label, c.width / 2, y + h / 2 + 2);
  spr.userData.tex.needsUpdate = true;
}

function makeBubble() {
  const c = document.createElement('canvas');
  c.width = 512; c.height = 288;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  spr.scale.set(1.5, 0.85, 1);
  spr.visible = false;
  spr.userData = { canvas: c, tex, until: 0 };
  return spr;
}

function drawBubble(spr, text) {
  const c = spr.userData.canvas, g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  g.font = '700 34px ui-rounded, system-ui, -apple-system, sans-serif';
  const maxW = c.width - 72;
  const words = String(text).slice(0, 160).split(/\s+/);
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? line + ' ' + word : word;
    if (g.measureText(test).width > maxW && line) { lines.push(line); line = word; if (lines.length === 4) break; }
    else line = test;
  }
  if (line && lines.length < 4) lines.push(line);
  if (!lines.length) lines.push('...');
  const lh = 44, padX = 26, padY = 22;
  const bw = Math.min(maxW + padX * 2, Math.max(...lines.map(l => g.measureText(l).width)) + padX * 2);
  const bh = lines.length * lh + padY * 2;
  const x = (c.width - bw) / 2, y = 12;
  g.fillStyle = '#fffdf7';
  g.strokeStyle = 'rgba(43,26,61,0.85)'; g.lineWidth = 6;
  const r = 30;
  g.beginPath();
  g.moveTo(x + r, y); g.lineTo(x + bw - r, y); g.quadraticCurveTo(x + bw, y, x + bw, y + r);
  g.lineTo(x + bw, y + bh - r); g.quadraticCurveTo(x + bw, y + bh, x + bw - r, y + bh);
  g.lineTo(x + bw / 2 + 18, y + bh); g.lineTo(x + bw / 2, y + bh + 26); g.lineTo(x + bw / 2 - 18, y + bh);
  g.lineTo(x + r, y + bh); g.quadraticCurveTo(x, y + bh, x, y + bh - r);
  g.lineTo(x, y + r); g.quadraticCurveTo(x, y, x + r, y);
  g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#2b1a3d'; g.textAlign = 'center'; g.textBaseline = 'top';
  lines.forEach((l, i) => g.fillText(l, c.width / 2, y + padY + i * lh + 2));
  spr.userData.tex.needsUpdate = true;
  spr.visible = true;
  spr.scale.set(1.5, Math.max(0.62, 1.5 * ((bh + 40) / c.height)), 1);
}

function makeBooger() {
  const g = new THREE.Group();
  const green = new THREE.MeshStandardMaterial({ color: 0x7ec850, roughness: 0.6, flatShading: true });
  const greenDark = new THREE.MeshStandardMaterial({ color: 0x63a83c, roughness: 0.65, flatShading: true });

  const body = new THREE.Mesh(new THREE.SphereGeometry(0.52, 12, 9), green);
  body.scale.set(1, 1.16, 0.94);
  body.position.y = 0.66;
  g.add(body);

  [[-0.26, 0.95, -0.28, 0.15], [0.3, 0.72, -0.32, 0.12], [0.1, 1.05, 0.24, 0.1]].forEach(([x, y, z, r]) => {
    const b = new THREE.Mesh(new THREE.SphereGeometry(r, 8, 6), greenDark);
    b.position.set(x, y, z); g.add(b);
  });

  const eyeGroup = new THREE.Group();
  const eL = new THREE.Mesh(new THREE.SphereGeometry(0.125, 10, 8), eyeWhite);
  eL.position.set(-0.17, 0.86, 0.4);
  const eR = new THREE.Mesh(new THREE.SphereGeometry(0.155, 10, 8), eyeWhite);
  eR.position.set(0.19, 0.88, 0.38);
  const pL = new THREE.Mesh(new THREE.SphereGeometry(0.058, 8, 6), eyeDark);
  pL.position.set(0, 0.02, 0.1); eL.add(pL);
  const pR = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), eyeDark);
  pR.position.set(0.01, 0.02, 0.11); eR.add(pR);
  eyeGroup.add(eL, eR);

  const browL = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.03), eyeDark);
  browL.position.set(-0.17, 1.02, 0.42); browL.rotation.z = 0.18;
  const browR = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.03), eyeDark);
  browR.position.set(0.19, 1.03, 0.41); browR.rotation.z = -0.1;
  eyeGroup.add(browL, browR);
  g.add(eyeGroup);

  const mouth = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.032, 6, 12, Math.PI), eyeDark);
  mouth.position.set(0.01, 0.6, 0.44);
  mouth.rotation.set(0, 0, Math.PI);
  g.add(mouth);

  const armL = new THREE.Mesh(new THREE.SphereGeometry(0.15, 8, 6), green);
  armL.scale.set(0.8, 1.5, 0.8); armL.position.set(-0.52, 0.62, 0.02); g.add(armL);
  const armR = armL.clone(); armR.position.x = 0.52; g.add(armR);

  const footL = new THREE.Mesh(new THREE.SphereGeometry(0.17, 8, 6), greenDark);
  footL.scale.set(1.2, 0.5, 1.5); footL.position.set(-0.22, 0.09, 0.1); g.add(footL);
  const footR = footL.clone(); footR.position.x = 0.22; g.add(footR);

  addBlobShadow(g, 0.55);
  const label = makeLabel('Booger'); label.position.y = 1.62; g.add(label);
  const bubble = makeBubble(); bubble.position.y = 2.24; g.add(bubble);

  g.userData = { kind: 'booger', body, eyeGroup, eL, eR, pL, pR, browL, browR, mouth, armL, armR, footL, footR, label, bubble, labelY: 1.62 };
  return g;
}

function makeTodo() {
  const g = new THREE.Group();
  const paper = new THREE.MeshStandardMaterial({ color: 0xfdf6e3, roughness: 0.9, flatShading: true });
  const lineMat = new THREE.MeshStandardMaterial({ color: 0xcfc2a8, roughness: 0.9 });
  const blue = new THREE.MeshStandardMaterial({ color: 0x8ecae6, roughness: 0.6 });

  const body = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.8, 0.26), paper);
  body.position.y = 0.74; g.add(body);

  [-0.2, 0.02, 0.22].forEach((yy) => {
    const l = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.035, 0.02), lineMat);
    l.position.set(0.08, 0.74 + yy, 0.14); g.add(l);
  });
  const cb = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.16, 0.03), blue);
  cb.position.set(-0.18, 0.94, 0.135); g.add(cb);
  const check = new THREE.Group();
  const c1 = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.03, 0.02), eyeDark);
  c1.position.set(-0.03, -0.01, 0.02); c1.rotation.z = -0.9; check.add(c1);
  const c2 = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.03, 0.02), eyeDark);
  c2.position.set(0.06, 0.02, 0.02); c2.rotation.z = 0.65; check.add(c2);
  check.position.set(-0.18, 0.94, 0.16); g.add(check);

  const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.34, 0.24), paper);
  head.position.y = 1.32; g.add(head);
  const eL = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.115, 0.03), eyeDark);
  eL.position.set(-0.12, 1.35, 0.13); g.add(eL);
  const eR = new THREE.Mesh(new THREE.BoxGeometry(0.115, 0.115, 0.03), eyeDark);
  eR.position.set(0.12, 1.35, 0.13); g.add(eR);
  const cheekMat = new THREE.MeshStandardMaterial({ color: 0xffb3c1, roughness: 0.9 });
  const ckL = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 6), cheekMat);
  ckL.scale.set(1.2, 0.8, 0.4); ckL.position.set(-0.19, 1.26, 0.13); g.add(ckL);
  const ckR = ckL.clone(); ckR.position.x = 0.19; g.add(ckR);
  const smile = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.03, 0.02), lineMat);
  smile.position.set(0, 1.24, 0.13); g.add(smile);

  const antenna = new THREE.Group();
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.42, 6), lineMat);
  stem.position.y = 0.21; antenna.add(stem);
  const tip = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6), blue);
  tip.position.y = 0.44; antenna.add(tip);
  antenna.position.set(0.08, 1.49, 0);
  g.add(antenna);

  const armL = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.4, 0.09), paper);
  armL.position.set(-0.37, 0.85, 0.02); g.add(armL);
  const armR = armL.clone(); armR.position.x = 0.37; g.add(armR);

  const legL = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.34, 0.11), paper);
  legL.position.set(-0.15, 0.17, 0); g.add(legL);
  const legR = legL.clone(); legR.position.x = 0.15; g.add(legR);

  addBlobShadow(g, 0.42);
  const label = makeLabel('Todo'); label.position.y = 2.16; g.add(label);
  const bubble = makeBubble(); bubble.position.y = 2.78; g.add(bubble);

  g.userData = { kind: 'todo', body, head, check, antenna, eL, eR, armL, armR, legL, legR, label, bubble, labelY: 2.16 };
  return g;
}

function buildCharacter(kind) { return kind === 'todo' ? makeTodo() : makeBooger(); }

/* ------------------------------------------------------------------ players */
const RADIUS = 0.36;

const me = {
  kind: 'booger', name: 'Booger', group: null, pos: new THREE.Vector3(0, 0, 4.5),
  vel: new THREE.Vector3(), ry: Math.PI, walk: 0, moving: 0
};
const other = {
  present: false, kind: 'todo', name: 'Todo', group: null, pos: new THREE.Vector3(),
  target: new THREE.Vector3(), ry: Math.PI, targetRy: Math.PI, walk: 0, moving: 0
};

function attachSelf() {
  if (me.group) scene.remove(me.group);
  me.group = buildCharacter(me.kind);
  setLabelText(me.group.userData.label, me.name);
  me.group.position.copy(me.pos);
  me.group.rotation.y = me.ry;
  scene.add(me.group);
}

function spawnOther(kind, name) {
  const k = kind === 'booger' ? 'booger' : 'todo';
  const n = (name || 'friend').slice(0, 16);
  if (other.group && other.kind === k && other.name === n) return;
  if (other.group) scene.remove(other.group);
  other.kind = k;
  other.name = n;
  other.group = buildCharacter(other.kind);
  setLabelText(other.group.userData.label, other.name);
  other.target.set(0, 0, 6);
  other.pos.copy(other.target);
  other.group.position.copy(other.pos);
  other.present = true;
  scene.add(other.group);
}

function despawnOther() {
  if (other.group) scene.remove(other.group);
  other.group = null;
  other.present = false;
}

function showBubble(who, text) {
  const g = who.group;
  if (!g) return;
  const b = g.userData.bubble;
  drawBubble(b, text);
  b.userData.until = performance.now() + 7000;
}

/* ------------------------------------------------------------------ collision */
function collide(p, radius) {
  for (const c of colliders) {
    const cx = clamp(p.x, c.x1, c.x2);
    const cz = clamp(p.z, c.z1, c.z2);
    let dx = p.x - cx, dz = p.z - cz;
    const d2 = dx * dx + dz * dz;
    if (d2 >= radius * radius) continue;
    if (d2 > 1e-6) {
      const d = Math.sqrt(d2);
      const push = (radius - d) / d;
      p.x += dx * push; p.z += dz * push;
    } else {
      const l = p.x - c.x1, r = c.x2 - p.x, n = p.z - c.z1, f = c.z2 - p.z;
      const m = Math.min(l, r, n, f);
      if (m === l) p.x = c.x1 - radius;
      else if (m === r) p.x = c.x2 + radius;
      else if (m === n) p.z = c.z1 - radius;
      else p.z = c.z2 + radius;
    }
  }
}

/* ------------------------------------------------------------------ input */
const input = {
  keys: new Set(),
  joy: { active: false, id: null, x: 0, y: 0, cx: 0, cy: 0 },
  look: { active: false, id: null, x: 0, y: 0 }
};

const cam = { yaw: 0, pitch: 0.22, dist: 5.2 };

const isCoarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
dom.hint.textContent = isCoarse
  ? 'left thumb to walk · drag anywhere to look · walk into the museum'
  : 'WASD or arrows to walk · drag the mouse to look · walk into the museum';
setTimeout(() => dom.hint.classList.add('fade'), 9000);

window.addEventListener('keydown', (e) => {
  const tag = (e.target && e.target.tagName) || '';
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
  input.keys.add(e.key.toLowerCase());
});
window.addEventListener('keyup', (e) => input.keys.delete(e.key.toLowerCase()));
window.addEventListener('blur', () => input.keys.clear());

const joyEl = dom.joy, knobEl = dom.knob;
const JOY_R = 46;

function setJoy(x, y) {
  const d = Math.hypot(x, y);
  const k = d > JOY_R ? JOY_R / d : 1;
  knobEl.style.transform = `translate(${x * k}px, ${y * k}px)`;
  input.joy.x = (x * k) / JOY_R;
  input.joy.y = (y * k) / JOY_R;
}

dom.canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' && e.clientX < window.innerWidth * 0.46 && e.clientY > window.innerHeight * 0.42) {
    input.joy.active = true; input.joy.id = e.pointerId;
    input.joy.cx = e.clientX; input.joy.cy = e.clientY;
    joyEl.style.transform = `translate(${e.clientX - 62}px, ${e.clientY - 62}px)`;
    joyEl.classList.add('on');
    setJoy(0, 0);
    dom.canvas.setPointerCapture(e.pointerId);
  } else {
    input.look.active = true; input.look.id = e.pointerId;
    input.look.x = e.clientX; input.look.y = e.clientY;
    dom.canvas.setPointerCapture(e.pointerId);
  }
});

dom.canvas.addEventListener('pointermove', (e) => {
  if (input.joy.active && e.pointerId === input.joy.id) {
    setJoy(e.clientX - input.joy.cx, e.clientY - input.joy.cy);
  } else if (input.look.active && e.pointerId === input.look.id) {
    const dx = e.clientX - input.look.x, dy = e.clientY - input.look.y;
    input.look.x = e.clientX; input.look.y = e.clientY;
    cam.yaw -= dx * 0.0045;
    cam.pitch = clamp(cam.pitch + dy * 0.004, -0.22, 0.95);
  }
});

function endPointer(e) {
  if (input.joy.active && e.pointerId === input.joy.id) {
    input.joy.active = false; input.joy.id = null;
    input.joy.x = 0; input.joy.y = 0;
    joyEl.classList.remove('on');
  }
  if (input.look.active && e.pointerId === input.look.id) {
    input.look.active = false; input.look.id = null;
  }
}
dom.canvas.addEventListener('pointerup', endPointer);
dom.canvas.addEventListener('pointercancel', endPointer);
dom.canvas.addEventListener('contextmenu', (e) => e.preventDefault());

function moveInput() {
  let ix = 0, iy = 0;
  const k = input.keys;
  if (k.has('w') || k.has('arrowup')) iy += 1;
  if (k.has('s') || k.has('arrowdown')) iy -= 1;
  if (k.has('a') || k.has('arrowleft')) ix -= 1;
  if (k.has('d') || k.has('arrowright')) ix += 1;
  if (input.joy.active) { ix += input.joy.x; iy -= input.joy.y; }
  const len = Math.hypot(ix, iy);
  if (len > 1) { ix /= len; iy /= len; }
  return { x: ix, y: iy };
}

/* ------------------------------------------------------------------ networking */
let peer = null, conn = null, isHost = false, joined = false, roomCode = '', syncTimer = 0;
const net = { connected: false };

function setStatus(msg, cls) {
  dom.joinStatus.textContent = msg || '';
  dom.joinStatus.className = 'status' + (cls ? ' ' + cls : '');
}

function setRoomText() {
  const state = net.connected ? 'together' : (isHost ? 'waiting' : 'connecting');
  dom.roomText.innerHTML = 'room <span class="code">' + (roomCode || '----') + '</span> · ' + state;
  dom.dot.classList.toggle('on', net.connected);
}

function send(obj) {
  if (conn && conn.open) { try { conn.send(obj); } catch (e) { /* channel died */ } }
}

function enterGame() {
  if (joined) return;
  joined = true;
  dom.join.classList.add('hidden');
  dom.hud.classList.remove('hidden');
  resize();
}

function startSync() {
  clearInterval(syncTimer);
  syncTimer = setInterval(() => {
    send({ t: 's', p: [+me.pos.x.toFixed(2), 0, +me.pos.z.toFixed(2)], r: +me.ry.toFixed(2), m: me.moving });
  }, 70);
}

function sendHello() { send({ t: 'hello', k: me.kind, n: me.name }); }

function wireConn() {
  conn.on('open', () => {
    net.connected = true;
    sendHello();
    enterGame();
    setRoomText();
    startSync();
    addSystem('you are in. say hi.');
  });
  conn.on('data', onData);
  conn.on('close', () => {
    net.connected = false;
    setRoomText();
    despawnOther();
    addSystem('they left the room.');
  });
  conn.on('error', () => { addSystem('connection hiccup.'); });
}

function onData(d) {
  if (!d || typeof d !== 'object') return;
  if (d.t === 'hello') {
    const theirKind = d.k === 'booger' ? 'booger' : 'todo';
    const wasPresent = other.present;
    if (isHost) {
      /* the host hands out the body it is not wearing, so nobody ends up as twins */
      const guestKind = me.kind === 'booger' ? 'todo' : 'booger';
      spawnOther(guestKind, d.n);
      send({ t: 'you', k: guestKind, hk: me.kind, n: me.name });
    } else {
      spawnOther(theirKind, d.n);
    }
    if (!wasPresent) addSystem(other.name + ' arrived.');
    setRoomText();
  } else if (d.t === 'you') {
    const k = d.k === 'booger' ? 'booger' : 'todo';
    if (me.kind !== k) {
      me.kind = k;
      attachSelf();
      addSystem('you are ' + (k === 'booger' ? 'Booger' : 'Todo') + ' - that body was taken.');
    }
    if (d.hk) spawnOther(d.hk === 'booger' ? 'booger' : 'todo', d.n);
    setRoomText();
  } else if (d.t === 's') {
    if (!other.group) spawnOther(other.kind, other.name);
    if (Array.isArray(d.p)) other.target.set(d.p[0], 0, d.p[2]);
    other.targetRy = typeof d.r === 'number' ? d.r : other.targetRy;
    other.moving = d.m ? 1 : 0;
  } else if (d.t === 'c') {
    const text = String(d.m || '').slice(0, 120);
    if (!text) return;
    addChat(other.name || 'them', text, false);
    if (other.group) showBubble(other, text);
  }
}

function hostGame() {
  if (!window.Peer) { setStatus('could not load the connection library. check your internet and reload.', 'err'); return; }
  isHost = true;
  const tryHost = (code, attempt) => {
    roomCode = code;
    setStatus('opening room ' + code + '…');
    const p = new Peer(PEER_NS + code, { debug: 0 });
    let opened = false;
    p.on('open', () => {
      opened = true;
      peer = p;
      attachSelf();
      enterGame();
      setRoomText();
      try { history.replaceState(null, '', '?room=' + code); } catch (e) { /* file:// */ }
      linkCode = code;
      addSystem('room ' + code + '. send your person the link.');
      p.on('connection', (c) => {
        if (conn && conn.open) { try { c.close(); } catch (e) { } return; }
        conn = c;
        wireConn();
      });
    });
    p.on('disconnected', () => { try { p.reconnect(); } catch (e) { } });
    p.on('error', (err) => {
      const type = (err && err.type) || 'unknown';
      if (type === 'unavailable-id' && attempt < 4 && !opened) {
        try { p.destroy(); } catch (e) { }
        tryHost(makeCode(), attempt + 1);
        return;
      }
      if (type === 'peer-unavailable' || type === 'network' || type === 'server-error') {
        setStatus('the connection server is being difficult (' + type + '). try again in a moment.', 'err');
      }
    });
  };
  tryHost(linkCode || makeCode(), 0);
}

function joinGame(code) {
  if (!window.Peer) { setStatus('could not load the connection library. check your internet and reload.', 'err'); return; }
  if (!/^[A-Z0-9]{4}$/.test(code)) { setStatus('a room code is four letters, like K3M9.', 'err'); return; }
  isHost = false;
  roomCode = code;
  setStatus('knocking on room ' + code + '…');
  const p = new Peer({ debug: 0 });
  peer = p;
  p.on('open', () => {
    conn = p.connect(PEER_NS + code, { reliable: true, serialization: 'json' });
    wireConn();
    setTimeout(() => { if (!net.connected) setStatus('no answer from room ' + code + '. is their page still open?', 'err'); }, 9000);
  });
  p.on('error', (err) => {
    const type = (err && err.type) || 'unknown';
    if (type === 'peer-unavailable') setStatus('no room "' + code + '" is open. check the code, or make your own room.', 'err');
    else setStatus('connection trouble: ' + type + '. try again.', 'err');
  });
  p.on('disconnected', () => { try { p.reconnect(); } catch (e) { } });
}

/* ------------------------------------------------------------------ chat + caption */
function addChat(name, text, mine) {
  const el = document.createElement('div');
  el.className = 'msg' + (mine ? ' mine' : '');
  const b = document.createElement('b');
  b.textContent = mine ? 'you' : name;
  el.appendChild(b);
  el.appendChild(document.createTextNode(text));
  dom.chatLog.appendChild(el);
  while (dom.chatLog.children.length > 6) dom.chatLog.removeChild(dom.chatLog.firstChild);
  setTimeout(() => { el.style.transition = 'opacity .6s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 700); }, 26000);
}

function addSystem(text) {
  const el = document.createElement('div');
  el.className = 'msg';
  el.style.opacity = '0.62';
  el.style.fontStyle = 'italic';
  el.textContent = text;
  dom.chatLog.appendChild(el);
  while (dom.chatLog.children.length > 6) dom.chatLog.removeChild(dom.chatLog.firstChild);
  setTimeout(() => { el.style.transition = 'opacity .6s'; el.style.opacity = '0'; setTimeout(() => el.remove(), 700); }, 7000);
}

function sendChat(text) {
  const m = String(text || '').trim().slice(0, 120);
  if (!m) return;
  addChat(me.name, m, true);
  showBubble(me, m);
  send({ t: 'c', m });
}

dom.sendBtn.addEventListener('click', () => {
  sendChat(dom.chatInput.value);
  dom.chatInput.value = '';
  dom.chatInput.blur();
});
dom.chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    sendChat(dom.chatInput.value);
    dom.chatInput.value = '';
    dom.chatInput.blur();
  }
});

let capCurrent = null;
function updateCaption() {
  let best = null, bestD = 4.0;
  for (const p of paintings) {
    const d = Math.hypot(p.pos.x - me.pos.x, p.pos.z - me.pos.z);
    if (d < bestD) { bestD = d; best = p; }
  }
  if (best !== capCurrent) {
    capCurrent = best;
    if (best) {
      dom.caption.querySelector('h3').textContent = best.def.title;
      dom.caption.querySelector('.med').textContent = best.def.med;
      dom.caption.querySelector('p').textContent = best.def.blurb;
      dom.caption.classList.add('on');
    } else {
      dom.caption.classList.remove('on');
    }
  }
}

/* ------------------------------------------------------------------ camera + loop */
const raycaster = new THREE.Raycaster();
const camTarget = new THREE.Vector3();

function updateCamera(dt) {
  camTarget.set(me.pos.x, 1.15, me.pos.z);
  const dir = new THREE.Vector3(
    Math.sin(cam.yaw) * Math.cos(cam.pitch),
    Math.sin(cam.pitch),
    Math.cos(cam.yaw) * Math.cos(cam.pitch)
  ).normalize();
  let dist = cam.dist;
  raycaster.set(camTarget, dir);
  raycaster.far = dist;
  const hits = raycaster.intersectObjects(wallMeshes, false);
  if (hits.length) dist = Math.max(2.0, hits[0].distance - 0.3);
  const want = camTarget.clone().addScaledVector(dir, dist);
  const roof = me.pos.z < -13.2 ? MUSEUM_H : (me.pos.z > -7.8 ? 3.5 : 3.0);
  want.y = Math.min(roof - 0.3, Math.max(0.85, want.y));
  camera.position.lerp(want, 1 - Math.exp(-16 * dt));
  camera.lookAt(camTarget.x, camTarget.y + 0.18, camTarget.z);
}

function updateMe(dt) {
  const inp = moveInput();
  const fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw);
  const rx = Math.cos(cam.yaw), rz = -Math.sin(cam.yaw);
  const wantX = fx * inp.y + rx * inp.x;
  const wantZ = fz * inp.y + rz * inp.x;
  const mag = Math.hypot(wantX, wantZ);
  const SPEED = 3.6;
  const accel = mag > 0.01 ? 15 : 12;
  me.vel.x = damp(me.vel.x, wantX * SPEED, accel, dt);
  me.vel.z = damp(me.vel.z, wantZ * SPEED, accel, dt);
  me.pos.x += me.vel.x * dt;
  me.pos.z += me.vel.z * dt;
  collide(me.pos, RADIUS);
  const sp = Math.hypot(me.vel.x, me.vel.z);
  me.moving = sp > 0.45 ? 1 : 0;
  if (sp > 0.3) me.ry = angLerp(me.ry, Math.atan2(me.vel.x, me.vel.z), 1 - Math.exp(-13 * dt));
  me.walk += sp * dt * 2.4;
  if (me.group) {
    me.group.position.set(me.pos.x, 0, me.pos.z);
    me.group.rotation.y = me.ry;
    animateBody(me.group, performance.now() / 1000, clamp(sp / SPEED, 0, 1), me.walk);
  }
}

function updateOther(dt) {
  if (!other.group) return;
  other.pos.x = damp(other.pos.x, other.target.x, 14, dt);
  other.pos.z = damp(other.pos.z, other.target.z, 14, dt);
  other.ry = angLerp(other.ry, other.targetRy, 1 - Math.exp(-13 * dt));
  other.walk += (other.moving ? 1 : 0) * dt * 8;
  other.group.position.set(other.pos.x, 0, other.pos.z);
  other.group.rotation.y = other.ry;
  animateBody(other.group, performance.now() / 1000 + 1.9, other.moving ? 0.85 : 0, other.walk);
}

function animateBody(g, t, m, walk) {
  const u = g.userData;
  const now = performance.now();
  if (u.bubble && u.bubble.visible && now > u.bubble.userData.until) u.bubble.visible = false;

  if (u.kind === 'booger') {
    const sq = Math.sin(t * 2.0) * 0.045 * (1 - m) + Math.sin(walk * 2) * 0.07 * m;
    u.body.scale.set(1 - sq * 0.6, 1.16 + sq, 0.94 - sq * 0.6);
    g.position.y = Math.abs(Math.sin(walk * 2)) * 0.05 * m + Math.sin(t * 2.0) * 0.012;
    u.eyeGroup.position.x = Math.sin(t * 0.8) * 0.035;
    u.pL.position.x = Math.sin(t * 0.9) * 0.035;
    u.pR.position.x = Math.sin(t * 1.1 + 1) * 0.03;
    u.browL.position.y = 1.02 + Math.sin(t * 0.6) * 0.015;
    u.armL.position.y = 0.62 + Math.sin(walk * 2 + 0.6) * 0.09 * m + Math.sin(t * 1.5) * 0.02;
    u.armR.position.y = 0.62 + Math.sin(walk * 2 + Math.PI) * 0.09 * m + Math.sin(t * 1.5 + 1) * 0.02;
    u.armL.position.z = 0.02 + Math.sin(walk * 2) * 0.1 * m;
    u.armR.position.z = 0.02 - Math.sin(walk * 2) * 0.1 * m;
    u.footL.position.z = 0.1 + Math.sin(walk * 2) * 0.13 * m;
    u.footR.position.z = 0.1 - Math.sin(walk * 2) * 0.13 * m;
    u.footL.position.y = 0.09 + Math.max(0, Math.sin(walk * 2)) * 0.07 * m;
    u.footR.position.y = 0.09 + Math.max(0, -Math.sin(walk * 2)) * 0.07 * m;
  } else {
    const bob = Math.abs(Math.sin(walk * 2)) * 0.06 * m;
    g.position.y = bob + Math.sin(t * 1.7) * 0.02;
    g.rotation.x = m * 0.09;
    u.body.rotation.z = Math.sin(t * 1.4) * 0.035 * (1 - m);
    u.head.rotation.z = Math.sin(t * 1.1) * 0.06;
    u.head.position.y = 1.32 + Math.sin(t * 1.7 + 0.6) * 0.012;
    const tick = (t * 0.5) % 1;
    const s = tick < 0.16 ? tick / 0.16 : tick < 0.8 ? 1 : 1 - (tick - 0.8) / 0.2;
    u.check.scale.setScalar(0.15 + 0.85 * Math.max(0, s));
    u.antenna.rotation.z = Math.sin(t * 2.2) * 0.14 + m * 0.2;
    u.armL.rotation.x = Math.sin(walk * 2) * 0.7 * m + Math.sin(t * 1.3) * 0.06;
    u.armR.rotation.x = -Math.sin(walk * 2) * 0.7 * m + Math.sin(t * 1.3 + 0.8) * 0.06;
    u.armL.position.z = 0.02 + Math.sin(walk * 2) * 0.16 * m;
    u.armR.position.z = 0.02 - Math.sin(walk * 2) * 0.16 * m;
    u.legL.position.z = Math.sin(walk * 2) * 0.14 * m;
    u.legR.position.z = -Math.sin(walk * 2) * 0.14 * m;
  }
}

let lastT = performance.now();
function frame(now) {
  const dt = Math.min(0.05, Math.max(0.001, (now - lastT) / 1000));
  lastT = now;
  if (joined) {
    updateMe(dt);
    updateOther(dt);
    updateCamera(dt);
    updateCaption();
  }
  for (const c of clouds) c.rotation.y += dt * 0.06;
  if (museumSock) museumSock.rotation.y += dt * 0.5;
  renderer.render(scene, camera);
  requestAnimationFrame(frame);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
window.addEventListener('resize', resize);
window.addEventListener('orientationchange', () => setTimeout(resize, 200));

/* ------------------------------------------------------------------ join screen wiring */
let pickedKind = 'booger';
function pick(kind) {
  pickedKind = kind;
  dom.pickBooger.classList.toggle('on', kind === 'booger');
  dom.pickTodo.classList.toggle('on', kind === 'todo');
  if (!dom.nameInput.value.trim()) dom.nameInput.placeholder = kind === 'booger' ? 'Booger' : 'Todo';
}
dom.pickBooger.addEventListener('click', () => pick('booger'));
dom.pickTodo.addEventListener('click', () => pick('todo'));

dom.codeInput.addEventListener('input', () => {
  dom.codeInput.value = dom.codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
});
dom.codeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); startJoinFromUi(); }
});
dom.nameInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); dom.nameInput.blur(); }
});

function readIdentity() {
  me.kind = pickedKind;
  const typed = dom.nameInput.value.trim().slice(0, 14);
  me.name = typed || (pickedKind === 'booger' ? 'Booger' : 'Todo');
  me.pos.set(0, 0, 4.5);
  me.ry = Math.PI;
  attachSelf();
}

function startJoinFromUi() {
  readIdentity();
  joinGame(dom.codeInput.value.trim().toUpperCase());
}

dom.createBtn.addEventListener('click', () => { readIdentity(); hostGame(); });
dom.joinBtn.addEventListener('click', startJoinFromUi);

dom.copyBtn.addEventListener('click', async () => {
  const url = location.href;
  let ok = false;
  try { await navigator.clipboard.writeText(url); ok = true; } catch (e) { ok = false; }
  if (!ok) {
    const ta = document.createElement('textarea');
    ta.value = url; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
  }
  dom.copyBtn.textContent = ok ? 'copied!' : 'link: ' + url.replace(/^https?:\/\//, '');
  setTimeout(() => { dom.copyBtn.textContent = 'copy link'; }, 2200);
});

/* ------------------------------------------------------------------ test hook */
window.__BT = {
  state() {
    return {
      joined, connected: net.connected, room: roomCode, isHost,
      me: { kind: me.kind, name: me.name, x: +me.pos.x.toFixed(2), z: +me.pos.z.toFixed(2), ry: +me.ry.toFixed(2) },
      other: other.present && other.group
        ? { kind: other.kind, name: other.name, x: +other.pos.x.toFixed(2), z: +other.pos.z.toFixed(2) }
        : null,
      caption: dom.caption.classList.contains('on') ? dom.caption.querySelector('h3').textContent : null,
      chat: Array.from(document.querySelectorAll('#chatLog .msg')).map(n => n.textContent),
      cam: { yaw: +cam.yaw.toFixed(2), pitch: +cam.pitch.toFixed(2) },
      fps: fpsAvg
    };
  },
  chat(text) { sendChat(text); },
  joy(x, y) { input.joy.active = true; input.joy.x = x; input.joy.y = y; },
  joyStop() { input.joy.active = false; input.joy.x = 0; input.joy.y = 0; },
  look(dx, dy) { cam.yaw -= dx * 0.0045; cam.pitch = clamp(cam.pitch + dy * 0.004, -0.22, 0.95); },
  put(x, z) { me.pos.set(x, 0, z); me.vel.set(0, 0, 0); },
  setCam(yaw, pitch) { cam.yaw = yaw; cam.pitch = pitch; },
  face(ry) { me.ry = ry; }
};

/* fps meter (cheap, for diagnostics) */
let fpsAvg = 0, fpsFrames = 0, fpsLast = performance.now();
(function fpsTick() {
  fpsFrames++;
  const now = performance.now();
  if (now - fpsLast > 1000) { fpsAvg = Math.round(fpsFrames * 1000 / (now - fpsLast)); fpsFrames = 0; fpsLast = now; }
  requestAnimationFrame(fpsTick);
})();

/* ------------------------------------------------------------------ go */
resize();
requestAnimationFrame(frame);
if (linkCode) setStatus('room ' + linkCode + ' is in the link. tap join, or make your own room.');

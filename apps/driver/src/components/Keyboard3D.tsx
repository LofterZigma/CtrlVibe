// 配置区中间的 3D 键盘：黑色亚克力 Macropad（参照 macropad-acrylic.html）。
// 3×3 键帽中，后排左键是硬件 Record（录音）键，其余 8 个是可编程键 K1–K8。
// 点击部件可选中；选中的部件用一个圆角框框起来，并从左侧按钮连线过来（框挂在模型坐标里，随模型转动）。
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { drawLcd } from "@shared/lcd";
import { hexToRgb } from "@shared/lights";
import type { LightCmd, ScreenFrame } from "@shared/protocol";
import type { Selection } from "../state";
import { LANG } from "../i18n";

export type PartKey = "keys" | "knob" | "switch" | "lights" | "screen" | "mode" | "record";

export interface KeyboardState {
  selection: Selection;
  /** 选中组合键时，它包含的键位（0 起编号）；否则为 null */
  chordKeys: number[] | null;
  frame: ScreenFrame | null;
  light: LightCmd | null;
  pressed: Set<string>;
  switchPos: number;
  labels: string[];
  recording: boolean;
  dark: boolean;
}

const C = {
  acrylic: 0x15161a,
  plate: 0x1a1c21,
  keycap: 0x2a2f3e,
  keycapSel: 0x47506a,
  screen: 0x23262d,
  metal: 0xc9ccd2,
  knob: 0x202227,
  legend: "#d8dbe4",
  legendDim: "rgba(216,219,228,.55)",
};

/** 选中项对应的部件 */
function targetOf(sel: Selection): { part: PartKey; key?: number } | null {
  switch (sel.kind) {
    case "key":
      return { part: "keys", key: sel.index };
    case "knob":
      return { part: "knob" };
    case "switch":
      return { part: "switch" };
    case "lights":
      return { part: "lights" };
    case "screen":
      return { part: "screen" };
    case "mode":
      return { part: "mode" };
    case "voice":
      return { part: "record" };
    default:
      return null;
  }
}

/** 键帽排布（与参考图一致）：后排 Record/Run/Stop，中排 Apply/Retry/Agent，前排 Model/Diff/Prompt */
interface Slot {
  /** 可编程键编号（0 = K1）；"rec" 为硬件 Record 键 */
  idx: number | "rec";
  x: number;
  z: number;
  glyph: string;
  glyphColor?: string;
  printed: string;
}
const SLOTS: Slot[] = [
  { idx: "rec", x: -1.9, z: -0.3, glyph: "●", glyphColor: "#ff5a5a", printed: "Record" },
  { idx: 0, x: 0, z: -0.3, glyph: "▶", glyphColor: "#6ee07a", printed: "Run" },
  { idx: 1, x: 1.9, z: -0.3, glyph: "■", glyphColor: "#ff5a5a", printed: "Stop" },
  { idx: 2, x: -1.9, z: 1.6, glyph: "✓", glyphColor: "#6ee07a", printed: "Apply" },
  { idx: 3, x: 0, z: 1.6, glyph: "↻", printed: "Retry" },
  { idx: 4, x: 1.9, z: 1.6, glyph: "◈", printed: "Agent" },
  { idx: 5, x: -1.9, z: 3.5, glyph: "⌬", printed: "Model" },
  { idx: 6, x: 0, z: 3.5, glyph: "</>", printed: "Diff" },
  { idx: 7, x: 1.9, z: 3.5, glyph: "▭", printed: "Prompt" },
];

/** 键帽正面：图标 + 印字 + 键号 + 电脑端配置的名称 */
function paintLegend(cv: HTMLCanvasElement, slot: Slot, configured: string) {
  const g = cv.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);
  g.textAlign = "center";
  g.textBaseline = "middle";
  if (slot.idx !== "rec") {
    g.fillStyle = C.legendDim;
    g.font = '700 24px "Segoe UI", Arial, sans-serif';
    g.textAlign = "left";
    g.fillText(`K${(slot.idx as number) + 1}`, 22, 26);
    g.textAlign = "center";
  }
  g.fillStyle = slot.glyphColor ?? C.legend;
  const small = slot.glyph.length > 2;
  g.font = `700 ${small ? 44 : 64}px "Segoe UI Symbol", "Apple Symbols", "Segoe UI", Arial, sans-serif`;
  g.fillText(slot.glyph, 128, small ? 76 : 74);
  g.fillStyle = C.legend;
  g.font = '600 34px "Segoe UI", "Helvetica Neue", Arial, sans-serif';
  g.fillText(slot.printed, 128, 150);
  if (configured && configured !== slot.printed) {
    g.fillStyle = "#ffa06a";
    let size = 30;
    g.font = `600 ${size}px "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif`;
    while (g.measureText(configured).width > 190 && size > 18) {
      size -= 2;
      g.font = `600 ${size}px "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif`;
    }
    g.fillText(configured, 128, 200);
  }
}

/** 键帽上窄下宽 */
function makeKeycapGeo(bottom: number, top: number, h: number) {
  const geo = new RoundedBoxGeometry(bottom, h, bottom, 6, 0.18);
  const pos = geo.attributes.position;
  const taper = top / bottom;
  for (let i = 0; i < pos.count; i++) {
    const py = pos.getY(i);
    const t = (py + h / 2) / h;
    const s = THREE.MathUtils.lerp(1, taper, t);
    pos.setX(i, pos.getX(i) * s);
    pos.setZ(i, pos.getZ(i) * s);
    if (t > 0.98) pos.setY(i, py - 0.05 * (1 - Math.pow(pos.getX(i) / (top / 2), 2)));
  }
  geo.computeVertexNormals();
  return geo;
}

export function useKeyboard3D(
  host: React.RefObject<HTMLDivElement | null>,
  overlay: React.RefObject<SVGSVGElement | null>,
  state: KeyboardState,
  onPick: (s: Selection) => void,
) {
  const stateRef = useRef(state);
  stateRef.current = state;
  const pickRef = useRef(onPick);
  pickRef.current = onPick;

  useEffect(() => {
    const el = host.current;
    if (!el) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;

    const camera = new THREE.PerspectiveCamera(26, 1, 0.1, 200);
    camera.position.set(-7.5, 15.5, 33);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 16;
    controls.maxDistance = 64;
    controls.maxPolarAngle = Math.PI / 2 - 0.1;
    controls.target.set(0, 1.2, 1.0);

    scene.add(new THREE.HemisphereLight(0xfff4e6, 0xd8c5ad, 0.45));
    const sun = new THREE.DirectionalLight(0xfff6ea, 1.6);
    sun.position.set(-8, 18, 10);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -10, bottom: -10, right: 10, top: 10, near: 1, far: 60 });
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0xffffff, 0.6);
    rim.position.set(12, 8, -10);
    scene.add(rim);

    const M = {
      acrylic: new THREE.MeshPhysicalMaterial({ color: C.acrylic, roughness: 0.22, metalness: 0, clearcoat: 0.85, clearcoatRoughness: 0.12, envMapIntensity: 0.55 }),
      plate: new THREE.MeshStandardMaterial({ color: C.plate, roughness: 0.7, metalness: 0.1 }),
      keycap: new THREE.MeshStandardMaterial({ color: C.keycap, roughness: 0.8, metalness: 0, envMapIntensity: 0.45 }),
      screen: new THREE.MeshPhysicalMaterial({ color: C.screen, roughness: 0.1, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.4 }),
      metal: new THREE.MeshStandardMaterial({ color: C.metal, roughness: 0.3, metalness: 1, envMapIntensity: 1.3 }),
      knob: new THREE.MeshStandardMaterial({ color: C.knob, roughness: 0.45, metalness: 0.6, envMapIntensity: 1 }),
      switchH: new THREE.MeshPhysicalMaterial({ color: 0xcfe9ff, roughness: 0.35, transmission: 0.7, thickness: 0.3, transparent: true, opacity: 0.8, emissive: 0x7fd0ff, emissiveIntensity: 0.15 }),
    };

    const pad = new THREE.Group();
    pad.rotation.y = 0.28;
    scene.add(pad);
    const parts: Record<PartKey, THREE.Object3D[]> = { keys: [], knob: [], switch: [], lights: [], screen: [], mode: [], record: [] };
    const pickables: { mesh: THREE.Object3D; sel: Selection }[] = [];

    const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, parent: THREE.Object3D = pad) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };

    // —— 外壳：黑色亚克力三明治叠层 ——
    const BODY_W = 8, BODY_D = 11.5;
    let by = 0;
    for (const [h, inset] of [[0.35, 0], [1.15, 0.12], [0.35, 0]] as [number, number][]) {
      const layer = add(new RoundedBoxGeometry(BODY_W - inset * 2, h, BODY_D - inset * 2, 3, 0.1), M.acrylic, 0, by + h / 2, 0);
      parts.mode.push(layer);
      pickables.push({ mesh: layer, sel: { kind: "mode" } });
      by += h;
    }
    const TOP = by; // 1.85

    // 四角螺丝
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      const x = sx * (BODY_W / 2 - 0.55), z = sz * (BODY_D / 2 - 0.55);
      add(new THREE.CylinderGeometry(0.17, 0.17, 0.05, 24), M.metal, x, TOP + 0.025, z);
      add(new THREE.BoxGeometry(0.2, 0.02, 0.04), M.plate, x, TOP + 0.055, z);
      add(new THREE.BoxGeometry(0.04, 0.02, 0.2), M.plate, x, TOP + 0.055, z);
    }

    // —— 键区 3×3 ——
    const PITCH = 1.9, KEY_B = 1.78, KEY_T = 1.28, KEY_H = 0.85;
    const BLOCK = PITCH * 3;
    const blockCz = 3.5 - PITCH; // 1.6
    const plateMesh = add(new THREE.BoxGeometry(BLOCK + 0.3, 0.12, BLOCK + 0.3), M.plate, 0, TOP - 0.05, blockCz);
    parts.keys.push(plateMesh);

    // 底部 RGB 灯板：颜色和效果由电脑下发的灯效决定，从键帽缝隙透出
    const glowCanvas = document.createElement("canvas");
    glowCanvas.width = glowCanvas.height = 256;
    const glowTex = new THREE.CanvasTexture(glowCanvas);
    glowTex.colorSpace = THREE.SRGBColorSpace;
    const glowMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: 0xffffff, emissiveMap: glowTex, emissiveIntensity: 1.6, roughness: 1 });
    const glowMesh = add(new THREE.BoxGeometry(BLOCK - 0.1, 0.04, BLOCK - 0.1), glowMat, 0, TOP + 0.02, blockCz);
    parts.lights.push(glowMesh);
    pickables.push({ mesh: glowMesh, sel: { kind: "lights" } });
    const glowLights = [new THREE.PointLight(0x3df0ff, 3, 5.5, 2), new THREE.PointLight(0xff5ad5, 3, 5.5, 2)];
    glowLights[0].position.set(-1.2, TOP + 0.35, blockCz - 1.2);
    glowLights[1].position.set(1.2, TOP + 0.35, blockCz + 1.2);
    glowLights.forEach((l) => pad.add(l));

    let glowKey = "";
    const paintGlow = (color: string, effect: LightCmd["effect"], flow: number) => {
      const g = glowCanvas.getContext("2d")!;
      const [r, gg, b] = hexToRgb(color);
      g.clearRect(0, 0, 256, 256);
      g.fillStyle = `rgb(${r * 0.25},${gg * 0.25},${b * 0.25})`;
      g.fillRect(0, 0, 256, 256);
      const blobs: [number, number][] =
        effect === "flow"
          ? [
              [((flow * 0.12) % 300) - 20, 90],
              [((flow * 0.12 + 150) % 300) - 20, 180],
            ]
          : [
              [80, 90],
              [180, 180],
            ];
      for (const [cx, cy] of blobs) {
        const grad = g.createRadialGradient(cx, cy, 0, cx, cy, 150);
        grad.addColorStop(0, `rgba(${Math.min(255, r + 60)},${Math.min(255, gg + 60)},${Math.min(255, b + 60)},1)`);
        grad.addColorStop(0.5, `rgba(${r},${gg},${b},0.7)`);
        grad.addColorStop(1, `rgba(${r},${gg},${b},0)`);
        g.fillStyle = grad;
        g.fillRect(0, 0, 256, 256);
      }
      glowTex.needsUpdate = true;
    };
    paintGlow("#7c5cff", "solid", 0);

    // 键帽
    const keycapGeo = makeKeycapGeo(KEY_B, KEY_T, KEY_H);
    interface Cap {
      slot: Slot;
      group: THREE.Group;
      mat: THREE.MeshStandardMaterial;
      baseY: number;
      cv: HTMLCanvasElement;
      tex: THREE.CanvasTexture;
      text: string;
    }
    const caps: Cap[] = [];
    for (const slot of SLOTS) {
      // 轴体
      if (slot.idx !== "rec") {
        add(new RoundedBoxGeometry(1.4, 0.5, 1.4, 2, 0.08), M.switchH, slot.x, TOP + 0.25, slot.z);
        add(new THREE.BoxGeometry(0.4, 0.5, 0.4), M.plate, slot.x, TOP + 0.55, slot.z);
      }
      const group = new THREE.Group();
      group.position.set(slot.x, TOP + 0.5 + KEY_H / 2, slot.z);
      pad.add(group);
      const mat = M.keycap.clone();
      const cap = add(keycapGeo, mat, 0, 0, 0, group);
      const cv = document.createElement("canvas");
      cv.width = cv.height = 256;
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      paintLegend(cv, slot, "");
      const legend = new THREE.Mesh(
        new THREE.PlaneGeometry(KEY_T - 0.18, KEY_T - 0.18),
        new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }),
      );
      legend.rotation.x = -Math.PI / 2;
      legend.position.y = KEY_H / 2 + 0.012;
      group.add(legend);
      caps.push({ slot, group, mat, baseY: group.position.y, cv, tex, text: "" });
      if (slot.idx === "rec") {
        parts.record.push(group);
        pickables.push({ mesh: cap, sel: { kind: "voice" } });
      } else {
        parts.keys.push(group);
        pickables.push({ mesh: cap, sel: { kind: "key", index: slot.idx } });
      }
    }
    const capOf = (index: number) => caps.find((c) => c.slot.idx === index);

    // —— 屏幕：后排正中（旋钮与拨杆之间） ——
    const SCR_W = 2.8;
    const SCR_D = (SCR_W * 9) / 16;
    const SCR_X = 0.35;
    const SCR_Z = -3.08 - SCR_D / 2;
    const scrF = add(new RoundedBoxGeometry(SCR_W, 0.1, SCR_D, 3, 0.05), M.screen, SCR_X, TOP + 0.03, SCR_Z);
    const lcdCanvas = document.createElement("canvas");
    lcdCanvas.width = 480;
    lcdCanvas.height = 270;
    const lcdTex = new THREE.CanvasTexture(lcdCanvas);
    lcdTex.colorSpace = THREE.SRGBColorSpace;
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(SCR_W - 0.08, SCR_D - 0.08), new THREE.MeshBasicMaterial({ map: lcdTex, toneMapped: false }));
    scr.rotation.x = -Math.PI / 2;
    scr.position.set(SCR_X, TOP + 0.085, SCR_Z);
    pad.add(scr);
    parts.screen.push(scrF);
    pickables.push({ mesh: scrF, sel: { kind: "screen" } }, { mesh: scr, sel: { kind: "screen" } });

    // —— 旋钮：后左角 ——
    const KN_X = -2.8, KN_Z = -3.7, KN_R = 0.9, KN_H = 1.1;
    const knob = new THREE.Group();
    knob.position.set(KN_X, TOP, KN_Z);
    pad.add(knob);
    const kn1 = add(new THREE.CylinderGeometry(KN_R, KN_R, KN_H, 64), M.knob, 0, KN_H / 2, 0, knob);
    const kn2 = add(new THREE.CylinderGeometry(KN_R - 0.05, KN_R - 0.05, 0.06, 64), M.metal, 0, KN_H + 0.03, 0, knob);
    const kn3 = add(new THREE.CylinderGeometry(KN_R - 0.2, KN_R - 0.2, 0.05, 64), M.knob, 0, KN_H + 0.06, 0, knob);
    add(new THREE.BoxGeometry(0.06, 0.03, 0.45), M.metal, 0, KN_H + 0.1, -(KN_R - 0.45), knob);
    {
      const ridge = new THREE.BoxGeometry(0.05, KN_H - 0.3, 0.08);
      for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const m = new THREE.Mesh(ridge, M.knob);
        m.position.set(Math.cos(a) * (KN_R + 0.01), KN_H / 2, Math.sin(a) * (KN_R + 0.01));
        m.rotation.y = -a;
        m.castShadow = true;
        knob.add(m);
        pickables.push({ mesh: m, sel: { kind: "knob" } });
      }
    }
    parts.knob.push(knob);
    for (const m of [kn1, kn2, kn3]) pickables.push({ mesh: m, sel: { kind: "knob" } });

    // —— 拨杆：右后角 ——
    const TG_X = 3.0, TG_Z = -3.5;
    const toggle = new THREE.Group();
    toggle.position.set(TG_X, TOP, TG_Z);
    pad.add(toggle);
    const tg1 = add(new THREE.CylinderGeometry(0.42, 0.42, 0.1, 32), M.metal, 0, 0.05, 0, toggle);
    const tg2 = add(new THREE.CylinderGeometry(0.34, 0.34, 0.14, 6), M.metal, 0, 0.17, 0, toggle);
    const tg3 = add(new THREE.CylinderGeometry(0.24, 0.24, 0.12, 32), M.metal, 0, 0.3, 0, toggle);
    const lever = new THREE.Group();
    lever.position.y = 0.34;
    lever.rotation.x = 0.4;
    toggle.add(lever);
    const lv1 = add(new THREE.CylinderGeometry(0.08, 0.1, 1.0, 24), M.metal, 0, 0.5, 0, lever);
    const lv2 = add(new THREE.SphereGeometry(0.12, 24, 16), M.metal, 0, 1.0, 0, lever);
    parts.switch.push(toggle);
    for (const m of [tg1, tg2, tg3, lv1, lv2]) pickables.push({ mesh: m, sel: { kind: "switch" } });

    // —— 悬浮光斑 ——
    {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 256;
      const g = cv.getContext("2d")!;
      const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
      grad.addColorStop(0, "rgba(90,70,50,0.5)");
      grad.addColorStop(0.5, "rgba(90,70,50,0.2)");
      grad.addColorStop(1, "rgba(90,70,50,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, 256, 256);
      const blob = new THREE.Mesh(
        new THREE.PlaneGeometry(BODY_W * 1.6, BODY_D * 1.4),
        new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false }),
      );
      blob.rotation.x = -Math.PI / 2;
      blob.rotation.z = pad.rotation.y;
      blob.position.y = -0.6;
      scene.add(blob);
    }

    // —— 尺寸 ——
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.fov = w / h < 1.0 ? 34 : w / h < 1.3 ? 30 : 27;
      camera.updateProjectionMatrix();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(el);
    resize();

    // —— 点击选中 ——
    const ray = new THREE.Raycaster();
    const ptr = new THREE.Vector2();
    let downAt: { x: number; y: number } | null = null;
    const hit = (e: PointerEvent) => {
      const r = renderer.domElement.getBoundingClientRect();
      ptr.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ptr, camera);
      const hits = ray.intersectObjects(pickables.map((p) => p.mesh), true);
      if (!hits.length) return null;
      let o: THREE.Object3D | null = hits[0].object;
      while (o) {
        const found = pickables.find((p) => p.mesh === o);
        if (found) return found.sel;
        o = o.parent;
      }
      return null;
    };
    const onDown = (e: PointerEvent) => ((downAt = { x: e.clientX, y: e.clientY }), undefined);
    const onUp = (e: PointerEvent) => {
      if (!downAt || Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 4) return;
      const s = hit(e);
      if (s) pickRef.current(s);
    };
    const onMove = (e: PointerEvent) => {
      renderer.domElement.style.cursor = hit(e) ? "pointer" : "";
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointermove", onMove);

    // —— 框选：圆角框挂在模型坐标里，跟着模型一起转 ——
    const HL = new THREE.Color(0xf26a2e);
    const ringMat = new THREE.MeshBasicMaterial({ color: HL, toneMapped: false, side: THREE.DoubleSide });
    const fillMat = new THREE.MeshBasicMaterial({ color: HL, transparent: true, opacity: 0.1, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
    const ring = new THREE.Mesh(new THREE.BufferGeometry(), ringMat);
    const fill = new THREE.Mesh(new THREE.BufferGeometry(), fillMat);
    for (const m of [ring, fill]) {
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 2;
      pad.add(m);
    }
    let ringKey = "";

    const roundedRect = (w: number, d: number, r: number) => {
      const sh = new THREE.Shape();
      const x = -w / 2, y = -d / 2;
      sh.moveTo(x + r, y);
      sh.lineTo(x + w - r, y);
      sh.quadraticCurveTo(x + w, y, x + w, y + r);
      sh.lineTo(x + w, y + d - r);
      sh.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
      sh.lineTo(x + r, y + d);
      sh.quadraticCurveTo(x, y + d, x, y + d - r);
      sh.lineTo(x, y + r);
      sh.quadraticCurveTo(x, y, x + r, y);
      return sh;
    };

    const local = new THREE.Box3();
    const tmpBox = new THREE.Box3();
    const inv = new THREE.Matrix4();
    const mtx = new THREE.Matrix4();
    const partBox = (objs: THREE.Object3D[]) => {
      pad.updateMatrixWorld();
      inv.copy(pad.matrixWorld).invert();
      local.makeEmpty();
      for (const o of objs) {
        o.traverse((n) => {
          const m = n as THREE.Mesh;
          if (!m.isMesh || (m.material as THREE.Material).transparent) return;
          if (!m.geometry.boundingBox) m.geometry.computeBoundingBox();
          mtx.multiplyMatrices(inv, m.matrixWorld);
          tmpBox.copy(m.geometry.boundingBox!).applyMatrix4(mtx);
          local.union(tmpBox);
        });
      }
      return local.isEmpty() ? null : local;
    };

    const v = new THREE.Vector3();
    const anchor = new THREE.Vector3();
    const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    let boxKey = "";
    let boxCache: THREE.Box3 | null = null;

    const updateFrame = () => {
      const t = targetOf(stateRef.current.selection);
      // 框的尺寸只在切换选中项时算一次：旋钮一直在转、按键会按下，逐帧重算会让框不停放大缩小
      const ck = stateRef.current.chordKeys;
      const selKey = !t ? "none" : `${t.part}:${t.key ?? ""}:${ck ? ck.join(",") : ""}`;
      if (selKey !== boxKey) {
        boxKey = selKey;
        let objs: THREE.Object3D[] | null = null;
        if (t) {
          if (t.part === "keys" && ck && ck.length > 0) {
            const gs = ck.map((k) => capOf(k)?.group).filter((g): g is THREE.Group => !!g);
            objs = gs.length ? gs : [plateMesh];
          } else if (t.part === "keys" && t.key !== undefined) {
            const c = capOf(t.key);
            objs = c ? [c.group] : [plateMesh];
          } else {
            objs = parts[t.part];
          }
        }
        const b = objs ? partBox(objs) : null;
        boxCache = b ? b.clone() : null;
      }
      const bb = boxCache;
      if (!bb) {
        ring.visible = fill.visible = false;
        return null;
      }
      // 框一律贴在面板高度、部件脚下的那一层：不跟着部件的高度走，看上去就像套在底部
      const part = t!.part;
      const y = TOP + 0.05;
      const margin = part === "mode" || part === "lights" ? 0.3 : part === "keys" && t!.key === undefined ? 0.24 : part === "switch" ? 0.22 : 0.14;
      const w = bb.max.x - bb.min.x + margin * 2;
      const d = bb.max.z - bb.min.z + margin * 2;
      const cx = (bb.min.x + bb.max.x) / 2, cz = (bb.min.z + bb.max.z) / 2;
      const key = `${w.toFixed(2)}|${d.toFixed(2)}`;
      if (key !== ringKey) {
        ringKey = key;
        const r = Math.min(0.5, w / 4, d / 4);
        const th = 0.07;
        const outer = roundedRect(w, d, r);
        outer.holes.push(roundedRect(w - th * 2, d - th * 2, Math.max(0.02, r - th)) as unknown as THREE.Path);
        ring.geometry.dispose();
        ring.geometry = new THREE.ShapeGeometry(outer, 10);
        fill.geometry.dispose();
        fill.geometry = new THREE.ShapeGeometry(roundedRect(w - 0.02, d - 0.02, r), 10);
      }
      ring.position.set(cx, y, cz);
      fill.position.set(cx, y - 0.004, cz);
      ring.visible = fill.visible = true;
      corners[0].set(cx - w / 2, y, cz - d / 2);
      corners[1].set(cx + w / 2, y, cz - d / 2);
      corners[2].set(cx - w / 2, y, cz + d / 2);
      corners[3].set(cx + w / 2, y, cz + d / 2);
      return t;
    };

    // 连线：从左侧按钮连到框在画面上最靠左的那个角
    const drawOverlay = (t: ReturnType<typeof targetOf> | null) => {
      const svg = overlay.current;
      if (!svg) return;
      const pathEl = svg.querySelector<SVGPathElement>(".hl-line")!;
      const dotEl = svg.querySelector<SVGCircleElement>(".hl-dot")!;
      const endEl = svg.querySelector<SVGCircleElement>(".hl-end")!;
      const railKey = t ? (t.part === "keys" ? "key" : t.part === "record" ? "voice" : t.part) : "";
      const btn = t ? document.querySelector<HTMLElement>(`.rail [data-part="${railKey}"]`) : null;
      if (!t || !btn) {
        svg.style.opacity = "0";
        return;
      }
      const cr = renderer.domElement.getBoundingClientRect();
      const sr = svg.getBoundingClientRect();
      let best = Infinity;
      for (const c of corners) {
        v.copy(c).applyMatrix4(pad.matrixWorld).project(camera);
        const x = ((v.x + 1) / 2) * cr.width + cr.left - sr.left;
        const y = ((1 - v.y) / 2) * cr.height + cr.top - sr.top;
        if (x < best) {
          best = x;
          anchor.set(x, y, 0);
        }
      }
      svg.style.opacity = "1";
      const br = btn.getBoundingClientRect();
      const sx = br.right - sr.left + 4, sy = br.top + br.height / 2 - sr.top;
      const ex = anchor.x, ey = anchor.y;
      const k = Math.max(40, Math.abs(ex - sx) * 0.45);
      pathEl.setAttribute("d", `M ${sx} ${sy} C ${sx + k} ${sy}, ${ex - k} ${ey}, ${ex} ${ey}`);
      dotEl.setAttribute("cx", String(sx));
      dotEl.setAttribute("cy", String(sy));
      endEl.setAttribute("cx", String(ex));
      endEl.setAttribute("cy", String(ey));
    };

    // —— 每帧：同步键盘状态 ——
    const clock = new THREE.Clock();
    let lcdAt = 0;
    let knobAngle = 0;
    const barColor = new THREE.Color();

    renderer.setAnimationLoop(() => {
      const t = clock.getElapsedTime();
      const s = stateRef.current;

      // 键帽：按下、选中、配置名称
      for (const c of caps) {
        const id = c.slot.idx === "rec" ? "rec" : `k${c.slot.idx}`;
        const down = s.pressed.has(id);
        c.group.position.y += ((down ? c.baseY - 0.22 : c.baseY) - c.group.position.y) * 0.45;
        if (c.slot.idx !== "rec") {
          const text = s.labels[c.slot.idx as number] ?? "";
          if (c.text !== text) {
            c.text = text;
            paintLegend(c.cv, c.slot, text);
            c.tex.needsUpdate = true;
          }
          const sel =
            s.chordKeys && s.chordKeys.length > 0
              ? s.chordKeys.includes(c.slot.idx as number)
              : s.selection.kind === "key" && s.selection.index === c.slot.idx;
          c.mat.color.setHex(sel ? C.keycapSel : C.keycap);
        }
      }
      // Record 键：录音时红点发光
      const rec = caps.find((c) => c.slot.idx === "rec");
      if (rec) {
        rec.mat.emissive.setHex(0xff3030);
        rec.mat.emissiveIntensity = s.recording ? 0.35 + Math.sin(t * 5) * 0.25 : 0;
      }

      // 旋钮：轻轻转动，按下下沉
      knobAngle += 0.004;
      knob.rotation.y = knobAngle;
      knob.position.y += ((s.pressed.has("knob") ? TOP - 0.08 : TOP) - knob.position.y) * 0.4;

      // 拨杆：三档，拨到不同档时倾角不同
      const tilt = [-0.42, 0, 0.42][Math.max(0, Math.min(2, s.switchPos))];
      lever.rotation.x += (tilt - lever.rotation.x) * 0.2;

      // 灯条 / 键下灯
      const lightOn = s.light && s.light.effect !== "off";
      if (lightOn) {
        const L = s.light!;
        const b = Math.max(0, Math.min(100, L.brightness)) / 100;
        let k = 1;
        if (L.effect === "breath") k = 0.3 + 0.7 * (0.5 - 0.5 * Math.cos(t * 2.4));
        else if (L.effect === "blink") k = Math.floor(t * 2.6) % 2 ? 0.08 : 1;
        else if (L.effect === "flow") k = 0.85;
        const gk = `${L.color}|${L.effect}`;
        if (gk !== glowKey || L.effect === "flow") {
          glowKey = gk;
          paintGlow(L.color, L.effect, t);
        }
        glowMat.emissiveIntensity = 0.2 + 2.2 * b * k;
        barColor.set(L.color);
        glowLights.forEach((l, i) => {
          l.color.copy(barColor);
          l.intensity = (L.effect === "flow" ? 2.5 : 3.2) * b * k * (i ? 0.8 : 1);
        });
      } else {
        glowMat.emissiveIntensity = 0.05;
        glowLights.forEach((l) => (l.intensity = 0));
      }

      // 屏幕贴图（约 10 帧/秒）
      if (t - lcdAt > 0.1) {
        lcdAt = t;
        drawLcd(lcdCanvas.getContext("2d")!, s.frame, t * 1000, LANG);
        lcdTex.needsUpdate = true;
      }

      controls.update();
      const sel = updateFrame();
      renderer.render(scene, camera);
      drawOverlay(sel);
    });

    return () => {
      renderer.setAnimationLoop(null);
      ro.disconnect();
      controls.dispose();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointermove", onMove);
      scene.traverse((o) => {
        const m = o as THREE.Mesh;
        m.geometry?.dispose?.();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose?.();
      });
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [host, overlay]);
}

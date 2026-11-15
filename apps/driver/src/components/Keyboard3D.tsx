// 配置区中间的 3D 键盘（黏土风，参照 keyboard.html）。
// 点击部件可选中；选中的部件用一个圆角框框起来，并从左侧按钮连线过来（连线与框画在叠加的 SVG 上，每帧按相机投影重算）。
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { drawLcd } from "@shared/lcd";
import type { LightCmd, ScreenFrame } from "@shared/protocol";
import type { Selection } from "../state";

export type PartKey = "keys" | "knob" | "switch" | "lights" | "screen" | "mode" | "record";

export interface KeyboardState {
  selection: Selection;
  frame: ScreenFrame | null;
  light: LightCmd | null;
  pressed: Set<string>;
  switchPos: number;
  labels: string[];
  recording: boolean;
  dark: boolean;
}

const C = {
  body: 0xd2c6b5,
  tray: 0x3f4147,
  key: 0x55575e,
  accent: 0xf26a2e,
  screenF: 0x3f4147,
  knob: 0x6a6d74,
  knobTop: 0x7c7f86,
  slider: 0xf4efe6,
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

function keyLabelTexture(n: number, label: string): THREE.CanvasTexture {
  const cv = document.createElement("canvas");
  cv.width = cv.height = 256;
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  paintKeyLabel(cv, n, label);
  return tex;
}

function paintKeyLabel(cv: HTMLCanvasElement, n: number, label: string) {
  const g = cv.getContext("2d")!;
  g.clearRect(0, 0, 256, 256);
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillStyle = "rgba(233,223,208,.55)";
  g.font = `600 40px "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif`;
  g.fillText(`K${n}`, 128, label ? 92 : 128);
  if (label) {
    g.fillStyle = "#efe6d8";
    let size = 52;
    g.font = `600 ${size}px "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif`;
    while (g.measureText(label).width > 220 && size > 26) {
      size -= 2;
      g.font = `600 ${size}px "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif`;
    }
    g.fillText(label, 128, 160);
  }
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
    camera.position.set(9, 27, 40);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = false;
    controls.minDistance = 30;
    controls.maxDistance = 70;
    controls.maxPolarAngle = Math.PI / 2 - 0.12;
    controls.target.set(0, 1.4, 0.4);

    scene.add(new THREE.HemisphereLight(0xfff4e6, 0xd8c5ad, 0.75));
    const sun = new THREE.DirectionalLight(0xfff6ea, 1.5);
    sun.position.set(-6, 18, 12);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -14, bottom: -14, right: 14, top: 14, near: 1, far: 60 });
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.02;
    scene.add(sun);
    const rim = new THREE.DirectionalLight(0xffffff, 0.5);
    rim.position.set(10, 8, -10);
    scene.add(rim);

    const clay = (color: number, extra: THREE.MeshStandardMaterialParameters = {}) =>
      new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0, envMapIntensity: 0.6, ...extra });
    const M = {
      body: clay(C.body),
      tray: clay(C.tray, { roughness: 0.95 }),
      key: clay(C.key),
      keyHot: clay(0x6a6d75),
      screenF: clay(C.screenF),
      knob: clay(C.knob, { roughness: 0.75 }),
      knobTop: clay(C.knobTop, { roughness: 0.7 }),
      slider: clay(C.slider),
    };

    const pad = new THREE.Group();
    pad.rotation.y = -0.32;
    pad.position.y = 0.4;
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

    // 机身
    const BODY_W = 16, BODY_D = 11.5, BODY_H = 2.4, TOP = BODY_H;
    const body = add(new RoundedBoxGeometry(BODY_W, BODY_H, BODY_D, 8, 0.9), M.body, 0, BODY_H / 2, 0);
    parts.mode.push(body);

    // 前沿灯条（颜色和效果随电脑下发的灯效变化）
    const barMat = new THREE.MeshStandardMaterial({ color: 0x888888, emissive: 0xffffff, emissiveIntensity: 0.3, roughness: 0.5 });
    const bar = add(new RoundedBoxGeometry(BODY_W - 4, 0.42, 0.42, 3, 0.2), barMat, 0, 0.8, BODY_D / 2 + 0.08);
    parts.lights.push(bar);
    pickables.push({ mesh: bar, sel: { kind: "lights" } });

    // 键帽
    const PITCH = 2.05, KEY = 1.75, KEY_H = 1.0;
    const keysX0 = -5.5, keysZ0 = -2.4;
    const trayW = PITCH * 2 + KEY + 0.7;
    const tray = add(new RoundedBoxGeometry(trayW, 0.3, trayW, 4, 0.14), M.tray, keysX0 + PITCH, TOP + 0.08, keysZ0 + PITCH);
    parts.keys.push(tray);
    const keyGeo = new RoundedBoxGeometry(KEY, KEY_H, KEY, 6, 0.42);
    const keyBaseY = TOP + 0.2 + KEY_H / 2 - 0.05;
    const keyMeshes: THREE.Mesh[] = [];
    const keyLabels: { cv: HTMLCanvasElement; tex: THREE.CanvasTexture; text: string }[] = [];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const i = r * 3 + c;
        const k = add(keyGeo, M.key.clone(), keysX0 + c * PITCH, keyBaseY, keysZ0 + r * PITCH);
        const tex = keyLabelTexture(i + 1, "");
        const lbl = new THREE.Mesh(new THREE.PlaneGeometry(KEY - 0.5, KEY - 0.5), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
        lbl.rotation.x = -Math.PI / 2;
        lbl.position.y = KEY_H / 2 + 0.01;
        k.add(lbl);
        keyMeshes.push(k);
        keyLabels.push({ cv: tex.image as HTMLCanvasElement, tex, text: "" });
        pickables.push({ mesh: k, sel: { kind: "key", index: i } });
      }
    }

    // 屏幕（贴图画的是键盘屏幕当前内容）
    const SCR_X = 4.2, SCR_Z = -2.5, SCR_W = 5.2, SCR_D = 3.3;
    const scrF = add(new RoundedBoxGeometry(SCR_W, 0.5, SCR_D, 4, 0.2), M.screenF, SCR_X, TOP + 0.2, SCR_Z);
    const lcdCanvas = document.createElement("canvas");
    lcdCanvas.width = 480;
    lcdCanvas.height = 270;
    const lcdTex = new THREE.CanvasTexture(lcdCanvas);
    lcdTex.colorSpace = THREE.SRGBColorSpace;
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(SCR_W - 0.6, ((SCR_W - 0.6) * 135) / 240), new THREE.MeshBasicMaterial({ map: lcdTex, toneMapped: false }));
    scr.rotation.x = -Math.PI / 2;
    scr.position.set(SCR_X, TOP + 0.46, SCR_Z);
    pad.add(scr);
    parts.screen.push(scrF);
    pickables.push({ mesh: scrF, sel: { kind: "screen" } }, { mesh: scr, sel: { kind: "screen" } });

    // 旋钮
    const KN_X = 4.2, KN_Z = 1.0, KN_R = 1.05, KN_H = 1.1;
    const knBase = add(new THREE.CylinderGeometry(1.3, 1.3, 0.16, 48), M.tray, KN_X, TOP + 0.08, KN_Z);
    const knob = new THREE.Group();
    knob.position.set(KN_X, TOP + 0.16, KN_Z);
    pad.add(knob);
    const kn1 = add(new THREE.CylinderGeometry(KN_R, KN_R, KN_H - 0.3, 48), M.knob, 0, (KN_H - 0.3) / 2, 0, knob);
    const kn2 = add(new THREE.TorusGeometry(KN_R - 0.3, 0.3, 16, 48), M.knob, 0, KN_H - 0.3, 0, knob);
    kn2.rotation.x = Math.PI / 2;
    const kn3 = add(new THREE.CylinderGeometry(KN_R - 0.3, KN_R - 0.3, 0.1, 48), M.knobTop, 0, KN_H - 0.05, 0, knob);
    add(new RoundedBoxGeometry(0.5, 0.06, 0.16, 2, 0.03), M.slider, KN_R - 0.6, KN_H + 0.02, 0, knob);
    parts.knob.push(knBase, knob);
    for (const m of [knBase, kn1, kn2, kn3]) pickables.push({ mesh: m, sel: { kind: "knob" } });

    // Record（旋钮左侧）
    const RC_X = 1.4, RC_Z = KN_Z, RC_R = 0.72, RC_H = 0.55;
    const rcBase = add(new THREE.CylinderGeometry(RC_R + 0.3, RC_R + 0.3, 0.16, 48), M.tray, RC_X, TOP + 0.08, RC_Z);
    const rec = new THREE.Group();
    rec.position.set(RC_X, TOP + 0.16, RC_Z);
    pad.add(rec);
    const recMat = clay(C.accent, { roughness: 0.7, emissive: new THREE.Color(C.accent), emissiveIntensity: 0 });
    const rc1 = add(new THREE.CylinderGeometry(RC_R, RC_R, RC_H - 0.22, 48), recMat, 0, (RC_H - 0.22) / 2, 0, rec);
    const rc2 = add(new THREE.TorusGeometry(RC_R - 0.22, 0.22, 16, 48), recMat, 0, RC_H - 0.22, 0, rec);
    rc2.rotation.x = Math.PI / 2;
    const rc3 = add(new THREE.CylinderGeometry(RC_R - 0.22, RC_R - 0.22, 0.1, 48), recMat, 0, RC_H - 0.05, 0, rec);
    add(new THREE.CylinderGeometry(0.16, 0.16, 0.06, 32), M.slider, 0, RC_H + 0.02, 0, rec);
    parts.record.push(rcBase, rec);
    for (const m of [rc1, rc2, rc3]) pickables.push({ mesh: m, sel: { kind: "voice" } });

    // 三档拨杆
    const SL_X = 4.2, SL_Z = 3.7, SL_W = 3.2;
    const slTrack = add(new RoundedBoxGeometry(SL_W, 0.2, 0.5, 3, 0.1), M.tray, SL_X, TOP + 0.05, SL_Z);
    const lever = add(new RoundedBoxGeometry(0.6, 0.55, 0.42, 3, 0.15), M.slider, SL_X, TOP + 0.35, SL_Z);
    const dots = [-1, 0, 1].map((i) =>
      add(new THREE.CylinderGeometry(0.09, 0.09, 0.06, 16), M.tray, SL_X + i * (SL_W / 2 - 0.4), TOP + 0.02, SL_Z + 0.65),
    );
    parts.switch.push(slTrack, lever, ...dots);
    for (const m of [slTrack, lever]) pickables.push({ mesh: m, sel: { kind: "switch" } });

    // 悬浮光斑
    {
      const cv = document.createElement("canvas");
      cv.width = cv.height = 256;
      const g = cv.getContext("2d")!;
      const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
      grad.addColorStop(0, "rgba(120,85,50,0.42)");
      grad.addColorStop(0.5, "rgba(120,85,50,0.16)");
      grad.addColorStop(1, "rgba(120,85,50,0)");
      g.fillStyle = grad;
      g.fillRect(0, 0, 256, 256);
      const blob = new THREE.Mesh(
        new THREE.PlaneGeometry(BODY_W * 1.4, BODY_D * 1.4),
        new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), transparent: true, depthWrite: false }),
      );
      blob.rotation.x = -Math.PI / 2;
      blob.rotation.z = pad.rotation.y;
      blob.position.y = -0.9;
      scene.add(blob);
    }

    // —— 尺寸 ——
    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      // 窄窗口时拉远一点，保证整台键盘都在画面里
      camera.fov = w / h < 1.15 ? 36 : w / h < 1.5 ? 30 : 27;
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
    const onDown = (e: PointerEvent) => (downAt = { x: e.clientX, y: e.clientY });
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

    // —— 框选：一个圆角框挂在键盘模型上（在模型坐标里），跟着模型一起转动、遮挡 ——
    const HL = new THREE.Color(0xf26a2e);
    const ringMat = new THREE.MeshBasicMaterial({ color: HL, toneMapped: false, side: THREE.DoubleSide });
    const fillMat = new THREE.MeshBasicMaterial({ color: HL, transparent: true, opacity: 0.12, depthWrite: false, toneMapped: false, side: THREE.DoubleSide });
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

    // 部件在模型坐标里的包围盒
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

    const updateFrame = () => {
      const t = targetOf(stateRef.current.selection);
      const objs = !t ? null : t.part === "keys" && t.key !== undefined ? [keyMeshes[t.key]] : parts[t.part];
      const bb = objs ? partBox(objs) : null;
      if (!bb) {
        ring.visible = fill.visible = false;
        return null;
      }
      const part = t!.part;
      // 灯条在前沿立面上，框竖着贴在立面；其它部件的框平贴在它所在的表面上
      const upright = part === "lights";
      const margin = part === "mode" ? 0.35 : 0.22;
      const w = bb.max.x - bb.min.x + margin * 2;
      const d = upright ? bb.max.y - bb.min.y + margin * 2 : bb.max.z - bb.min.z + margin * 2;
      const cx = (bb.min.x + bb.max.x) / 2;
      const cz = upright ? bb.max.z + 0.04 : (bb.min.z + bb.max.z) / 2;
      const surface = part === "keys" ? TOP + 0.26 : part === "mode" ? 0.02 : TOP + 0.03;
      const y = upright ? (bb.min.y + bb.max.y) / 2 : Math.max(surface, Math.min(bb.min.y + 0.03, bb.max.y));
      const key = `${w.toFixed(2)}|${d.toFixed(2)}`;
      if (key !== ringKey) {
        ringKey = key;
        const r = Math.min(0.55, w / 4, d / 4);
        const th = 0.09;
        const outer = roundedRect(w, d, r);
        outer.holes.push(roundedRect(w - th * 2, d - th * 2, Math.max(0.02, r - th)) as unknown as THREE.Path);
        ring.geometry.dispose();
        ring.geometry = new THREE.ShapeGeometry(outer, 12);
        fill.geometry.dispose();
        fill.geometry = new THREE.ShapeGeometry(roundedRect(w - 0.02, d - 0.02, r), 12);
      }
      const rx = upright ? 0 : -Math.PI / 2;
      ring.rotation.x = fill.rotation.x = rx;
      ring.position.set(cx, y, cz);
      fill.position.set(cx, upright ? y : y - 0.005, upright ? cz - 0.005 : cz);
      ring.visible = fill.visible = true;
      // 框四角（模型坐标）→ 世界坐标，用来找连线的落点
      if (upright) {
        corners[0].set(cx - w / 2, y - d / 2, cz);
        corners[1].set(cx + w / 2, y - d / 2, cz);
        corners[2].set(cx - w / 2, y + d / 2, cz);
        corners[3].set(cx + w / 2, y + d / 2, cz);
      } else {
        corners[0].set(cx - w / 2, y, cz - d / 2);
        corners[1].set(cx + w / 2, y, cz - d / 2);
        corners[2].set(cx - w / 2, y, cz + d / 2);
        corners[3].set(cx + w / 2, y, cz + d / 2);
      }
      return t;
    };

    // 连线：从左侧按钮连到框在画面上最靠左的那个角
    const drawOverlay = (t: ReturnType<typeof targetOf> | null) => {
      const svg = overlay.current;
      if (!svg) return;
      const pathEl = svg.querySelector<SVGPathElement>(".hl-line")!;
      const dotEl = svg.querySelector<SVGCircleElement>(".hl-dot")!;
      const endEl = svg.querySelector<SVGCircleElement>(".hl-end")!;
      const btn = t ? document.querySelector<HTMLElement>(`.rail [data-part="${t.part === "keys" ? "key" : t.part === "record" ? "voice" : t.part}"]`) : null;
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

      // 按键按下、标签
      keyMeshes.forEach((k, i) => {
        const down = s.pressed.has(`k${i}`);
        k.position.y += ((down ? keyBaseY - 0.22 : keyBaseY) - k.position.y) * 0.4;
        const lbl = keyLabels[i];
        const text = s.labels[i] ?? "";
        if (lbl.text !== text) {
          lbl.text = text;
          paintKeyLabel(lbl.cv, i + 1, text);
          lbl.tex.needsUpdate = true;
        }
        const sel = s.selection.kind === "key" && s.selection.index === i;
        (k.material as THREE.MeshStandardMaterial).color.setHex(sel ? 0x686b73 : C.key);
      });

      // Record：按下下沉，录音时发光
      const recDown = s.pressed.has("rec");
      rec.position.y += ((recDown ? TOP + 0.02 : TOP + 0.16) - rec.position.y) * 0.4;
      recMat.emissiveIntensity = s.recording ? 0.35 + Math.sin(t * 5) * 0.25 : 0;

      // 旋钮：轻轻转动，按下下沉
      knobAngle += 0.004;
      knob.rotation.y = knobAngle;
      knob.position.y += ((s.pressed.has("knob") ? TOP + 0.06 : TOP + 0.16) - knob.position.y) * 0.4;

      // 拨杆位置
      const lx = SL_X + (s.switchPos - 1) * (SL_W / 2 - 0.4);
      lever.position.x += (lx - lever.position.x) * 0.25;

      // 灯条
      if (s.light && s.light.effect !== "off") {
        barColor.set(s.light.color);
        const b = (s.light.brightness ?? 70) / 100;
        let k = 1;
        if (s.light.effect === "breath") k = 0.35 + 0.65 * (0.5 - 0.5 * Math.cos(t * 2.8));
        else if (s.light.effect === "blink") k = Math.floor(t * 2.8) % 2 ? 0.1 : 1;
        else if (s.light.effect === "flow") k = 0.6 + 0.4 * Math.sin(t * 6);
        barMat.color.copy(barColor);
        barMat.emissive.copy(barColor);
        barMat.emissiveIntensity = 0.15 + 0.9 * b * k;
      } else {
        barMat.color.setHex(0x8a8a8a);
        barMat.emissive.setHex(0x000000);
        barMat.emissiveIntensity = 0;
      }

      // 屏幕贴图（约 10 帧/秒）
      if (t - lcdAt > 0.1) {
        lcdAt = t;
        const g = lcdCanvas.getContext("2d")!;
        drawLcd(g, s.frame, t * 1000);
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

import { useEffect, useRef, useState } from "react";
import { ICON_SIDE } from "@shared/protocol";
import { Modal } from "../components/Modals";
import { tr } from "../i18n";

const VIEW = 240; // 预览框边长（像素）
const BG = "#0a0c10"; // 键盘屏幕底色，透明处会变成这个颜色

/** 把裁剪区域画到 size×size 的画布上：超出图片的部分是屏幕底色 */
function paint(ctx: CanvasRenderingContext2D, img: HTMLImageElement, cx: number, cy: number, side: number, size: number) {
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, size, size);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  const k = size / side;
  const x0 = cx - side / 2;
  const y0 = cy - side / 2;
  ctx.drawImage(img, (0 - x0) * k, (0 - y0) * k, img.naturalWidth * k, img.naturalHeight * k);
}

/** 24×24 画布 → RGB565 小端字节的 base64，和键盘上 LVGL 的真彩图像格式一致 */
function toRgb565Base64(c: HTMLCanvasElement): string {
  const { data } = c.getContext("2d")!.getImageData(0, 0, ICON_SIDE, ICON_SIDE);
  const out = new Uint8Array(ICON_SIDE * ICON_SIDE * 2);
  for (let i = 0; i < ICON_SIDE * ICON_SIDE; i++) {
    const v = ((data[i * 4] >> 3) << 11) | ((data[i * 4 + 1] >> 2) << 5) | (data[i * 4 + 2] >> 3);
    out[i * 2] = v & 0xff;
    out[i * 2 + 1] = v >> 8;
  }
  let s = "";
  out.forEach((b) => (s += String.fromCharCode(b)));
  return btoa(s);
}

export function IconCropper({ onClose, onApply }: { onClose: () => void; onApply: (b64: string) => void }) {
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [center, setCenter] = useState({ x: 0, y: 0 });
  const view = useRef<HTMLCanvasElement>(null);
  const small = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);

  // 缩放为 1 时裁剪框恰好是图片短边；小于 1 时框更大，多出来的部分补底色
  const base = img ? Math.min(img.naturalWidth, img.naturalHeight) : 1;
  const side = base / zoom;

  const clampCenter = (x: number, y: number) => ({
    x: Math.min(Math.max(x, 0), img?.naturalWidth ?? 0),
    y: Math.min(Math.max(y, 0), img?.naturalHeight ?? 0),
  });

  const load = (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith("image/")) return setError(tr("这不是图片文件", "That is not an image file"));
    if (file.size > 20 * 1024 * 1024) return setError(tr("图片超过 20 MB", "The image is larger than 20 MB"));
    const r = new FileReader();
    r.onerror = () => setError(tr("读取失败", "Could not read the file"));
    r.onload = () => {
      const im = new Image();
      im.onerror = () => setError(tr("无法解码这张图片", "Could not decode this image"));
      im.onload = () => {
        setError("");
        setImg(im);
        setZoom(1);
        setCenter({ x: im.naturalWidth / 2, y: im.naturalHeight / 2 });
      };
      im.src = String(r.result);
    };
    r.readAsDataURL(file);
  };

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  useEffect(() => {
    const v = view.current;
    const s = small.current;
    if (!img || !v || !s) return;
    paint(v.getContext("2d")!, img, center.x, center.y, side, v.width);
    paint(s.getContext("2d")!, img, center.x, center.y, side, ICON_SIDE);
  }, [img, center, side]);

  const fitAll = () => {
    if (!img) return;
    setZoom(base / Math.max(img.naturalWidth, img.naturalHeight));
    setCenter({ x: img.naturalWidth / 2, y: img.naturalHeight / 2 });
  };
  const fill = () => {
    if (!img) return;
    setZoom(1);
    setCenter({ x: img.naturalWidth / 2, y: img.naturalHeight / 2 });
  };

  return (
    <Modal title={tr("自定义模式图标", "Custom mode icon")} onClose={onClose}>
      <div className="cropper">
        <label
          className="drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            load(e.dataTransfer.files[0]);
          }}
        >
          <input type="file" accept="image/*" hidden onChange={(e) => load(e.target.files?.[0])} />
          {img ? tr("换一张图片…", "Choose another image…") : tr("选择图片，或把图片拖到这里", "Choose an image, or drop one here")}
        </label>
        {error && <p className="hint err">{error}</p>}
        {img && (
          <div className="crop-body">
            <canvas
              ref={view}
              className="crop-view"
              width={VIEW * dpr}
              height={VIEW * dpr}
              style={{ width: VIEW, height: VIEW }}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                drag.current = { x: e.clientX, y: e.clientY, cx: center.x, cy: center.y };
              }}
              onPointerMove={(e) => {
                const d = drag.current;
                if (!d) return;
                const k = side / VIEW;
                setCenter(clampCenter(d.cx - (e.clientX - d.x) * k, d.cy - (e.clientY - d.y) * k));
              }}
              onPointerUp={() => (drag.current = null)}
              onWheel={(e) => setZoom((z) => Math.min(8, Math.max(0.2, z * (e.deltaY < 0 ? 1.1 : 1 / 1.1))))}
            />
            <div className="crop-side">
              <div className="hint">{tr("拖动图片调整位置，滚轮或滑块缩放。空出来的地方会补成屏幕底色。", "Drag to move, scroll or use the slider to zoom. Empty areas are filled with the screen background.")}</div>
              <input type="range" min={0.2} max={8} step={0.01} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} />
              <div className="row">
                <button onClick={fill}>{tr("填满", "Fill")}</button>
                <button onClick={fitAll}>{tr("完整显示", "Fit whole")}</button>
              </div>
              <div className="hint">{tr("在键盘上的实际效果（24×24）", "Actual size on the keyboard (24×24)")}</div>
              <div className="crop-preview">
                <canvas ref={small} width={ICON_SIDE} height={ICON_SIDE} className="px1" />
              </div>
            </div>
          </div>
        )}
        <div className="row gap-top">
          <span className="spacer" />
          <button onClick={onClose}>{tr("取消", "Cancel")}</button>
          <button
            className="primary"
            disabled={!img}
            onClick={() => small.current && onApply(toRgb565Base64(small.current))}
          >
            {tr("使用这张图", "Use this image")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
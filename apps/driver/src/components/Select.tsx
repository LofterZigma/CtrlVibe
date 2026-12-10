import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";

/** 自绘下拉框。原生 <select> 的展开列表由系统绘制，样式改不了，所以用它代替。
 *  用法和 <select> 一样：子元素写 <option>，onChange 里读 e.target.value。 */
type OptionProps = { value?: string | number; children?: ReactNode; disabled?: boolean };
type Opt = { value: string; label: string; disabled: boolean };

function text(node: ReactNode): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (isValidElement(node)) return text((node as ReactElement<{ children?: ReactNode }>).props.children);
  return "";
}

function parse(children: ReactNode): Opt[] {
  const out: Opt[] = [];
  Children.forEach(children, (c) => {
    if (!isValidElement(c)) return;
    const p = (c as ReactElement<OptionProps>).props;
    const label = text(p.children);
    out.push({ value: p.value !== undefined ? String(p.value) : label, label, disabled: !!p.disabled });
  });
  return out;
}

export function Select({
  value,
  onChange,
  children,
  disabled,
  className,
}: {
  value: string;
  onChange: (e: { target: { value: string } }) => void;
  children: ReactNode;
  disabled?: boolean;
  className?: string;
}) {
  const opts = parse(children);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<{ left: number; top?: number; bottom?: number; width: number; maxH: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const cur = opts.findIndex((o) => o.value === value);

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 8;
    const above = r.top - 8;
    const flip = below < 160 && above > below;
    const maxH = Math.max(100, Math.min(280, flip ? above : below));
    const width = Math.max(r.width, 120);
    const left = Math.max(8, Math.min(r.left, window.innerWidth - width - 8));
    setPos(flip ? { left, bottom: window.innerHeight - r.top + 4, width, maxH } : { left, top: r.bottom + 4, width, maxH });
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  }, [open, place]);

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!btn.current?.contains(t) && !list.current?.contains(t)) setOpen(false);
    };
    const scroll = (e: Event) => {
      if (!list.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", down);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", scroll, true);
    return () => {
      document.removeEventListener("mousedown", down);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", scroll, true);
    };
  }, [open]);

  // 打开时把当前项滚到可见处
  useEffect(() => {
    if (open && active >= 0) list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [open, active, pos]);

  const show = () => {
    setActive(cur >= 0 ? cur : opts.findIndex((o) => !o.disabled));
    setOpen(true);
  };
  const pick = (i: number) => {
    const o = opts[i];
    if (!o || o.disabled) return;
    setOpen(false);
    btn.current?.focus();
    if (o.value !== value) onChange({ target: { value: o.value } });
  };
  const step = (dir: 1 | -1) => {
    let i = active;
    for (let n = 0; n < opts.length; n++) {
      i = (i + dir + opts.length) % opts.length;
      if (!opts[i].disabled) return setActive(i);
    }
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) {
        e.preventDefault();
        show();
      }
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      step(1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      step(-1);
    } else if (e.key === "Home") {
      e.preventDefault();
      setActive(opts.findIndex((o) => !o.disabled));
    } else if (e.key === "End") {
      e.preventDefault();
      setActive(opts.map((o) => o.disabled).lastIndexOf(false));
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`select${open ? " open" : ""}${className ? " " + className : ""}`}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : show())}
        onKeyDown={onKey}
      >
        <span className="select-val">{cur >= 0 ? opts[cur].label : ""}</span>
        <svg className="select-chev" width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
          <path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={list}
            className="select-pop"
            role="listbox"
            style={{ left: pos.left, top: pos.top, bottom: pos.bottom, minWidth: pos.width, maxHeight: pos.maxH }}
          >
            {opts.map((o, i) => (
              <div
                key={o.value + i}
                role="option"
                aria-selected={i === cur}
                aria-disabled={o.disabled || undefined}
                className={`select-opt${i === cur ? " sel" : ""}${i === active ? " act" : ""}${o.disabled ? " dis" : ""}`}
                onMouseEnter={() => !o.disabled && setActive(i)}
                onClick={() => pick(i)}
              >
                <span>{o.label}</span>
                {i === cur && (
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                    <path d="M2.5 6.5 5 9l4.5-5.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                )}
              </div>
            ))}
          </div>,
          document.body
        )}
    </>
  );
}

import { CropOverlay, dragCrop, type Box } from "./CropOverlay";
import HandIcon from "@react-spectrum/s2/icons/Hand";
import MoveIcon from "@react-spectrum/s2/icons/Move";
import CropIcon from "@react-spectrum/s2/icons/Crop";
import BrushIcon from "@react-spectrum/s2/icons/Brush";
import EraseIcon from "@react-spectrum/s2/icons/Erase";
import { useEffect, useRef, useState } from "react";
import { asset, token, type Segment } from "./api";
import "./photo-editor.css";

const icons = {"移动":MoveIcon,"裁切":CropIcon,"补回":BrushIcon,"擦除":EraseIcon,"平移":HandIcon};
type Stroke = { path: string; size: number; erase: boolean };
type Layer = { id:string; name:string; image?:string; opacity:number; visible:boolean; mask: string; box: Box; matrix: string; strokes: Stroke[] };
type Document = {
  layers: Layer[];
  frame: Box;
  exposure: number;
  contrast: number;
  warmth: number;
  inverted: boolean;
  saturation: number;
  hue: number;
};
type Gesture = {
  x: number;
  y: number;
  dx: number;
  dy: number;
  kind: string;
  layer: number;
  stroke?: Stroke;
  crop?: {part:string; start:Box; previous:Box|null};
};
type Props = {
  dark:boolean;
  onToggleTheme:()=>void;
  photo: string;
  name: string;
  width: number;
  height: number;
  segment: Segment | null;
  close: () => void;
  onExport?: () => void;
  onApply?: (changes: Record<string,string>) => Promise<void>;
};
const tools = [["移动","V"],["裁切","C"],["补回","B"],["擦除","E"],["平移","H"]] as const;
function makeDocument(p: Props): Document {
  const frame: Box = [0, 0, p.width, p.height];
  const instances = p.segment?.instances.length
    ? p.segment.instances
    : [{ mask: p.segment?.mask || "", bbox: frame }];
  return {
    frame,
    layers: instances.map((i,index) => ({
      id: String(index), name: p.segment ? "目标 "+(index+1) : p.name, opacity:1, visible:true,
      mask: i.mask,
      box: [...i.bbox] as Box,
      matrix: "matrix(1,0,0,1,0,0)",
      strokes: [],
    })),
    exposure: 0,
    contrast: 1,
    inverted:false, warmth: 0, saturation:1, hue:0,
  };
}
function matrixOf(layer: Layer) {
  return new DOMMatrix(layer.matrix);
}
function bounds(layer: Layer): Box {
  const [x, y, r, b] = layer.box,
    m = matrixOf(layer);
  const pts = [
    [x, y],
    [r, y],
    [r, b],
    [x, b],
  ].map(([a, c]) => m.transformPoint({ x: a, y: c }));
  return [
    Math.min(...pts.map((p) => p.x)),
    Math.min(...pts.map((p) => p.y)),
    Math.max(...pts.map((p) => p.x)),
    Math.max(...pts.map((p) => p.y)),
  ];
}
async function inlineImage(url: string, signal: AbortSignal): Promise<string> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw Error("读取图像失败");
  const blob = await res.blob();
  return new Promise((ok, fail) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => fail(Error("解码失败"));
    r.readAsDataURL(blob);
  });
}
export function PhotoEditor(p: Props) {
  const [doc, setDoc] = useState(() => makeDocument(p)),
    [preview, setPreview] = useState(p.segment ? "遮罩叠色" : "编辑效果");
  const [active, setActive] = useState([0]),
    [mode, setMode] = useState(p.segment ? "补回" : "移动"),
    [size, setSize] = useState(20);
  const [images, setImages] = useState<Record<string, string>>({}),
    [msg, status] = useState("读取图像…"),
    [saving, setSaving] = useState(false);
  const [zoom, setZoom] = useState(1),
    [offset, pan] = useState([0, 0]),
    [draft, setDraft] = useState<Stroke | null>(null);
  const svg = useRef<SVGSVGElement>(null),
    dialog = useRef<HTMLDialogElement>(null);
  const before = useRef<Document[]>([]),
    after = useRef<Document[]>([]);
  const layerBlobs=useRef(new Map<string,Blob>());
  useEffect(()=>()=>{for(const url of layerBlobs.current.keys())URL.revokeObjectURL(url);layerBlobs.current.clear();},[]);
  const gesture = useRef<Gesture | null>(null);
  const [moving, move] = useState([0, 0]),
    [cut, setCut] = useState<Box | null>(null);
  const [fx, fy, w, h] = doc.frame,
    cropBox = cut ?? doc.frame;
  function save(next: Document) {
    status("");
    before.current = [...before.current.slice(-79), doc];
    after.current = [];
    setDoc(next);
  }
  function undo(redo = false) {
    const from = redo ? after : before,
      to = redo ? before : after;
    const next = from.current.pop();
    if (next) {
      status("");
      to.current.push(doc);
      const selection=active.map(i=>next.layers.findIndex(l=>l.id===doc.layers[i]?.id)).filter(i=>i>=0);
      setActive(selection.length ? selection : [0]);
      setDoc(next);
    }
  }
  useEffect(() => {
    dialog.current?.showModal();
    const ac = new AbortController();
    const initial = makeDocument(p);
    const urls = [
      ["photo", asset(p.photo, "edit-source")],
      ...initial.layers
        .filter((l) => l.mask)
        .map((l) => [l.mask, asset(l.mask, "download")]),
    ];
    Promise.all(
      urls.map(async ([key, url]) => [key, await inlineImage(url, ac.signal)]),
    )
      .then((pairs) => {
        if (!ac.signal.aborted) {
          setImages(Object.fromEntries(pairs));
          status("");
        }
      })
      .catch((e) => {
        if (!ac.signal.aborted) status(String(e));
      });
    return () => ac.abort();
  }, [p.photo]);
  function transform(m: DOMMatrix, ids = active) {
    return doc.layers.map((l, i) =>
      ids.includes(i)
        ? { ...l, matrix: m.multiply(matrixOf(l)).toString() }
        : l,
    );
  }
  function scaleSelection(factor: number) {
    if (!active.length) return;
    const boxes = active.map((i) => bounds(doc.layers[i]));
    const cx =
        (Math.min(...boxes.map((b) => b[0])) +
          Math.max(...boxes.map((b) => b[2]))) /
        2,
      cy =
        (Math.min(...boxes.map((b) => b[1])) +
          Math.max(...boxes.map((b) => b[3]))) /
        2;
    save({
      ...doc,
      layers: transform(
        new DOMMatrix().translate(cx, cy).scale(factor).translate(-cx, -cy),
      ),
    });
  }
  function rotate(degrees: number, flip = false) {
    const m = new DOMMatrix()
      .translate(fx + w / 2, fy + h / 2)
      .rotate(degrees)
      .scale(flip ? -1 : 1, 1)
      .translate(-fx - w / 2, -fy - h / 2);
    const frame: Box =
      Math.abs(degrees) === 90
        ? [fx + (w - h) / 2, fy + (h - w) / 2, h, w]
        : doc.frame;
    save({
      ...doc,
      frame,
      layers: transform(
        m,
        doc.layers.map((_, i) => i),
      ),
    });
  }
  function point(e: React.PointerEvent) {
    return new DOMPoint(e.clientX, e.clientY).matrixTransform(
      svg.current!.getScreenCTM()!.inverse(),
    );
  }
  function finish(cancel = false) {
    const g = gesture.current;
    if (!g) return;
    gesture.current = null;
    if (!cancel && g.stroke) {
      const stroke = g.stroke;
      save({
        ...doc,
        layers: doc.layers.map((l, i) =>
          i === g.layer ? { ...l, strokes: [...l.strokes, stroke] } : l,
        ),
      });
    }
    if (!cancel && g.kind === "移动" && (g.dx || g.dy))
      save({
        ...doc,
        layers: transform(new DOMMatrix().translate(g.dx, g.dy)),
      });
    if (cancel && g.crop) setCut(g.crop.previous);
    setDraft(null);
    move([0, 0]);
  }
  function chooseTool(tool:string) {
    setCut(null); setMode(tool);
  }
  function commitCrop() {
    if(cut && cut.some((v,i)=>v!==doc.frame[i])) {
      save({...doc,frame:cut}); setZoom(1); pan([0,0]);
    }
    chooseTool("移动");
  }
  // Refinements stay in source-image coordinates. Composition edits are exported as a separate PNG.
  const maskOnly = doc.frame.every((n,i)=>n === [0,0,p.width,p.height][i]) &&
    doc.layers.every(layer=>matrixOf(layer).isIdentity) &&
    doc.exposure === 0 && doc.contrast === 1 && !doc.inverted && doc.warmth === 0 && doc.saturation===1 && doc.hue===0 &&
    doc.layers.length === (p.segment?.instances.length || 1) &&
    doc.layers.every((l,i)=>l.id===String(i) && l.visible && l.opacity===1 && !l.image);
  const selectedLayer = doc.layers[active[0]];
  function updateLayer(change:Partial<Layer>) {
    save({...doc,layers:doc.layers.map((l,i)=>i===active[0]?{...l,...change}:l)});
  }
  function changeOrder(step:number) {
    const from=active[0], to=from+step;
    if (!selectedLayer || to<0 || to>=doc.layers.length) return;
    const layers=doc.layers.slice();
    [layers[from],layers[to]]=[layers[to],layers[from]];
    save({...doc,layers});setActive([to]);
  }
  async function importLayer(file:File) {
    setSaving(true);
    try {
      const image=await createImageBitmap(file);
      const scale=Math.min(1,p.width/image.width,p.height/image.height);
      const iw=Math.max(1,Math.round(image.width*scale)), ih=Math.max(1,Math.round(image.height*scale));
      let blob:Blob=file;
      try {
        if(iw!==image.width || ih!==image.height || !['image/png','image/jpeg'].includes(file.type)){
          const canvas=document.createElement('canvas');canvas.width=iw;canvas.height=ih;
          canvas.getContext('2d')!.drawImage(image,0,0,iw,ih);
          blob=await new Promise<Blob>((ok,fail)=>canvas.toBlob(b=>b?ok(b):fail(Error('PNG 编码失败'))));
        }
      } finally {image.close();}
      if(!dialog.current)return;
      const url=URL.createObjectURL(blob);
      layerBlobs.current.set(url,blob);
      const layer:Layer={id:crypto.randomUUID(),name:file.name,visible:true,opacity:1,image:url,mask:"",strokes:[],box:[0,0,iw,ih],matrix:new DOMMatrix().translate(fx+(w-iw)/2,fy+(h-ih)/2).toString()};
      save({...doc,layers:[...doc.layers,layer]});setActive([doc.layers.length]);setPreview("编辑效果");
    } catch {status("这张图片无法解码，请使用 PNG、JPEG 或 WebP。");}
    finally {setSaving(false);}
  }
  async function applyMasks() {
    if (!p.onApply || !maskOnly) return;
    setSaving(true);
    try {
      const changes: Record<string,string> = {};
      for (const layer of doc.layers.filter(layer=>layer.strokes.length)) {
        const canvas=document.createElement('canvas');
        canvas.width=p.width; canvas.height=p.height;
        const ctx=canvas.getContext('2d')!;
        const base=new Image(); base.src=images[layer.mask]; await base.decode();
        ctx.drawImage(base,0,0);
        ctx.lineCap='round'; ctx.lineJoin='round';
        for(const stroke of layer.strokes) {
          ctx.strokeStyle=stroke.erase?'black':'white';
          ctx.lineWidth=stroke.size;
          ctx.stroke(new Path2D(stroke.path));
        }
        changes[layer.mask]=canvas.toDataURL('image/png').split(',')[1];
      }
      await p.onApply(changes);
    } catch(e) { status(String(e)); }
    finally { setSaving(false); }
  }
  async function output() {
    if (!svg.current || !images.photo) return;
    setSaving(true);
    try {
      const copy = svg.current.cloneNode(true) as SVGSVGElement;
      copy.querySelectorAll("[data-preview]").forEach((n) => n.remove());
      for(const node of copy.querySelectorAll('image')){
        const blob=layerBlobs.current.get(node.getAttribute('href')||'');
        if(!blob)continue;
        const embedded=await new Promise<string>((ok,fail)=>{
          const reader=new FileReader();reader.onload=()=>ok(String(reader.result));reader.onerror=()=>fail(reader.error);reader.readAsDataURL(blob);
        });
        node.setAttribute('href',embedded);
      }
      copy.setAttribute("viewBox", doc.frame.join(" "));
      copy.setAttribute("width", String(Math.round(w)));
      copy.setAttribute("height", String(Math.round(h)));
      copy.removeAttribute("style");
      const url = URL.createObjectURL(
        new Blob([new XMLSerializer().serializeToString(copy)], {
          type: "image/svg+xml;charset=utf-8",
        }),
      );
      try {
        const im = new Image();
        im.src = url;
        await im.decode();
        const c = document.createElement("canvas");
        c.width = Math.round(w);
        c.height = Math.round(h);
        c.getContext("2d")!.drawImage(im, 0, 0);
        const blob = await new Promise<Blob>((ok, fail) =>
          c.toBlob((b) => (b ? ok(b) : fail(Error("PNG 编码失败")))),
        );
        const name = p.name.replace(/\.[^.]+$/, "") + "-edited.png";
        const res = await fetch(
          "/api/export-edited?batch=" +
            crypto.randomUUID() +
            "&name=" +
            encodeURIComponent(name),
          { method: "POST", headers: { "X-Memivo-Token": token }, body: blob },
        );
        const result = await res.json();
        if (!res.ok) throw Error(result.error);
        status("已保存 " + result.path);
        p.onExport?.();
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      status(String(e));
    } finally {
      setSaving(false);
    }
  }
  const close = () => {
    if (
      !before.current.length ||
      window.confirm("关闭编辑器？未导出的编辑将丢失。")
    )
      p.close();
  };
  const btn = (label: string, act: () => void, disabled = false) => (
    <button type="button" disabled={disabled} onClick={act}>
      {label}
    </button>
  );
  return (
    <dialog
      className="photo-editor" data-theme={p.dark?"dark":"light"}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if(mode==="裁切") chooseTool("移动"); else close();
      }}
      onKeyDown={(e) => {
        if(mode==="裁切" && e.key==="Enter" && !(e.target as HTMLElement).matches("button,input")) {e.preventDefault();commitCrop();return;}
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
          e.preventDefault();
          setCut(null); undo(e.shiftKey);
          return;
        }
        if ((e.target as HTMLElement).matches("input,select,textarea")) return;
        const tool=tools.find(([,key])=>key===e.key.toUpperCase());
        if(tool && !e.ctrlKey && !e.altKey && !e.metaKey){e.preventDefault();chooseTool(tool[0]);return;}
        const delta: Record<string, number[]> = {
          ArrowLeft: [-1, 0],
          ArrowRight: [1, 0],
          ArrowUp: [0, -1],
          ArrowDown: [0, 1],
        };
        if (mode==="移动" && delta[e.key] && active.length) {
          e.preventDefault();
          const [x, y] = delta[e.key],
            step = e.shiftKey ? 10 : 1;
          save({
            ...doc,
            layers: transform(new DOMMatrix().translate(x * step, y * step)),
          });
        }
      }}
    >
      <header>
        <strong>图像编辑</strong>
        <span>{p.name}</span>
        {btn(p.dark?"切换浅色":"切换深色",p.onToggleTheme)}
        {btn("撤销", () => {setCut(null);undo();}, !before.current.length)}
        {btn("重做", () => {setCut(null);undo(true);}, !after.current.length)}
        <button className="pe-export" disabled={saving || !images.photo || Boolean(cut)} onClick={output}>{saving ? "导出中…" : "导出 PNG"}</button>
        {p.onApply && <button title={maskOnly?'将笔刷修改应用到当前分割结果':'构图和调色请导出 PNG；撤销这些操作后可单独应用遮罩'} disabled={saving || Boolean(cut) || !maskOnly || !doc.layers.some(layer=>layer.strokes.length)} onClick={applyMasks}>应用遮罩修整</button>}
        {btn("关闭", close, saving)}
      </header>
      <div className="pe-options" aria-label="工具选项">
        <strong>{mode}</strong>
        {(mode==="擦除"||mode==="补回") ? <>              <label>
                笔刷直径 · {size} px
                <input
                  type="range"
                  min="1"
                  max="240"
                  value={size}
                  onChange={(e) => setSize(+e.target.value)}
                />
              </label>
</> : mode==="移动" ? <>              <div>
                {btn("旋转 90°", () => rotate(90))}
                {btn("水平翻转", () => rotate(0, true))}
                {btn("拉直 −1°", () => rotate(-1))}
                {btn("拉直 +1°", () => rotate(1))}
              </div>
              <div>
                {btn("缩小选区", () => scaleSelection(0.9))}
                {btn("放大选区", () => scaleSelection(1.1))}
                {btn(
                  "左对齐",
                  () => {
                    if (!active.length) return;
                    const x = Math.min(
                      ...active.map((i) => bounds(doc.layers[i])[0]),
                    );
                    save({
                      ...doc,
                      layers: doc.layers.map((l, i) =>
                        active.includes(i)
                          ? transform(
                              new DOMMatrix().translate(x - bounds(l)[0], 0),
                              [i],
                            )[i]
                          : l,
                      ),
                    });
                  },
                  active.length < 2,
                )}
              </div>
</> : mode==="裁切" ? <><output>{Math.round(cropBox[2])} × {Math.round(cropBox[3])} px</output>{btn("应用裁切",commitCrop)}{btn("取消",()=>chooseTool("移动"))}</> : <span>拖动画布，滚轮缩放</span>}
      </div>
      <main>
        <div className="pe-tools" role="toolbar" aria-label="画布工具">
          {tools.map(([tool,key])=>{const Icon=icons[tool];return <button key={key} aria-label={tool} title={tool+" ("+key+")"} aria-keyshortcuts={key} aria-pressed={mode===tool} onClick={()=>chooseTool(tool)}><Icon/><span>{tool}</span></button>})}
        </div>
        <section
          className="pe-stage"
          style={{
            "--stage-background":
              preview === "白底"
                ? "white"
                : preview === "黑底"
                  ? "black"
                  : "var(--editor-stage)",
          } as React.CSSProperties}
        >
          <svg
            ref={svg}
            xmlns="http://www.w3.org/2000/svg"
            tabIndex={0}
            aria-label="图像编辑画布"
            viewBox={[
              fx + w / 2 - w / zoom / 2 + offset[0],
              fy + h / 2 - h / zoom / 2 + offset[1],
              w / zoom,
              h / zoom,
            ].join(" ")}
            onWheel={(e) => {
              const q = new DOMPoint(e.clientX, e.clientY).matrixTransform(
                svg.current!.getScreenCTM()!.inverse(),
              );
              const z = Math.max(
                0.25,
                Math.min(32, zoom * Math.exp(-e.deltaY * 0.0015)),
              );
              pan([
                offset[0] + (q.x - fx - w / 2 - offset[0]) * (1 - zoom / z),
                offset[1] + (q.y - fy - h / 2 - offset[1]) * (1 - zoom / z),
              ]);
              setZoom(z);
            }}
            onPointerDown={(e) => {
              if (!images.photo || gesture.current || e.button > 1) return;
              const q = point(e),
                kind = e.button === 1 || mode === "平移" ? "平移" : mode;
              if (!active.length && kind !== "裁切" && kind !== "平移") return;
              svg.current!.focus();
              svg.current!.setPointerCapture(e.pointerId);
              const g = (gesture.current = {
                x: q.x,
                y: q.y,
                dx: 0,
                dy: 0,
                kind,
                layer: active[0],
              } as Gesture);
              if(kind==="裁切") g.crop={part:(e.target as Element).getAttribute("data-crop")||"new",start:cropBox,previous:cut};
              if (kind === "补回" || kind === "擦除") {
                const pt = matrixOf(doc.layers[g.layer])
                  .inverse()
                  .transformPoint(q);
                g.stroke = {
                  path: "M " + pt.x + " " + pt.y + " l .001 0",
                  size,
                  erase: kind === "擦除" || e.altKey,
                };
                setDraft(g.stroke);
              }
            }}
            onPointerMove={(e) => {
              const g = gesture.current;
              if (!g) return;
              const q = point(e);
              g.dx = q.x - g.x;
              g.dy = q.y - g.y;
              if (g.stroke) {
                const pt = matrixOf(doc.layers[g.layer])
                  .inverse()
                  .transformPoint(q);
                g.stroke = {
                  ...g.stroke,
                  path: g.stroke.path + " L " + pt.x + " " + pt.y,
                };
                setDraft(g.stroke);
              } else if (g.kind === "平移")
                pan([offset[0] - g.dx, offset[1] - g.dy]);
              else if (g.kind === "移动") move([g.dx, g.dy]);
              else if (g.crop && (g.dx || g.dy)) setCut(dragCrop(doc.frame,g.crop.start,g.crop.part,q.x,q.y,g.dx,g.dy));
            }}
            onPointerUp={() => finish()}
            onPointerCancel={() => finish(true)}
          >
            <defs>
              <image
                id="pe-photo"
                href={images.photo}
                width={p.width}
                height={p.height}
              />
              <filter id="pe-grade" colorInterpolationFilters="sRGB">
                <feComponentTransfer>
                  {(["R", "G", "B"] as const).map((ch, i) => {
                    const Fn = (
                      { R: "feFuncR", G: "feFuncG", B: "feFuncB" } as const
                    )[ch];
                    return (
                      <Fn
                        key={ch}
                        type="linear"
                        slope={
                          2 ** doc.exposure *
                          doc.contrast *
                          (1 + (1 - i) * doc.warmth)
                        }
                        intercept={(1 - doc.contrast) / 2}
                      />
                    );
                  })}
                </feComponentTransfer>
                {doc.inverted && <feComponentTransfer>
                  <feFuncR type="linear" slope="-1" intercept="1"/><feFuncG type="linear" slope="-1" intercept="1"/><feFuncB type="linear" slope="-1" intercept="1"/>
                </feComponentTransfer>}
                <feColorMatrix type="saturate" values={String(doc.saturation)}/>
                <feColorMatrix type="hueRotate" values={String(doc.hue)}/>
              </filter>
              {doc.layers.map((l, i) => (
                <mask
                  key={i}
                  id={"pe-mask" + i}
                  maskUnits="userSpaceOnUse"
                  x={0}
                  y={0}
                  width={p.width}
                  height={p.height}
                >
                  {l.mask ? (
                    <image
                      href={images[l.mask]}
                      width={p.width}
                      height={p.height}
                    />
                  ) : (
                    <rect width={p.width} height={p.height} fill="white" />
                  )}
                  {[
                    ...l.strokes,
                    ...(draft && gesture.current?.layer === i ? [draft] : []),
                  ].map((s, k) => (
                    <path
                      key={k}
                      d={s.path}
                      stroke={s.erase ? "black" : "white"}
                      strokeWidth={s.size}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      fill="none"
                    />
                  ))}
                </mask>
              ))}
              <clipPath id="pe-frame"><rect x={fx} y={fy} width={w} height={h}/></clipPath>
            </defs>
            <g clipPath="url(#pe-frame)">
            {preview === "遮罩叠色" && (
              <use data-preview="" href="#pe-photo" opacity=".35" />
            )}
            {doc.layers.map((l, i) => (
              <g
                key={i}
                display={l.visible ? undefined : "none"} opacity={l.opacity}
                transform={
                  (active.includes(i)
                    ? "translate(" + moving.join(" ") + ") "
                    : "") + l.matrix
                }
              >
                <g mask={"url(#pe-mask" + i + ")"}>
                  {l.image ? <image href={l.image} width={l.box[2]} height={l.box[3]} filter="url(#pe-grade)" /> : <use href="#pe-photo" filter="url(#pe-grade)" />}
                  {preview === "遮罩叠色" && (
                    <rect
                      data-preview=""
                      width={p.width}
                      height={p.height}
                      fill="#11b99e"
                      opacity=".28"
                    />
                  )}
                </g>
              </g>
            ))}
            {preview === "原图" && <use data-preview="" href="#pe-photo" />}
            </g>
            {mode==="裁切" && <CropOverlay frame={doc.frame} box={cropBox} adjusted={!!cut}/>}
          </svg>
        </section>
        <aside>
          <h2>图像调整</h2>
              {(
                [
                  ["曝光", "exposure", -2, 2],
                  ["饱和度", "saturation", 0, 2],
                  ["色相", "hue", -180, 180],
                  ["对比度", "contrast", 0.1, 2],
                  ["白平衡 · 冷暖", "warmth", -0.4, 0.4],
                ] as const
              ).map(([label, key, min, max]) => (
                <label className="pe-adjust" key={key}>
                  <span>{label}</span><span className="pe-value">{doc[key].toFixed(2)}</span>
                  <input
                    type="range"
                    min={min}
                    max={max}
                    step={key==="hue"?1:.05}
                    value={doc[key]}
                    onChange={(e) => save({ ...doc, [key]: +e.target.value })}
                  />
                </label>
              ))}
              <div><button aria-pressed={doc.inverted} onClick={()=>save({...doc,inverted:!doc.inverted})}>反相</button>
              {btn("重置调色", () =>
                save({ ...doc, exposure: 0, contrast: 1, warmth: 0, saturation:1,hue:0,inverted:false }),
              )}
              </div>
          <h2>图层</h2>
              <label className="pe-import">置入图片<input aria-label="置入图片" type="file" accept="image/png,image/jpeg,image/webp" disabled={saving} onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void importLayer(f);}}/></label>
              <div className="pe-layer-stack" role="group" aria-label="图层列表">
                {doc.layers.map((layer,i)=>({layer,i})).reverse().map(({layer,i})=>
                  <button key={layer.id} aria-pressed={active.includes(i)} title={layer.name+" · Ctrl 点击多选"}
                    onClick={e=>setActive(mode==="移动" && (e.ctrlKey||e.metaKey)
                      ? active.includes(i)?active.filter(n=>n!==i):[i,...active]
                      : [i])}>
                    <img alt="" src={layer.image||images[layer.mask]||images.photo}/>
                    <span>{layer.name}</span>{!layer.visible && <small>已隐藏</small>}
                  </button>)}
              </div>
              {selectedLayer && <>
                <label>不透明度 · {Math.round(selectedLayer.opacity*100)}%<input type="range" min="0" max="100" value={Math.round(selectedLayer.opacity*100)} onChange={e=>updateLayer({opacity:+e.target.value/100})}/></label>
                <label><input type="checkbox" checked={selectedLayer.visible} onChange={e=>updateLayer({visible:e.target.checked})}/> 显示图层</label>
                <div>{btn("上移一层",()=>changeOrder(1),active[0]===doc.layers.length-1)}{btn("下移一层",()=>changeOrder(-1),active[0]===0)}</div>
                {btn("删除图层",()=>{save({...doc,layers:doc.layers.filter((_,i)=>i!==active[0])});setActive([0]);},doc.layers.length===1)}
              </>}

        </aside>
      </main>
      <div className="pe-viewbar" aria-label="画布预览">{["编辑效果","原图","遮罩叠色","黑底","白底"].map(v=><button key={v} aria-pressed={preview===v} onClick={()=>setPreview(v)}>{v}</button>)}          {btn("适应画布", () => {
            setZoom(1);
            pan([0, 0]);
          })}
</div>
      <footer role="status">
        {msg ||
          Math.round(w) + " × " + Math.round(h) + " px　·　滚轮缩放，中键平移"}
      </footer>
    </dialog>
  );
}

export type Box = [number, number, number, number];
const handles = [
  ["nw",0,0],["n",.5,0],["ne",1,0],["e",1,.5],
  ["se",1,1],["s",.5,1],["sw",0,1],["w",0,.5]
] as const;
const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n));

export function dragCrop(frame:Box,start:Box,part:string,x:number,y:number,dx:number,dy:number):Box {
  const [fx,fy,w,h]=frame, [sx,sy,sw,sh]=start;
  const right=fx+w,bottom=fy+h;
  if(part==="move") return [clamp(sx+Math.round(dx),fx,right-sw),clamp(sy+Math.round(dy),fy,bottom-sh),sw,sh];
  const px=clamp(Math.round(x),fx,right), py=clamp(Math.round(y),fy,bottom);
  if(part==="new") {
    const ax=clamp(Math.round(x-dx),fx,right-1), ay=clamp(Math.round(y-dy),fy,bottom-1);
    return [Math.min(ax,px),Math.min(ay,py),Math.max(1,Math.abs(px-ax)),Math.max(1,Math.abs(py-ay))];
  }
  const left=part.includes("w")?clamp(px,fx,sx+sw-1):sx;
  const top=part.includes("n")?clamp(py,fy,sy+sh-1):sy;
  return [left,top,(part.includes("e")?clamp(px,sx+1,right):sx+sw)-left,
    (part.includes("s")?clamp(py,sy+1,bottom):sy+sh)-top];
}

export function CropOverlay({frame,box,adjusted}:{frame:Box;box:Box;adjusted:boolean}) {
  const [fx,fy,fw,fh]=frame,[x,y,w,h]=box;
  const guide=[1/3,2/3].map(t=>"M"+(x+t*w)+" "+y+"v"+h+" M"+x+" "+(y+t*h)+"h"+w).join(" ");
  return <g data-preview="" aria-label="裁切边框" className="pe-crop">
    <path d={`M${fx} ${fy}h${fw}v${fh}h${-fw}z M${x} ${y}h${w}v${h}h${-w}z`} fillRule="evenodd" fill="#101318" opacity=".64" pointerEvents="none"/>
    <rect data-crop={adjusted?"move":"new"} x={x} y={y} width={w} height={h} fill="transparent" stroke="#151820" strokeWidth="3" vectorEffect="non-scaling-stroke" style={{cursor:adjusted?"move":"crosshair"}}/>
    <rect x={x} y={y} width={w} height={h} fill="none" stroke="white" vectorEffect="non-scaling-stroke" pointerEvents="none"/>
    {[["#171b22",2.5],["white",1]] .map(([color,width])=><path key={color} d={guide} stroke={String(color)} strokeWidth={width} opacity=".7" vectorEffect="non-scaling-stroke" pointerEvents="none"/>)}
    {handles.map(([part,u,v])=><g key={part} transform={`translate(${x+w*u} ${y+h*v})`}>
      {[["#23272c",10],["white",7]].map(([color,width])=><path key={color} d="M-.0001 0h.0002" stroke={String(color)} strokeWidth={width} strokeLinecap="square" vectorEffect="non-scaling-stroke" pointerEvents="none"/>)}
      <path data-crop={part} d="M-.0001 0h.0002" stroke="transparent" strokeLinecap="square" strokeWidth="20" vectorEffect="non-scaling-stroke" pointerEvents="stroke" style={{cursor:part+"-resize"}}/>
    </g>)}
  </g>;
}


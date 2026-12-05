import {PhotoEditor} from './PhotoEditor';
import {GpuMemory} from './GpuMemory';
import {EngineControls} from './EngineControls';
import {ExecutionStatus} from './ExecutionStatus';
import {ImageDropZone} from './ImageDropZone';
import {TaskDiagnostics} from './LogPanel';
import {ImageViewport} from './ImageViewport';
import {FaceModelChoice} from './FaceModelChoice';
import {ModelSettings} from './ModelSettings';
import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Provider, Button, ActionButton, Text, SearchField, Picker, PickerItem, TextField, NumberField, ProgressBar, ProgressCircle, DialogContainer, Dialog, Heading, Content, ButtonGroup, Divider, StatusLight, Slider, SegmentedControl, SegmentedControlItem, CardView, AssetCard, CardPreview, Image as SpectrumImage } from '@react-spectrum/s2';
import FolderOpen from '@react-spectrum/s2/icons/FolderOpen';
import TargetIcon from '@react-spectrum/s2/icons/Target';
import TagIcon from '@react-spectrum/s2/icons/Tag';
import MoreIcon from '@react-spectrum/s2/icons/More';
import ImageIcon from '@react-spectrum/s2/icons/Image';
import People from '@react-spectrum/s2/icons/PeopleGroup';
import Settings from '@react-spectrum/s2/icons/Settings';
import Play from '@react-spectrum/s2/icons/Play';
import Add from '@react-spectrum/s2/icons/Add';
import Export from '@react-spectrum/s2/icons/Export';
import Checkmark from '@react-spectrum/s2/icons/Checkmark';
import Close from '@react-spectrum/s2/icons/Close';
import Undo from '@react-spectrum/s2/icons/Undo';
import MagicWand from '@react-spectrum/s2/icons/MagicWand';
import Clock from '@react-spectrum/s2/icons/Clock';
import ChevronLeft from '@react-spectrum/s2/icons/ChevronLeft';
import ChevronRight from '@react-spectrum/s2/icons/ChevronRight';
import { api, asset, type State, type Config, type EditTarget, type Photo } from './api';
import { style } from '@react-spectrum/s2/style' with { type: 'macro' };
import './style.css';
import {DatasetWorkspace} from './DatasetWorkspace';
import {TrainingWorkspace} from './TrainingWorkspace';
import {FeatureCenter} from './FeatureCenter';
import {DetectionWorkspace} from './DetectionWorkspace';
import {LanguageProvider, useI18n, languages, isLocale, type Locale} from './i18n';
const fullWidth = style({ width: 'full' });
const galleryStyle = style({ position: 'absolute', inset: 0, width: 'full', height: 'full' });
const dividerSpacing = style({ marginY: 20 });
const labels: Record<string, string> = { matched: '自动匹配', confirmed: '已确认', rejected: '不归档', review: '待审核', unknown: '未知人物' };
const emptyTask = { state: 'idle', kind: '', done: 0, total: 0, message: '准备就绪' };
type Modal = 'face-settings' | 'import' | 'person' | 'settings' | 'export' | 'album-export' | 'album-note' | 'album-delete' | 'open' | 'save-segment' | 'save-detection' | 'image' | null;
type Mark = {
    type: 'point' | 'box';
    values: number[];
    label: number;
};
function showContextMenu(menu: HTMLDivElement, event: React.MouseEvent) {
    event.preventDefault();
    menu.showPopover();
    const bounds = menu.getBoundingClientRect();
    const anchor=event.currentTarget.getBoundingClientRect();
    const keyboard=event.detail===0 && event.clientX===0 && event.clientY===0;
    menu.style.left = Math.max(4, Math.min(keyboard?anchor.left:event.clientX, innerWidth - bounds.width - 4))+'px';
    menu.style.top = Math.max(4, Math.min(keyboard?anchor.bottom:event.clientY, innerHeight - bounds.height - 4))+'px';
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
}

function WorkspaceNav({label, current, children}: {label: string; current: string; children: React.ReactNode}) {
    const ref = useRef<HTMLElement>(null);
    React.useLayoutEffect(() => {
        const nav = ref.current!;
        const buttons = nav.querySelectorAll<HTMLButtonElement>('.nav-item');
        const active = nav.querySelector<HTMLButtonElement>('[aria-current="page"]');
        if (!active) {delete nav.dataset.measured;return;}
        function measure() {
            if (!active) return;
            nav.style.setProperty('--nav-y', active.offsetTop + 'px');
            nav.style.setProperty('--nav-height', active.offsetHeight + 'px');
            nav.dataset.measured = 'true';
        }
        measure();
        const observer = new ResizeObserver(measure);
        buttons.forEach(button => observer.observe(button));
        return () => observer.disconnect();
    }, [current, label]);
    return <nav ref={ref} className="workspace-nav" aria-label={label}>{children}</nav>;
}
function App() {
    const [editTarget, setEditTarget] = useState<EditTarget | null>(null);
    const [menuPhoto, setMenuPhoto] = useState<Photo | null>(null);
    const manualAlbumSync = useRef(false);
    const albumMenu = useRef<HTMLDivElement>(null);
    const [menuPerson,setMenuPerson]=useState('');
    const photoMenu = useRef<HTMLDivElement>(null);
    function openPhoto(photo: Photo, masks: EditTarget['segment'] = null) {
        if (photo.width && photo.height) {
            setEditTarget({photo:photo.id, name:photo.name, width:photo.width, height:photo.height, segment:masks});
        } else {
            const image = new Image();
            image.onload = () => setEditTarget({photo:photo.id, name:photo.name, width:image.naturalWidth, height:image.naturalHeight, segment:masks});
            image.onerror = () => setError(t('读取图像失败'));
            image.src = asset(photo.id, 'edit-source');
        }
    }
    const {locale, setLocale, t} = useI18n();
    const [state, setState] = useState<State | null>(null);
    const [tab, setTab] = useState('library');
    const [modal, setModalState] = useState<Modal>(null);
    const [modalVersion, setModalVersion] = useState(0);
    const setModal = (next: Modal) => {
        if (next) setModalVersion(version => version + 1);
        setModalState(next);
    };
    const [error, setError] = useState('');
    const [notice, updateNotice] = useState<{message:string}|null>(null);
    const setNotice = (message:string) => updateNotice(message ? {message} : null);
    useEffect(() => {
        if (!notice) return;
        const timer = window.setTimeout(() => updateNotice(null), 4000);
        return () => window.clearTimeout(timer);
    }, [notice]);
    const [query, setQuery] = useState('');
    const [filter, setFilter] = useState('all');
    const [person, setPerson] = useState('');
    const [selected, setSelected] = useState('');
    const [pickingFaces,setPickingFaces]=useState(false);
    const [facePoint,setFacePoint]=useState<{id:string,x:number,y:number}|null>(null);
    const [personNote,setPersonNote]=useState('');
    const [faceIndex, setFaceIndex] = useState(0);
    const [identity, setIdentity] = useState('');
    const [page, setPage] = useState(0);
    const [dark, setDark] = useState(localStorage.getItem('sf-theme') === 'dark');
    const [refreshing, setRefreshing] = useState(false);
    const [marks, setMarks] = useState<Mark[]>([]);
    const markUndo=useRef<Mark[][]>([]),markRedo=useRef<Mark[][]>([]);
    const changeMarks=(next:Mark[])=>{markUndo.current=[...markUndo.current.slice(-49),marks];markRedo.current=[];setMarks(next);};
    const undoMarks=()=>{const previous=markUndo.current.pop();if(previous){markRedo.current.push(marks);setMarks(previous);}};
    const redoMarks=()=>{const next=markRedo.current.pop();if(next){markUndo.current.push(marks);setMarks(next);}};
    const pendingDrop=useRef<Set<string>|null>(null);
    const [mode, setMode] = useState('point');
    const [prompt, setPrompt] = useState('');
    const [opacity, setOpacity] = useState(.8);
    const [samConf, setSamConf] = useState(.3);
    const [samIou, setSamIou] = useState(.7);
    const [segmentView,setSegmentView]=useState('overlay');
    const [dimensions, setDimensions] = useState([1, 1]);
    const drag = useRef<number[] | null>(null);
    const [draftBox, setDraftBox] = useState<number[] | null>(null);
    const busy = state?.task.state === 'running';
    useEffect(()=>{
        if(!manualAlbumSync.current || !state || state.task.state==='running')return;
        if(state.task.kind==='识别图像分类' && state.task.state==='completed')setNotice(state.task.message);
        manualAlbumSync.current=false;
        if(state.task.state==='completed' && state.task.kind==='人物识别')setNotice(t(state.task.message));
    },[state]);
    const task = state?.task || emptyTask;
    const photos = state?.photos || [];
    const config = state?.config;
    const names = Object.keys(config?.references || {});
    const albums=React.useMemo(()=>{
        const index=new Map<string,{photos:Photo[],cover:Photo,confirmed:boolean}>();
        for(const photo of photos){
            for(const face of [...photo.faces,...(photo.appearance||[]).filter(b=>b.status!=='rejected').map(b=>({identity:b.name,status:b.status}))]){
                if(!face.identity)continue;
                const confirmed=face.status==='confirmed';
                const entry=index.get(face.identity);
                if(!entry){index.set(face.identity,{photos:[photo],cover:photo,confirmed});continue;}
                if(entry.photos[entry.photos.length-1]!==photo)entry.photos.push(photo);
                if(confirmed&&!entry.confirmed){entry.cover=photo;entry.confirmed=true;}
            }
        }
        return index;
    },[photos]);
    const photo = photos.find(p => p.id === selected);
    useEffect(() => {
        if ((tab === 'detect' || tab === 'segment') && !photo && photos.length) setSelected(photos[0].id);
    }, [tab, photo?.id, photos[0]?.id]);
    useEffect(() => { if (!photos.some(p => p.id === selected)) setSelected(photos[0]?.id || ''); }, [state?.config.source]);
    useEffect(()=>{if(pendingDrop.current&&state?.task.state!=='running'){const added=photos.find(p=>!pendingDrop.current!.has(p.id));if(added)setSelected(added.id);pendingDrop.current=null;}},[state]);
    const refreshRequests = useRef({issued:0, applied:0, pending:0});
    const refresh = async (poll = false, taskOnly=false) => {
        const requests = refreshRequests.current;
        if(poll && requests.pending) return;
        const request = ++requests.issued; requests.pending++;
        try {
            if(taskOnly){
                const task=await api<State['task']>('task-status');
                if(task.state==='running'){
                    if(request>requests.applied){
                        requests.applied=request;
                        setState(prev=>prev?{...prev,task}:prev);
                    }
                    return;
                }
            }
            const next = await api<State>('state');
            if(request > requests.applied) {
                requests.applied = request; setState(next);
                if(isLocale(next.preferences?.language)) setLocale(next.preferences.language);
            }
        } finally { requests.pending--; }
    };
    useEffect(() => { refresh().catch(e => setError(e.message)); }, []);
    useEffect(() => { if (!busy)
        return; const id = setInterval(() => refresh(true,true).catch(e => setError(e.message)), state?.task.kind==='目标检测'?150:900); return () => clearInterval(id); }, [busy,state?.task.kind]);
    useEffect(() => { setPage(0); }, [filter, person, query]);
    useEffect(()=>{if(state?.task.state==='failed')setError(state.task.error||state.task.message);},[state?.task.state,state?.task.error]);
    useEffect(() => { setMarks([]); markUndo.current=[];markRedo.current=[];drag.current=null;setDraftBox(null); setFaceIndex(-1); setIdentity(''); setPrompt(''); setDimensions([photo?.width||1,photo?.height||1]); }, [selected]);
    useEffect(() => { setIdentity(photo?.faces[faceIndex]?.identity || ''); }, [faceIndex, selected, photo?.faces[faceIndex]?.identity]);
    const noteOwner=photo?.faces[faceIndex]?.identity;
    const savedNote=(noteOwner && config?.person_notes?.[noteOwner]) || '';
    useEffect(()=>setPersonNote(savedNote),[savedNote,noteOwner,selected,faceIndex]);
    useEffect(()=>{
        if(pickingFaces && !busy && !refreshing && !facePoint && photo?.faces.length===1)setFaceIndex(0);
    },[pickingFaces,busy,refreshing,facePoint,photo?.faces.length]);
    const chosen=photo?.faces[faceIndex];
    const reference=chosen && photo && Object.values(config?.reference_faces||{}).some(boxes=>{
        const stored=boxes[photo.path];
        return stored && stored.every((v,i)=>v===(chosen.reference_box||chosen.bbox)[i]);
    });
    const detectOnSelect=useRef(false);
    const [setupPhoto,setSetupPhoto]=useState('');
    const faceEngineReady=state?.runtimes.engines.some(e=>e.id==='face'&&e.available) || (state?.dependencies.onnxruntime && state.dependencies.cv2);
    const missingFaceRole=(['detector','recognition'] as const).find(role=>{
      const key=(path:string)=>path.replaceAll('\\','/').toLowerCase();
      const path=key(state?.config[role]||'');
      return !state?.models.items[role].some(item=>key(item.path)===path) &&
        !state?.models.models.some(m=>m.role===role && m.mode==='download' && key(state.models.root+'/'+m.relative)===path);
    });
    const faceReady=faceEngineReady&&!missingFaceRole;
    useEffect(()=>{
        if(tab!=='features'||!setupPhoto||!faceReady||busy||modal||!photos.some(p=>p.id===setupPhoto))return;
        setSetupPhoto('');setTab('library');setSelected(setupPhoto);setPickingFaces(true);
        trigger('recognize',{id:setupPhoto});
    },[tab,setupPhoto,faceReady,busy,modal]);
    useEffect(()=>{if(tab!=='features')setSetupPhoto('');},[tab]);
    const startMarking=()=>{
      setFacePoint(null);
      setFaceIndex(-1);
      setBodyMode(false);setPickingFaces(true);
      if(photo && !faceReady){
        setNotice(t(missingFaceRole?(missingFaceRole==='detector'?'请选择可用的人脸检测模型。':'请选择可用的人物识别模型。'):'已选择模型，请先安装人物识别引擎。'));
        setSetupPhoto(photo.id);setTab('features');return;
      }
      if(photo)trigger('recognize',{id:photo.id});
    };
    useEffect(()=>{
      if(!pickingFaces || !facePoint || facePoint.id!==photo?.id || !photo.processed)return;
      const {x,y}=facePoint;
      const hit=photo.faces.findIndex(({bbox:[l,t,r,b]})=>x>=l && x<=r && y>=t && y<=b);
      setFaceIndex(hit);
    },[facePoint,photo,pickingFaces]);
    useEffect(()=>{
      setFacePoint(null);
      if(detectOnSelect.current){detectOnSelect.current=false;startMarking();}
      else setPickingFaces(false);
    },[selected]);
    useEffect(() => { localStorage.setItem('sf-theme', dark ? 'dark' : 'light'); }, [dark]);
    const act = async (route: string, data: unknown = {}, message = '') => {
        setError('');
        if(route==='import-drop')pendingDrop.current=new Set(photos.map(p=>p.id));
        if(route==='segment'||route==='detect')setNotice('');
        setRefreshing(true);
        try {
            const result = await api(route, data);
            await refresh();
            if (result?.path) setNotice(t('已保存到：{0}',[result.path]));
            else if (message) setNotice(message);
            return result;
        }
        catch (e) {
            setError((e as Error).message);
            if(route==='import-drop')pendingDrop.current=null;
            throw e;
        }
        finally {
            setRefreshing(false);
        }
    };
    const trigger = (route: string, data: unknown = {}, message = '') => { void act(route, data, message).catch(() => { }); };

    function openClassified(name:string, resultFilter:string) {
        setPerson(name);setFilter(resultFilter);setQuery('');setPage(0);setSelected('');setTab('library');
    }
    const albumPhotos = person ? (albums.get(person)?.photos||[]) : photos;
    const accepted=(p:Photo)=>p.faces.some(f=>f.identity&&(!person||person===f.identity))||(p.appearance||[]).some(b=>b.status==='confirmed'&&(!person||person===b.name));
    const pending=(p:Photo)=>(p.appearance||[]).some(b=>b.status==='pending'&&(!person||person===b.name))||(!person&&p.faces.some(f=>['review','unknown'].includes(f.status)));
    const reviewCount=albumPhotos.filter(pending).length;
    const processed=React.useMemo(()=>photos.filter(p=>p.processed).length,[photos]);
    const matched=albumPhotos.filter(accepted).length;
    const filtered = React.useMemo(()=>albumPhotos.filter(p => p.name.toLowerCase().includes(query.toLowerCase()) && (filter === 'all' || filter === 'review' && pending(p) || filter === 'matched' && accepted(p) || filter === 'unprocessed' && !p.processed || filter === 'empty' && p.processed && !p.faces.length && !p.error || filter === 'failed' && !!p.error)),[albumPhotos,query,filter,person]);
    const totalPages = Math.max(1, Math.ceil(filtered.length / 48));
    const currentPage = Math.min(page, totalPages - 1);
    const getPoint = (e: React.PointerEvent<SVGSVGElement>) => {
        const rect = e.currentTarget.getBoundingClientRect();
        return [Math.max(0, Math.min(dimensions[0] - 1, (e.clientX - rect.left) / rect.width * dimensions[0])), Math.max(0, Math.min(dimensions[1] - 1, (e.clientY - rect.top) / rect.height * dimensions[1]))];
    };
    const drawStart = (e: React.PointerEvent<SVGSVGElement>) => {
        if (busy || mode === 'text')
            return;
        if (e.button !== 0 || mode === 'view') return;
        const values = getPoint(e);
        if (mode === 'box') {
            drag.current = values;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDraftBox([...values, ...values]);
        }
        else
            changeMarks([...marks, { type: 'point', values, label: mode === 'negative' ? 0 : 1 }]);
    };
    const drawEnd = (e: React.PointerEvent<SVGSVGElement>) => {
        if (e.button!==0 || !drag.current)
            return;
        const [x, y] = getPoint(e), [a, b] = drag.current;
        if (Math.abs(x - a) > 2 && Math.abs(y - b) > 2)
            changeMarks([...marks, { type: 'box', values: [Math.min(x, a), Math.min(y, b), Math.max(x, a), Math.max(y, b)], label: 1 }]);
        drag.current = null;
        setDraftBox(null);
    };
    const renderBox = (values: number[], key: number | string, color: string, fill='none') => <rect key={key} x={values[0]} y={values[1]} width={values[2] - values[0]} height={values[3] - values[1]} stroke={color} strokeWidth={2} vectorEffect="non-scaling-stroke" fill={fill}/>;
    const segment=state?.segment?.photo===selected?state.segment:null;
    useEffect(()=>{if(segment)setSegmentView('overlay');},[segment?.overlay]);
    const markLayer=<svg className="image-overlay annotation-overlay" viewBox={`0 0 ${dimensions[0]} ${dimensions[1]}`} aria-label={t('图像标记画布')}
      onContextMenu={event=>{
        event.preventDefault();if(busy)return;
        if(drag.current){drag.current=null;setDraftBox(null);return;}
        const rect=event.currentTarget.getBoundingClientRect();
        const px=(event.clientX-rect.left)/rect.width*dimensions[0],py=(event.clientY-rect.top)/rect.height*dimensions[1];
        let target=-1,distance=13;
        marks.forEach((mark,index)=>{if(mark.type==='point'){const d=Math.hypot((px-mark.values[0])*rect.width/dimensions[0],(py-mark.values[1])*rect.height/dimensions[1]);if(d<distance){distance=d;target=index;}}});
        if(target<0)for(let i=marks.length-1;i>=0;i--){const m=marks[i],v=m.values;if(m.type==='box'&&px>=v[0]&&px<=v[2]&&py>=v[1]&&py<=v[3]){target=i;break;}}
        if(target>=0)changeMarks(marks.filter((_,i)=>i!==target));
      }} onPointerDown={drawStart} onPointerUp={drawEnd} onPointerCancel={()=>{drag.current=null;setDraftBox(null);}}
      onPointerMove={event=>{if(drag.current)setDraftBox([...drag.current,...getPoint(event)]);}}>
      {marks.map((m,i)=>m.type==='box'?renderBox(m.values,i,'#8bc9ff'):<circle key={i} cx={m.values[0]} cy={m.values[1]} r="calc(5px / var(--image-scale, 1))" fill={m.label?'#59dca2':'#ff8181'} stroke="white" strokeWidth="1.5" vectorEffect="non-scaling-stroke"/>)}
      {draftBox&&renderBox([Math.min(draftBox[0],draftBox[2]),Math.min(draftBox[1],draftBox[3]),Math.max(draftBox[0],draftBox[2]),Math.max(draftBox[1],draftBox[3])],'draft','#8bc9ff')}
    </svg>;
    const [bodyMode,setBodyMode]=useState(false);
    const [bodyBox,setBodyBox]=useState<number[]|null>(null);
    const bodyStart=useRef<number[]|null>(null);
    useEffect(()=>{setBodyBox(null);setBodyMode(false);bodyStart.current=null;},[selected]);
    const bodyPoint=(e:React.PointerEvent<SVGSVGElement>)=>{
      const m=e.currentTarget.getScreenCTM();
      if(!m||!photo)return [0,0];
      const q=new DOMPoint(e.clientX,e.clientY).matrixTransform(m.inverse());
      return [Math.round(Math.max(0,Math.min(photo.width||0,q.x))),Math.round(Math.max(0,Math.min(photo.height||0,q.y)))];
    };
    const [bodyName,setBodyName]=useState('');
    const bodyChoices=(photo?.appearance_choices||[]).filter(c=>state?.preferences.use_appearance!==false
      && (!person||c.name===person) && !photo?.appearance_anchors?.some(a=>a.name===c.name)
      && !photo?.appearance?.some(b=>b.name===c.name&&b.manual&&b.status==='confirmed'));
    const imageStage=()=>photo&&<div className="image-stage"><img className="main-photo" src={asset(photo.id,'preview')} alt={photo.name}/>
      <svg className="image-overlay" viewBox={`0 0 ${photo.width||dimensions[0]} ${photo.height||dimensions[1]}`} aria-label={t('人脸位置')} style={bodyMode||pickingFaces?{pointerEvents:'auto',cursor:'crosshair',touchAction:'none'}:undefined}
        onPointerDown={e=>{if(!bodyMode)return;bodyStart.current=bodyPoint(e);setBodyBox(null);e.currentTarget.setPointerCapture(e.pointerId);}}
        onPointerMove={e=>{if(!bodyStart.current)return;const [x,y]=bodyStart.current,[a,b]=bodyPoint(e);setBodyBox([Math.min(x,a),Math.min(y,b),Math.max(x,a),Math.max(y,b)]);}}
        onPointerCancel={()=>{bodyStart.current=null;setBodyBox(null);}}
        onPointerUp={e=>{if(!bodyStart.current)return;const [x,y]=bodyStart.current,[a,b]=bodyPoint(e);bodyStart.current=null;setBodyBox([Math.min(x,a),Math.min(y,b),Math.max(x,a),Math.max(y,b)]);}}
        onClick={e=>{
          if(bodyMode||!pickingFaces)return;
          const matrix=e.currentTarget.getScreenCTM();if(!matrix)return;
          const {x,y}=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());
          setFacePoint({id:photo.id,x,y});
          if((!photo.processed||photo.error)&&!busy&&!refreshing)trigger('recognize',{id:photo.id});
        }}>
      {bodyMode&&bodyBox&&renderBox(bodyBox,'query','#106cff')}
      {pickingFaces&&facePoint?.id===photo.id&&<circle cx={facePoint.x} cy={facePoint.y} r={Math.max(3,(photo.width||600)/100)} fill="#2788ff" stroke="white" vectorEffect="non-scaling-stroke"/>}
      {bodyChoices.map(c=>c.boxes.map((box,i)=><g key={c.name+i}>{renderBox(box,i,'#77aafa')}<text x={box[0]} y={box[1]+(photo.width||600)/35} fontSize={(photo.width||600)/35} fill="white">{i+1}</text></g>))}
      {(photo.appearance||[]).map((b,i)=>b.status!=='rejected'&&(!person||person===b.name)&&<g key={'body'+i}>{renderBox(b.bbox,i,'#ef922c')}<text x={b.bbox[0]} y={b.bbox[1]+(photo.width||600)/40} fontSize={(photo.width||600)/40} fill="white" stroke="black" strokeWidth={1}>{i+1}</text></g>)}
      {pickingFaces && !error && photo.faces.map((f,i)=><g key={i}>{renderBox(f.bbox,i,i===faceIndex?'#7bb9ff':'#ffd580',pickingFaces&&i===faceIndex?'rgba(40,136,255,.28)':'transparent')}<text x={f.bbox[0]} y={Math.max(24,f.bbox[1]-8)} fill="white" fontSize={Math.max(18,(photo.width||dimensions[0])/65)}>{i+1}</text></g>)}</svg></div>;
    return <Provider colorScheme={dark ? 'dark' : 'light'} locale={locale}><div className={'app ' + (dark ? 'dark' : 'light')}>
    {notice && !error && <div className="library-toast"><Checkmark/><span role="status">{notice.message}</span><ActionButton isQuiet aria-label={t("关闭提示")} onPress={()=>setNotice('')}><Close/></ActionButton></div>}
    <header className="topbar"><div className="brand"><img className="brand-mark" src="/memivo.svg" alt="" aria-hidden="true"/><strong>Memivo</strong><span className="product-tag">{t("影像工作台")}</span></div><div className="global-search"><SearchField aria-label={t("搜索照片名称")} placeholder={t("搜索你的照片…")} value={query} onChange={v => { setQuery(v); setTab('library'); }} styles={fullWidth}/></div><div className="topbar-right"><StatusLight variant={busy ? 'informative' : 'positive'}>{busy ? t("任务进行中") : t("本地工作区")}</StatusLight><ActionButton isQuiet aria-label={t("切换明暗主题")} onPress={() => setDark(v => !v)}><span>{dark ? '☀' : '◐'}</span></ActionButton></div></header>
    <div className="shell"><aside className="sidebar"><div className="workspace-label">{t("工作空间")}</div><WorkspaceNav label={t("主导航")} current={tab}>{[
            ['library', t("照片图库"), ImageIcon], ['people', t("人物相册"), People], ['detect', t("检测与计数"), TargetIcon], ['segment', t("分割工作台"), MagicWand], ['datasets', t('标注与数据集'), TagIcon], ['training', t('训练工作台'), Play], ['tasks', t("任务记录"), Clock]
        ].map(([key, label, Icon]) => <button key={key as string} aria-current={tab === key ? 'page' : undefined} aria-label={label as string} className={'nav-item ' + (tab === key ? 'active' : '')} onClick={() => key==='library'?openClassified('','all'):setTab(key as string)}><Icon /><span>{label as string}</span>{key === 'library' && photos.length > 0 && <em>{photos.length}</em>}</button>)}</WorkspaceNav>
      <div className="sidebar-bottom settings-dock"><button className={'nav-item '+(tab==='features'?'active':'')} aria-current={tab==='features'?'page':undefined} onClick={()=>setTab('features')}><Settings/><span>{t('设置')}</span></button></div>
    </aside><ImageDropZone className={'workspace'+(['detect','segment'].includes(tab)?' workspace-editing':'')} disabled={busy||refreshing||!['library','people','detect','segment'].includes(tab)} onImages={async({folder})=>{pendingDrop.current=new Set(photos.map(p=>p.id));try{await act('import-drop',{path:folder});}catch(e){pendingDrop.current=null;throw e;}}}>
      {error && <div className="message error" role="alert"><span>{t(error)}</span><ActionButton isQuiet aria-label={t("关闭提示")} onPress={()=>setError('')}><Close /></ActionButton></div>}
      {tab==='library' && person && <div className="album-return"><ActionButton isQuiet onPress={()=>openClassified('','all')}><ChevronLeft/><Text>{t('返回全部照片')}</Text></ActionButton></div>}
      <header className="page-heading"><div className="heading-title"><h1>{tab === 'datasets' ? t('标注与数据集') : tab === 'training' ? t('训练工作台') : tab === 'features' ? t('设置') : tab === 'detect' ? t('检测与计数') : tab === 'segment' ? t("分割工作台") : tab === 'tasks' ? t("任务记录") : tab === 'people' ? t("人物相册") : person ? t("{0}的相册", [person]) : t("照片图库")}</h1>{['library','detect','segment','training','features'].includes(tab)&&<ExecutionStatus state={state}/>}</div><div className="heading-actions">{tab==='people'&&<Button variant="secondary" isDisabled={busy} onPress={()=>setModal('face-settings')}>{t('识别设置')}</Button>}{tab==='features'&&<Button variant="secondary" onPress={()=>setModal('settings')}>{t("模型与项目设置")}</Button>}{['detect','segment','training','features'].includes(tab)&&<GpuMemory enabled={state?.config.device==='cuda'}/>}{tab === 'library' && !!photos.length && <><Button variant="secondary" onPress={() => setModal('import')} isDisabled={busy}><Add /><Text>{t("导入照片")}</Text></Button></>}{tab === 'people' && !!names.length && <Button variant="secondary" isDisabled={busy||!photos.length} onPress={()=>{manualAlbumSync.current=true;void act('recognize').catch(()=>{manualAlbumSync.current=false;});}}>{t('一键图片分类')}</Button>}{tab === 'people' && !!names.length && <Button variant="accent" onPress={() => setTab('library')} isDisabled={busy}><Add /><Text>{t("从图库标记人物")}</Text></Button>}</div></header>
      {tab === 'library' && <><div className="collection-bar"><SegmentedControl aria-label={t("照片状态")} selectedKey={['all', 'review', 'matched'].includes(filter) ? filter : null} onSelectionChange={k => setFilter(String(k))}>{[['all', person?t('相册内全部'):t("全部照片"), albumPhotos.length], ['review', t("待审核"), reviewCount], ['matched', t("已归档"), matched]].map(([key, label, count]) => <SegmentedControlItem id={String(key)} key={key}><Text>{label} · {count}</Text></SegmentedControlItem>)}</SegmentedControl><div className="collection-actions"><ActionButton aria-label={t("导出人物相册")} isDisabled={busy || !matched} onPress={() => setModal('export')}><Export /><Text>{t('导出人物相册')}</Text></ActionButton></div></div>
      <div className={'library-layout ' + (photo ? 'with-inspector' : '')}><section className="gallery-region" aria-label={t("照片集合")}>
        {!photos.length ? <div className="empty-library"><div className="empty-art"><div className="art-back"/><div className="art-photo"><ImageIcon /><span className="art-sun"/></div><span className="art-check"><Checkmark /></span></div><h2>{t("导入照片")}</h2><p>{t("在图库打开一张照片，选择“自动检测”。")}</p><Button variant="accent" onPress={() => setModal('import')} isDisabled={busy}><FolderOpen /><Text>{t("导入照片文件夹")}</Text></Button><div className="empty-details"><span>{t("原图保留")}</span><i /><span>{t("合照多人归档")}</span><i /><span>{t("本地处理")}</span></div></div> : <>
          <div className="gallery-info"><span>{filtered.length}{t("张照片")}{person ? ' · ' + person : ''}</span><Picker aria-label={t("更多状态筛选")} value={filter} onChange={k => setFilter(String(k))}><PickerItem id="all">{t("全部状态")}</PickerItem><PickerItem id="review">{t("待审核")}</PickerItem><PickerItem id="matched">{t("已归档")}</PickerItem><PickerItem id="unprocessed">{t("尚未识别")}</PickerItem><PickerItem id="empty">{t("未检测到人脸")}</PickerItem><PickerItem id="failed">{t("处理失败")}</PickerItem></Picker></div>
          {!filtered.length ? <div className="no-results"><ImageIcon /><h3>{t("没有符合条件的照片")}</h3><p>{t("尝试其他状态、人物或搜索关键词。")}</p><Button variant="secondary" onPress={() => { setFilter('all'); setQuery(''); setPerson(''); }}>{t("重置筛选")}</Button></div> : <div className="photo-collection" onContextMenu={e=>{
              const id=(e.target as Element).closest('[data-photo]')?.getAttribute('data-photo');
              const item=photos.find(p=>p.id===id);
              if(!item || !photoMenu.current)return;
              setMenuPhoto(item);showContextMenu(photoMenu.current,e);
          }}><CardView aria-label={t("照片卡片")} layout="waterfall" size="L" variant="quiet" selectionMode="single" selectionStyle="highlight" selectedKeys={selected ? [selected] : []} onSelectionChange={keys => { if (keys !== 'all') {
                const id = Array.from(keys)[0];
                if (id)
                    setSelected(String(id));
            } }} onAction={key => setSelected(String(key))} styles={galleryStyle} items={filtered.slice(currentPage * 48, (currentPage + 1) * 48)}>{p => { const assigned = Array.from(new Set([...p.faces.filter(f=>f.identity).map(f=>f.identity),...(p.appearance||[]).filter(b=>b.status==='confirmed').map(b=>b.name)])); return <AssetCard data-photo={p.id} id={p.id} textValue={p.name} aria-label={t("查看 ") + p.name}><CardPreview><SpectrumImage src={asset(p.id)} alt={p.name} width={p.width || 600} height={p.height || 450}/></CardPreview><Content><Text slot="title">{p.name}</Text><Text slot="description">{p.error ? t("处理失败") : !p.processed ? t("尚未识别") : assigned.join('、') || ((p.appearance||[]).some(b=>b.status==='pending')?'外观待确认':'') || (!p.faces.length ? t("未检测到人脸") : t("等待确认"))}</Text></Content></AssetCard>; }}</CardView></div>}

          <div className="pagination"><span>{t("每页最多 48 张 · 缩略图按需加载")}</span><ActionButton aria-label={t("上一页")} isDisabled={currentPage === 0} onPress={() => setPage(p => p - 1)}><ChevronLeft /></ActionButton><span>{currentPage + 1} / {totalPages}</span><ActionButton aria-label={t("下一页")} isDisabled={currentPage + 1 >= totalPages} onPress={() => setPage(p => p + 1)}><ChevronRight /></ActionButton></div>
        </>}
      </section>{photo && <aside className="inspector photo-details"><div className="inspector-title"><h3>{t("照片详情")}</h3><ActionButton isQuiet aria-label={t("关闭照片详情")} onPress={() => setSelected('')}><Close /></ActionButton></div><div className="review-preview">{imageStage()}</div><h4 className="file-title">{photo.name}</h4>
        {(photo.appearance||[]).map((b,i)=>b.status!=='rejected'&&(!person||person===b.name)&&<div className="appearance-row" key={i}><span className="face-number">{i+1}</span><span><strong>{b.name}</strong><small>{b.status==='confirmed'?(b.manual?'手动标记 · 外观参考':'已确认外观'):b.evidence==='face_body'?'人脸与衣着均相似 · 待确认':'同场衣着相似 · 待确认'}</small></span><div className="review-tools">{b.status==='pending'&&<button className="accept" type="button" disabled={busy||refreshing} aria-label={'确认 '+b.name} title={'确认 '+b.name} onClick={()=>trigger('appearance-review',{id:photo.id,...b,status:'confirmed'})}><Checkmark/></button>}<button className="reject" type="button" disabled={busy||refreshing} aria-label={'排除 '+b.name} title={'排除 '+b.name} onClick={()=>trigger('appearance-review',{id:photo.id,...b,status:'rejected'})}><Close/></button></div></div>)}
        {bodyChoices.map(c=><div className="body-options" key={c.name}><strong>{c.name} 的人体范围</strong>{c.boxes.map((bbox,i)=><ActionButton key={i} isDisabled={busy} onPress={()=>trigger('appearance-anchor',{id:photo.id,name:c.name,bbox})}>框 {i+1}</ActionButton>)}</div>)}
        <ActionButton isDisabled={busy} onPress={()=>{setPickingFaces(false);setBodyBox(null);setBodyName(person || (names.length===1?names[0]:''));setBodyMode(!bodyMode);}}>{bodyMode?'取消框选':'框选标记人物'}</ActionButton>
        {bodyMode&&<><label>框中人物 <select value={bodyName} onChange={e=>setBodyName(e.target.value)}><option value="">选择已登记人物</option>{names.map(n=><option key={n}>{n}</option>)}</select></label><p>在照片上框住这个人。此图会归入其相册，框中的衣着用于复核同场照片。</p><Button variant="accent" isDisabled={busy||!bodyName||!bodyBox||bodyBox[2]-bodyBox[0]<12||bodyBox[3]-bodyBox[1]<32} onPress={async()=>{try{manualAlbumSync.current=true;await act('mark-body',{id:photo.id,name:bodyName,bbox:bodyBox});setBodyMode(false);openClassified(bodyName,'matched');}catch{manualAlbumSync.current=false;}}}>保存并更新人物相册</Button></>}
        <dl className="photo-metadata">
          <div><dt>{t('分辨率')}</dt><dd>{photo.width && photo.height ? photo.width+' × '+photo.height : '—'}</dd></div>
          <div><dt>{t('图像比例')}</dt><dd>{photo.aspect||'—'}</dd></div>
          <div><dt>{t('文件大小')}</dt><dd>{photo.file_bytes==null?'—':(photo.file_bytes/1000000).toLocaleString(locale,{maximumFractionDigits:3})+' MB'}</dd></div>
          <div><dt>{t('拍摄时间')}</dt><dd>{photo.captured_at||t('未记录')}</dd></div>
        </dl>
        <button type="button" className="face-detect-button" aria-pressed={pickingFaces} disabled={refreshing||(busy&&!photo.processed&&!pickingFaces)} onClick={()=>pickingFaces?setPickingFaces(false):busy?setPickingFaces(true):startMarking()}>{pickingFaces?t('返回详情'):busy&&photo.processed?t('查看已有结果'):t('自动检测')}</button>
        {pickingFaces&&<section className="face-mark-panel">
          <p role="status">{(busy||refreshing)&&!photo.processed?t('正在处理…'):photo.error||error||(!photo.processed?t('等待检测结果'):!photo.faces.length?t('这张照片没有检测到人脸。'):faceIndex>=0?t('已选中第 {0} 张脸',[faceIndex+1]):facePoint?t('此处没有检测到人脸，请点击框内。'):t('检测到 {0} 张脸，点选要标记的人物。',[photo.faces.length]))}</p>
          {!error&&photo.faces.length>0&&<div className="face-list">{photo.faces.map((f, i) => <button key={i} className={'face-row ' + (faceIndex === i ? 'active' : '')} onClick={() => {setFacePoint(null);setFaceIndex(i);}}><span className="face-number">{i + 1}</span><span><strong>{f.identity || t("身份待确认")}</strong><small>{t(labels[f.status] || f.status)}</small></span>{f.status === 'confirmed' && <Checkmark />}</button>)}</div>}
          {!error&&photo.faces[faceIndex]&&<>
            <div className="candidate-list"><strong>{t('匹配候选')}</strong>
              {photo.faces[faceIndex].candidates.length ? photo.faces[faceIndex].candidates.map(c=><div key={c.name}><span>{c.name}</span><strong>{c.score.toFixed(3)}</strong></div>) : <p>{t('暂无候选人物')}</p>}
              {!!photo.faces[faceIndex].candidates.length&&<small>{t('相似度用于比较候选，不代表正确概率。')}</small>}
            </div>
            <label>{t('人物姓名')}<input list="gallery-person-names" value={identity} maxLength={100} onChange={e=>{setIdentity(e.target.value);if(names.includes(e.target.value))setPersonNote(config?.person_notes?.[e.target.value]||'');}}/></label>
            <datalist id="gallery-person-names">{names.map(n=><option key={n} value={n}/>)}</datalist>
            <label>{t('人物备注')}<textarea rows={2} value={personNote} maxLength={2000} onChange={e=>setPersonNote(e.target.value)}/></label>
            <Button variant="accent" isDisabled={busy||refreshing||!identity.trim()} onPress={()=>trigger('mark-face',{id:photo.id,face:faceIndex,identity:identity.trim(),note:personNote},t('已保存到人物相册。'))}>{t('保存人物标记')}</Button>
            <div className="review-actions"><ActionButton isQuiet isDisabled={busy||refreshing} onPress={()=>trigger('review',{id:photo.id,face:faceIndex,identity:''},t('身份修改已保存。'))}>{reference?t("撤销这次标记"):t("未知人物 / 不归档")}</ActionButton>
              {!!(state as any)?.canUndo&&<ActionButton isQuiet onPress={()=>trigger('undo',{},t("已撤销身份修改。"))}>{t("撤销修改")}</ActionButton>}</div>
          </>}
        </section>}
        <div className="inspector-footer"><Button variant="secondary" styles={fullWidth} onPress={()=>openPhoto(photo)}>{t("编辑照片")}</Button><Button variant="secondary" styles={fullWidth} onPress={() => setTab('segment')}>{t("在分割工作台打开")}</Button></div></aside>}</div></>}
      {tab==='people' && busy && task.kind==='人物识别' && <p className="album-sync-status" role="status">{t(task.message)}</p>}
      {tab === 'people' && <div className={'people-page' + (!names.length ? ' people-page-empty' : '')}>
        {!names.length ? <div className="people-empty">
          <span className="people-empty-icon" aria-hidden="true"><People /></span>
          <h2>{t("从图库标记人物")}</h2>
          <p>{t("在图库打开一张照片，选择“自动检测”。")}<br />{t("点选脸框并填写姓名，合照中的每个人都可以单独登记。")}</p>
          <Button variant="accent" onPress={() => setTab('library')}><ImageIcon /><Text>{t("前往照片图库")}</Text></Button>
          <details className="workspace-details people-reference-help"><summary>{t("关于参考照片")}</summary><p>{t("图库中保存的人脸标记可供后续分类使用。单独导入参考照时，请选择仅含一张清晰人脸的照片。")}</p><ActionButton isDisabled={busy} onPress={()=>setModal('person')}>{t("单独导入参考照")}</ActionButton></details>
        </div> : <>
          <div className="album-tiles">{names.map((name,i)=>{
            const entry=albums.get(name);
            const related=entry?.photos||[];
            const cover=entry?.cover;
            const face=cover?.faces.find(f=>f.identity===name);
            const portrait=face && cover?.width && cover.height && face.bbox;
            let viewBox='';
            if(portrait){
              const [l,top,r,b]=portrait;
              const size=Math.max(1,Math.max(r-l,b-top)*1.65);
              viewBox=[(l+r-size)/2,(top+b-size)/2,size,size].join(' ');
            }
            return <div key={name} className="album-entry"><button className="album-tile" onContextMenu={e=>{
                if(!albumMenu.current)return;
                setMenuPerson(name);showContextMenu(albumMenu.current,e);
              }} aria-label={t("{0}的相册",[name])} onClick={()=>openClassified(name,'matched')}>
              <span className={'album-cover avatar-'+i%5}>{cover && viewBox
                ? <svg viewBox={viewBox} aria-hidden="true"><image href={asset(cover.id)} width={cover.width} height={cover.height}/></svg>
                : name.slice(0,1)}</span>
              <span className="album-copy"><strong>{name}</strong><span>{t('{0} 张照片',[related.length])}</span>
              {config?.person_notes?.[name] && <small>{config.person_notes[name]}</small>}</span>
              </button><button className="album-more" aria-label={t('管理 {0} 的相册',[name])} aria-haspopup="true" onClick={event=>{
                if(albumMenu.current){setMenuPerson(name);showContextMenu(albumMenu.current,event);}
              }}><MoreIcon/></button></div>;
          })}</div>
          <details className="workspace-details"><summary>{t("关于参考照片")}</summary><p>{t("图库中保存的人脸标记可供后续分类使用。单独导入参考照时，请选择仅含一张清晰人脸的照片。")}</p><ActionButton isDisabled={busy} onPress={()=>setModal('person')}>{t("单独导入参考照")}</ActionButton></details>
        </>}
      </div>}
      {state && <div className="learning-container" hidden={tab!=='datasets'}><DatasetWorkspace onEdit={setEditTarget} state={state} busy={busy} onAction={act} onTrain={()=>setTab('training')}/></div>}
      {tab === 'training' && state && <TrainingWorkspace state={state} busy={busy} onAction={act} onFeatures={()=>setTab('features')} onDataset={()=>setTab('datasets')}/>}
      {tab==='features'&&setupPhoto&&state&&<section className="hardware-card">
        <strong>{t('准备人物识别')}</strong>
        <p>{t('安装人物识别引擎，然后在模型与项目设置中选择检测和识别权重。准备完成后将继续检测原照片。')}</p>
        <div className="settings-jumps">{!state.runtimes.engines.some(e=>e.id==='face'&&e.available)&&!state.dependencies.onnxruntime&&<Button variant="accent" isDisabled={busy} onPress={()=>trigger('engine-install',{feature:'face',profile:'auto'})}>{t('安装人物识别引擎')}</Button>}
        <Button variant="secondary" isDisabled={busy} onPress={()=>setModal('settings')}>{t('模型与项目设置')}</Button>
        <ActionButton onPress={()=>setSetupPhoto('')}>{t('取消')}</ActionButton></div></section>}
      {tab === 'features' && <FeatureCenter state={state} busy={busy} onAction={trigger}/>}
      {tab === 'detect' && <DetectionWorkspace onEdit={openPhoto} onAction={trigger} state={state} selected={selected} busy={busy} onSelect={setSelected} onImport={()=>setModal('image')} onSettings={()=>setModal('settings')} onExport={()=>setModal('save-detection')} onFeatures={()=>setTab('features')} onOpenLogs={()=>trigger('diagnostics-open')} onDetect={options=>trigger('detect',options)} onSegment={bbox=>{changeMarks([{type:'box',values:bbox,label:1}]);setMode('box');setTab('segment');}}/>}
      {tab === 'segment' && <div className="segment-layout" onKeyDownCapture={event=>{
        if(busy||(event.target as Element).closest('input,textarea,select,[contenteditable=true]'))return;
        if(event.key==='Escape'){drag.current=null;setDraftBox(null);event.preventDefault();}
        if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'){event.preventDefault();event.shiftKey?redoMarks():undoMarks();}
        if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='y'){event.preventDefault();redoMarks();}
      }}><div className="segment-main"><div className="editor-toolbar source-tools"><Picker aria-label={t("选择照片")} value={selected || null} onChange={k => setSelected(String(k))} placeholder={t("选择一张照片")}>{photos.map(p => <PickerItem id={p.id}>{p.name}</PickerItem>)}</Picker>{!!photos.length&&<ActionButton isDisabled={busy} onPress={()=>setModal('image')}>{t('导入单张图像')}</ActionButton>}{photo&&<ActionButton onPress={()=>openPhoto(photo,segment)}>{t(segment?'修整分割结果':'编辑照片')}</ActionButton>}</div>
      {photo&&<div className="editor-toolbar marking-tools"><Button variant={mode==='view'?'accent':'secondary'} aria-pressed={mode==='view'} onPress={()=>setMode(mode==='view'?'point':'view')}>{t('拖动')}</Button><SegmentedControl aria-label={t("标记工具")} selectedKey={mode==='view'?'none':mode} onSelectionChange={k => setMode(String(k))}>{[['point', t("正点")], ['negative', t("负点")], ['box', t("框选")], ['text', t("文字")]].map(([key, label]) => <SegmentedControlItem id={key} key={key}>{label}</SegmentedControlItem>)}</SegmentedControl>{(marks.length>0||markRedo.current.length>0)&&<div className="tool-history"><ActionButton aria-label={t("撤销标记")} isDisabled={!markUndo.current.length || busy} onPress={undoMarks}><Undo /></ActionButton><ActionButton isDisabled={!markRedo.current.length||busy} onPress={redoMarks}>{t('重做')}</ActionButton><ActionButton isDisabled={!marks.length || busy} onPress={() => changeMarks([])}>{t("清空")}</ActionButton></div>}</div>}
      <TaskDiagnostics state={state} kind="SAM3 分割" onFeatures={()=>setTab('features')} onOpen={()=>trigger('diagnostics-open')}/><div className="editor-canvas">{photo ? <ImageViewport imageKey={photo.id} src={asset(segment&&(segmentView==='mask'||segmentView==='cutout')?segment[segmentView]:photo.id,segment&&(segmentView==='mask'||segmentView==='cutout')?'download':'full')} alt={photo.name} width={photo.width} height={photo.height} mode={mode==='view'||mode==='text'?'pan':'annotate'} checker={!!segment&&segmentView==='cutout'}>
      {segment&&segmentView==='overlay'&&<img className="result-overlay" style={{opacity}} src={asset(segment.overlay,'download')} alt={t('分割结果')}/>}{markLayer}</ImageViewport> : <div className="canvas-empty"><MagicWand /><h3>{t("选择一张照片")}</h3><p>{t('拖入图片，或从图库选择。')}</p><Button variant="secondary" onPress={() => setModal('image')}>{t('导入单张图像')}</Button></div>}</div>{segment&&<div className="preview-tools"><SegmentedControl aria-label={t("分割结果")} selectedKey={segmentView} onSelectionChange={key=>setSegmentView(key as typeof segmentView)}>{[['original',t('原图')],['overlay',t('分割结果')],['mask',t('黑白掩码')],['cutout',t('透明抠图')]].map(([key,label])=><SegmentedControlItem key={key} id={key}>{label}</SegmentedControlItem>)}</SegmentedControl></div>}<div className="canvas-caption"><span>{photo ? photo.name : t("尚未选择图像")}</span><span>{marks.length}{t("个标记 ·")}{mode === 'view' ? t('拖动平移图像') : mode === 'box' ? t("拖动绘制矩形") : mode === 'text' ? t("右侧输入概念提示") : mode === 'negative' ? t("点击排除目标") : t("点击选择目标")}</span></div></div><aside className="segment-controls"><div className="segment-text-entry"><TextField label={t("文本提示")} placeholder={t("例如：person、red bag")} value={prompt} onFocus={()=>setMode('text')} onChange={v=>{setPrompt(v);setMode('text');}} isDisabled={busy} styles={fullWidth}/></div><Button variant="accent" styles={fullWidth} isDisabled={busy || !photo || (mode === 'text' ? !prompt.trim() : !marks.length)} onPress={() => trigger('segment', { id: selected, conf: samConf, iou: samIou, text: mode === 'text' ? prompt : '', points: marks.filter(m => m.type === 'point').map(m => m.values), labels: marks.filter(m => m.type === 'point').map(m => m.label), boxes: marks.filter(m => m.type === 'box').map(m => m.values) })}><MagicWand /><Text>{t("生成分割")}</Text></Button><EngineControls state={state} target="segment" mode={mode==='text'?'text':'geometry'} onAction={trigger}/>{segment&&<section className="result-summary" aria-live="polite"><strong>{t(task.kind==='SAM3 分割'&&task.state!=='completed'?'上次分割结果 · {0} 个目标':'分割成功 · {0} 个目标',[segment.count])}</strong><details className="workspace-details"><summary>{t('结果保存目录')}</summary><code>{segment.directory}</code></details><Button variant="accent" styles={fullWidth} isDisabled={busy} onPress={()=>setModal('save-segment')}>{t('导出抠图或掩码')}</Button><ActionButton isDisabled={!state?.desktop} onPress={()=>trigger('segment-open',{id:selected})}>{t('打开结果文件夹')}</ActionButton></section>}<Divider size="S" styles={dividerSpacing}/>{state&&<label className="face-model-choice">{t('分割模型')}<select disabled={busy} value={state.config.sam} onChange={e=>trigger('config',{sam:e.target.value})}>{!state.config.sam&&<option disabled value="">{t('未选择模型')}</option>}{state.models.items.sam.map(m=><option key={m.path} value={m.path}>{m.name}</option>)}</select></label>}<div className="sam-thresholds"><NumberField label={t("置信阈值")} value={samConf} onChange={setSamConf} minValue={0} maxValue={1} step={.05} isDisabled={busy} styles={fullWidth}/><NumberField label={t("IoU 阈值")} value={samIou} onChange={setSamIou} minValue={0} maxValue={1} step={.05} isDisabled={busy} styles={fullWidth}/></div><div className="mark-legend"><span><i className="positive"/>{t("正点：包含")}</span><span><i className="negative"/>{t("负点：排除")}</span></div><Divider size="S" styles={dividerSpacing}/>
{segment&&segmentView==='overlay'&&<Slider label={t("结果叠加透明度")} value={Math.round(opacity * 100)} onChange={v => setOpacity(Number(v) / 100)} minValue={0} maxValue={100} styles={fullWidth}/>}</aside></div>}
      {tab === 'tasks' && <div className="tasks-page"><div className="task-overview"><Clock /><div><h3>{task.state === 'idle' ? t("还没有处理任务") : t(task.kind)}</h3><p>{t(task.message)}</p></div>{busy && <Button variant="secondary" onPress={() => trigger('cancel')}>{t("停止任务")}</Button>}</div><h3>{t("本次会话记录")}</h3>{!state?.history.length ? <div className="no-results"><p>{t("导入、识别、分割与导出记录将在这里显示。")}</p></div> : <div className="history-list">{[...state.history].reverse().map((h, i) => <article key={i}><span className={'task-dot ' + h.state} aria-hidden="true"/><div><strong>{t(h.kind)}</strong><p>{t(h.message)}</p></div>{h.image&&<ActionButton onPress={()=>setEditTarget(h.image)}>{t(h.image.segment?'查看分割结果':'编辑照片')}</ActionButton>}<div className="history-meta"><span>{t(h.state==='completed'?'已完成':h.state==='failed'?'失败':h.state==='cancelled'?'已取消':h.state)} · {h.seconds}s</span><time>{h.time}</time></div></article>)}</div>}</div>}
      <footer className={'statusbar ' + (busy ? 'running' : '')}><div>{busy ? <ProgressCircle aria-label={t("任务运行中")} size="S" isIndeterminate/> : <span className={'status-dot '+(task.state==='failed'?'failed':'')}/>}<span>{t(task.message)}</span></div><div>{busy && <><ProgressBar aria-label={t("当前任务进度")} value={task.done} maxValue={task.total || 1} isIndeterminate={!task.total} valueLabel=""/><span>{task.total ? task.kind==='下载官方模型'?`${(task.done/1048576).toFixed(1)} / ${(task.total/1048576).toFixed(1)} MB`:`${task.done} / ${task.total}` : t("处理中")}</span><ActionButton isQuiet onPress={() => trigger('cancel')}>{t("停止")}</ActionButton></>}{!busy && <span>{processed} / {photos.length}{t("张已处理")}</span>}</div></footer>
    </ImageDropZone></div>
    <div popover="auto" ref={albumMenu} className="photo-context-menu">
      <button disabled={busy||refreshing} onClick={async()=>{
        albumMenu.current?.hidePopover();
        if(!faceReady){setNotice(t('请先安装人物识别引擎并选择人脸模型。'));setTab('features');return;}
        openClassified(menuPerson,'all');
        manualAlbumSync.current=true;
        try{await act('classify-person',{name:menuPerson});}catch{manualAlbumSync.current=false;}
      }}>{t('识别图像分类')}</button>
      <button onClick={()=>{albumMenu.current?.hidePopover();openClassified(menuPerson,'all');}}>{t('显示图像分类')}</button>
      <button disabled={busy} onClick={()=>{albumMenu.current?.hidePopover();setModal('album-note');}}>{t('编辑人物备注')}</button>
      <button disabled={busy || !albums.has(menuPerson)} onClick={()=>{albumMenu.current?.hidePopover();setModal('album-export');}}>{t('导出此人物的照片')}</button>
    <button className="remove-photo-action" disabled={busy} onClick={()=>{albumMenu.current?.hidePopover();setModal('album-delete');}}>{t('删除人物相册')}</button></div>
    <div popover="auto" ref={photoMenu} className="photo-context-menu">
      <button onClick={()=>{photoMenu.current?.hidePopover();if(menuPhoto){setPickingFaces(false);setSelected(menuPhoto.id);}}}>{t('查看照片详情')}</button>
      <button disabled={busy||refreshing} onClick={()=>{photoMenu.current?.hidePopover();if(!menuPhoto)return;
        if(selected===menuPhoto.id)startMarking();else{detectOnSelect.current=true;setSelected(menuPhoto.id);}
      }}>{t('检测并标记人物')}</button>
      <button onClick={()=>{photoMenu.current?.hidePopover();if(menuPhoto)openPhoto(menuPhoto);}}>{t('编辑照片')}</button>
      <button onClick={()=>{photoMenu.current?.hidePopover();if(menuPhoto){setSelected(menuPhoto.id);setTab('segment');}}}>{t('在分割工作台打开')}</button>
      <button onClick={()=>{photoMenu.current?.hidePopover();if(menuPhoto)trigger('reveal-photo',{id:menuPhoto.id});}}>{t('打开文件所在位置')}</button>
      <button className="remove-photo-action" disabled={busy} onClick={async()=>{
      photoMenu.current?.hidePopover();
      if(!menuPhoto || !window.confirm(t('从图库移除「{0}」？磁盘上的原图会保留。',[menuPhoto.name])))return;
      try {
        await act('remove-photo',{id:menuPhoto.id});
        if(selected===menuPhoto.id)setSelected('');
        setMenuPhoto(null);
      } catch { /* act displays the error in the workspace */ }
    }}>{t('从图库删除')}</button></div>
    {editTarget && <PhotoEditor dark={dark} onToggleTheme={()=>setDark(v=>!v)} key={editTarget.photo} {...editTarget} onExport={()=>void refresh(true).catch(e=>setError(e.message))} close={()=>setEditTarget(null)}
      onApply={editTarget.segment && state?.segment?.mask===editTarget.segment.mask ? async changes=>{
        await act('segment-refine',{photo:editTarget.photo,revision:editTarget.segment!.mask,changes},t('遮罩修整已应用'));
        setEditTarget(null);
      }:undefined}/>}
    <DialogContainer onDismiss={() => setModal(null)}>{modal && state && <ProjectDialog key={`${modal}-${modalVersion}`} kind={modal} albumName={menuPerson} state={state} busy={refreshing} onClose={() => setModal(null)} onAction={act} onOpenProject={()=>setModal('open')}/>}</DialogContainer>
  </div></Provider>;
}
function ProjectDialog({ kind, albumName, state, busy, onClose, onAction, onOpenProject }: {
    onOpenProject: () => void;
    albumName:string;
    kind: Exclude<Modal, null>;
    state: State;
    busy: boolean;
    onClose: () => void;
    onAction: (r: string, d?: unknown, m?: string) => Promise<any>;
}) {
    const {locale, t} = useI18n();
    const [albumNote,setAlbumNote]=useState(state.config.person_notes?.[albumName]||'');
    const [draftLanguage, setDraftLanguage] = useState<Locale>(locale);
    const [exportDir,setExportDir]=useState(state.preferences.album_export_dir);
    const [path, setPath] = useState(kind==='export'||kind==='album-export'?state.preferences.album_export_dir:'');
    const [name, setName] = useState('');
    const [paths, setPaths] = useState<string[]>([]);
    const [draft, setDraft] = useState<Config>({ ...state.config });
    const [err, setErr] = useState('');
    const [pending, setPending] = useState(false);
    const [instance, setInstance] = useState('all');
    const [crop, setCrop] = useState('crop');
    const [output,setOutput]=useState('cutout');
    const title = { 'face-settings':t('人物识别设置'), 'album-export':t('导出此人物的照片')+' · '+albumName, 'album-delete':t('删除人物相册')+' · '+albumName, 'album-note':t('编辑人物备注')+' · '+albumName, import: t("导入照片"), person: t("登记朋友"), settings: t("模型与项目设置"), export: t("导出人物相册"), open: t("打开已有项目"), 'save-segment': t("导出分割结果"), 'save-detection': t('导出检测 JSON'), image: t('导入单张图像') }[kind];
    const choose = async (type: string, field?: string) => { setErr(''); try {
        const result = await api('pick', { kind: type });
        if (result.paths.length) {
            if (field)
                setDraft(d => ({ ...d, [field]: result.paths[0] }));
            else if (type === 'references') {
                setPaths(result.paths);
                setPath(result.paths.join('\n'));
            }
            else
                setPath(result.paths[0]);
        }
    }
    catch (e) {
        setErr((e as Error).message);
    } };
    const submit = async () => {
        setPending(true);
        setErr('');
        try {
            if (kind === 'face-settings') {
                await onAction('config',{detector:draft.detector,recognition:draft.recognition},t('已保存人物识别设置'));
            } else if (kind === 'settings') {
                await onAction('config', { workspace: draft.workspace, detector: draft.detector, recognition: draft.recognition, sam: draft.sam, yolo: draft.yolo, device: draft.device, threshold: draft.threshold, margin: draft.margin });
                await onAction('preferences', {language: draftLanguage, album_export_dir: exportDir}, "设置已保存。");
            }
            else if (kind === 'album-delete')
                await onAction('delete-album',{name:albumName},t('人物相册已删除'));
            else if (kind === 'album-note')
                await onAction('person-note',{name:albumName,note:albumNote},t('人物备注已保存'));
            else if (kind === 'album-export')
                await onAction('export',{path,person:albumName});
            else if (kind === 'person')
                await onAction('reference', { name, paths: paths.length ? paths : path.split(/\r?\n/).map(p => p.trim()).filter(Boolean) }, t("参考照片已登记。"));
            else
                await onAction(kind === 'import' || kind === 'image' ? 'scan' : kind, {path, instance, output, crop: output==='cutout'&&crop === 'crop', id: kind === 'save-segment' ? state.segment?.photo : state.detection?.photo}, kind === 'save-segment' ? t("透明 PNG 已导出。") : '');
            onClose();
        }
        catch (e) {
            setErr((e as Error).message);
        }
        finally {
            setPending(false);
        }
    };
    return <Dialog size={kind === 'settings' ? 'L' : 'M'}><Heading slot="title">{title}</Heading><Content><div className="dialog-body">
    {kind === 'face-settings' ? <><p>{t('应用于当前照片库。缺少的模型会在运行时下载。')}</p>{(['detector','recognition'] as const).map(role=><FaceModelChoice key={role} state={state} role={role} value={draft[role]} onChange={path=>setDraft(d=>({...d,[role]:path}))}/>)}{draft.recognition!==state.config.recognition&&<p>{t('保存后请重新运行一键图片分类，更新人物匹配结果。')}</p>}</> : kind === 'album-delete' ? <p>{t('删除此人物的分类、备注和参考标记？图库照片及已经导出的文件会保留。')}</p> : kind === 'album-note' ? <label className="album-note-field">{t('人物备注')}<textarea autoFocus rows={4} maxLength={2000} value={albumNote} onChange={e=>setAlbumNote(e.target.value)}/></label> : kind === 'settings' ? <><section className="language-settings"><h3>{t('外观与语言')}</h3><Picker label="Language" value={draftLanguage} onChange={value=>{if(isLocale(value))setDraftLanguage(value);}} styles={fullWidth}>{languages.map(language=><PickerItem id={language.id} key={language.id}>{language.name}</PickerItem>)}</Picker><p className="microcopy">{languages.find(language=>language.id===draftLanguage)?.font} · {t('字体随语言自动切换，离线可用。')}<br/>{t('保存后生效，下次启动自动恢复。')}</p></section><Divider size="S"/><ModelSettings state={state} draft={draft} busy={busy} onAction={onAction} onChange={(key,value)=>setDraft(d=>({...d,[key]:value}))}/><div className="settings-grid"><Picker label={t("执行设备")} value={draft.device} onChange={k => setDraft(d => ({ ...d, device: String(k) }))}><PickerItem id="cpu">CPU</PickerItem><PickerItem id="cuda">NVIDIA CUDA</PickerItem></Picker><NumberField label={t("匹配阈值")} value={draft.threshold} onChange={threshold => setDraft(d => ({ ...d, threshold }))} minValue={0} maxValue={1} step={.01}/><NumberField label={t("候选差距")} value={draft.margin} onChange={margin => setDraft(d => ({ ...d, margin }))} minValue={0} maxValue={1} step={.01}/></div><p className="microcopy">{t("阈值为待校准起始值；更换识别模型后请重新评估匹配效果。")}</p><Divider size="S"/><h3>{t("项目存储")}</h3><div className="path-field"><TextField label={t('人物相册默认导出目录')} value={exportDir} onChange={setExportDir} styles={fullWidth}/><ActionButton aria-label={t('选择导出目录')} onPress={()=>void api('pick',{kind:'folder'}).then(r=>{if(r.paths[0])setExportDir(r.paths[0]);}).catch(e=>setErr(e.message))}><FolderOpen/></ActionButton></div><ActionButton isDisabled={busy} onPress={onOpenProject}>{t("打开已有项目")}</ActionButton><TextField label={t("工作目录")} value={draft.workspace} onChange={workspace => setDraft(d => ({ ...d, workspace }))} styles={fullWidth} isReadOnly={!!state.photos.length}/><p className="microcopy">{t("缓存与审核结果保存在此目录。已有照片时请通过“打开已有项目”切换。")}</p><details className="workspace-details"><summary>{t('主界面环境依赖')}</summary><p className="microcopy">{t('下方仅检测主界面环境；独立 AI 引擎的安装状态请查看功能中心。')}</p><div className="dependency-list">{Object.entries(state.dependencies).map(([key, ok]) => <span key={key} className={ok ? 'ready' : 'missing'}>{ok ? '✓' : '○'} {key}</span>)}</div></details></> : <>
      <p className="dialog-description">{kind === 'image' ? t('选择一张图像建立独立项目，原图不会被修改。') : kind === 'save-detection' ? t('保存当前图像的检测框、类别、置信分数和计数。') : kind === 'import' ? t("选择照片文件夹，包含子文件夹。仅建立索引，原图不会被移动。") : kind === 'person' ? t("给朋友起一个名字，选择一张或多张仅含一张清晰人脸的参考照。") : kind === 'album-export' ? t('仅复制此人物已归档的原图，包含合照。') : kind === 'export' ? t("按人物复制原始照片。合照可同时进入多人的相册；请先审核自动匹配结果。") : kind === 'open' ? t("选择之前保存的 project.json，恢复照片与审核结果。") : t('选择保存目录，可导出透明抠图或原图尺寸的黑白掩码。')}</p>
      {kind === 'save-segment' && state.segment && <><Picker label={t('导出内容')} value={output} onChange={key=>setOutput(String(key))} styles={fullWidth}><PickerItem id="cutout">{t('透明抠图')}</PickerItem><PickerItem id="mask">{t('黑白掩码')}</PickerItem></Picker><Picker label={t('导出目标')} value={instance} onChange={key=>setInstance(String(key))} styles={fullWidth}><PickerItem id="all">{t('全部目标合并')}</PickerItem>{state.segment.instances.map((_,i)=><PickerItem id={String(i)} key={i}>{t('目标 {0}',[i+1])}</PickerItem>)}</Picker><Picker isDisabled={output==='mask'} label={t('图像尺寸')} value={output==='mask'?'original':crop} onChange={key=>setCrop(String(key))} styles={fullWidth}><PickerItem id="crop">{t('裁切到目标边界')}</PickerItem><PickerItem id="original">{t('保留原图尺寸')}</PickerItem></Picker><div className="cutout-preview"><img src={asset((instance === 'all' ? state.segment : state.segment.instances[Number(instance)])[output==='mask'?'mask':crop === 'crop' ? 'crop' : 'cutout'],'download')} alt={output==='mask'?t('黑白掩码'):t('透明背景预览')}/></div></>}
      {['person','image','import'].includes(kind)&&<ImageDropZone hint disabled={busy||pending} onImages={async({paths,folder})=>{if(kind==='person'){setPaths(paths);setPath(paths.join('\n'));}else{await onAction('import-drop',{path:folder});onClose();}}}/>}
      {kind === 'person' && <TextField label={t("朋友姓名")} value={name} onChange={setName} placeholder={t("例如：小明")} styles={fullWidth}/>}
      <div className="path-field"><TextField label={kind === 'person' ? t("参考照片路径（每行一张）") : kind === 'open' ? t("项目配置文件") : kind === 'image' ? t('图像文件路径') : t("文件夹路径")} value={path} onChange={v => { setPath(v); setPaths([]); }} placeholder={kind === 'open' ? 'D:\\PhotoProjects\\project.json' : t("粘贴本机路径，或使用右侧选择器")} styles={fullWidth}/><ActionButton aria-label={t("浏览本地文件")} onPress={() => choose(kind === 'person' ? 'references' : kind === 'open' || kind === 'image' ? 'file' : 'folder')}><FolderOpen /></ActionButton></div>
      {['import','image'].includes(kind)&&<p className="microcopy">{t('拖入图片会追加到当前图库；路径导入会打开独立项目。')}</p>}
      {!state.desktop && <p className="microcopy">{t('浏览器中可拖入图片或填写本机路径。')}</p>}
      {kind === 'person' && namesNotice(state, name, t)}
    </>}{err && <div className="dialog-error" role="alert">{t(err)}</div>}</div></Content><ButtonGroup><Button variant="secondary" onPress={onClose} isDisabled={pending}>{t("取消")}</Button><Button variant={kind==='album-delete'?'negative':'accent'} onPress={() => void submit()} isPending={pending} isDisabled={busy || kind !== 'face-settings' && kind !== 'album-delete' && kind !== 'album-note' && kind !== 'settings' && (!path.trim() || kind === 'person' && !name.trim())}>{kind === 'album-delete' ? t('删除人物相册') : kind === 'album-note' ? t('保存备注') : (kind === 'settings'||kind==='face-settings') ? t("保存设置") : kind === 'import' || kind === 'image' ? t("导入照片") : kind === 'person' ? t("保存参考照") : kind === 'open' ? t("打开项目") : t("开始导出")}</Button></ButtonGroup></Dialog>;
}
function namesNotice(state: State, name: string, t:(text:string)=>string) { return name in state.config.references ? <p className="microcopy">{t("这位朋友已存在，本次将补充参考照。")}</p> : null; }
createRoot(document.getElementById('root')!).render(<LanguageProvider><App /></LanguageProvider>);

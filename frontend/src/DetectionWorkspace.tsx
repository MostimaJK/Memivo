import {EngineControls} from './EngineControls';
import {TaskDiagnostics} from './LogPanel';
import {ImageViewport} from './ImageViewport';
import React, {useEffect, useState} from 'react';
import {ActionButton, Button, Text, Picker, PickerItem, NumberField, Divider} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type:'macro'};
import ImageIcon from '@react-spectrum/s2/icons/Image';
import Play from '@react-spectrum/s2/icons/Play';
import Export from '@react-spectrum/s2/icons/Export';
import {asset, type Photo, type State} from './api';
import {useI18n} from './i18n';

const full = style({width:'full'});
type Props = {onEdit:(photo:Photo)=>void;state:State|null; selected:string; busy:boolean; onSelect:(id:string)=>void;
    onImport:()=>void; onSettings:()=>void; onExport:()=>void; onFeatures:()=>void; onOpenLogs:()=>void;
    onAction:(route:string,data?:unknown)=>void;onDetect:(options:unknown)=>void; onSegment:(bbox:number[])=>void};

export function DetectionWorkspace({state,selected,busy,onSelect,onImport,onExport,onFeatures,onOpenLogs,onAction,onDetect,onSegment,onEdit}:Props) {
    const {t}=useI18n();
    const [conf,setConf]=useState(.25), [iou,setIou]=useState(.7);
    const [fullLabels,setFullLabels]=useState(false),[hovered,setHovered]=useState<number|null>(null);
    const [showResult,setShowResult]=useState(true);
    const [category,setCategory]=useState('all'), [active,setActive]=useState<number|null>(null);
    const photo=state?.photos.find(p=>p.id===selected);
    const result=state?.detection?.photo===selected ? state.detection : null;
    const visible=result?.detections.map((item,index)=>({...item,index})).filter(item=>category==='all'||String(item.class_id)===category)||[];
    const resultKey=JSON.stringify(result);
    useEffect(()=>{setActive(null);setCategory('all');setShowResult(true);},[selected,resultKey]);
    const width=result?.width||photo?.width||1, height=result?.height||photo?.height||1;
    const chosen=active===null?null:result?.detections[active];
    return <div className="segment-layout detection-layout"><div className="segment-main">
      <div className="editor-toolbar">{photo&&<ActionButton onPress={()=>onEdit(photo)}>{t('编辑照片副本')}</ActionButton>}<Picker aria-label={t('选择图像')} value={selected||null} onChange={key=>onSelect(String(key))} placeholder={t('选择一张照片')}>
        {(state?.photos||[]).map(p=><PickerItem id={p.id} key={p.id}>{p.name}</PickerItem>)}</Picker>
        {!!state?.photos.length&&<ActionButton onPress={onImport} isDisabled={busy}>{t('导入单张图像')}</ActionButton>}
        {result&&<Button variant={showResult&&result?'accent':'secondary'} aria-pressed={!!result&&showResult} aria-label={t('检测显示方式')} onPress={()=>setShowResult(!showResult)} isDisabled={!result}>{showResult&&result?t('检测结果'):t('原图')}</Button>}
        {result&&<ActionButton aria-pressed={fullLabels} onPress={()=>setFullLabels(!fullLabels)}>{fullLabels?t('完整标签'):t('自动精简标签')}</ActionButton>}
        {result&&<span className="microcopy">{t('显示 {0} / {1} 个目标',[visible.length,result.total])}</span>}
      </div>
      <TaskDiagnostics state={state} kind="目标检测" onFeatures={onFeatures} onOpen={onOpenLogs}/>
      <div className="editor-canvas detection-canvas">{photo?<ImageViewport imageKey={photo.id} src={asset(photo.id,'full')} alt={photo.name} width={width} height={height}>
        {showResult&&result&&<svg className="image-overlay detection-overlay" viewBox={`0 0 ${width} ${height}`} aria-label={t('目标检测框')}>
          {visible.map(item=><g data-viewport-select="true" key={item.index} className={'detection-box '+(active===item.index?'chosen':'')} onClick={()=>setActive(item.index)} onMouseEnter={()=>setHovered(item.index)} onMouseLeave={()=>setHovered(null)}><title>{`${item.index+1} · ${item.name} ${Math.round(item.confidence*100)}%`}</title>
            <rect x={item.bbox[0]} y={item.bbox[1]} width={item.bbox[2]-item.bbox[0]} height={item.bbox[3]-item.bbox[1]} stroke={active===item.index?'#ffd580':'#8bc9ff'} strokeWidth={2} vectorEffect="non-scaling-stroke" fill="transparent"/>
            <text x={item.bbox[0]} y={item.bbox[1]} dx="0.2em" dy="1.2em" fill="white" stroke="#202124" paintOrder="stroke" style={{fontSize:'calc(12px / var(--image-scale))',strokeWidth:'calc(3px / var(--image-scale))'}}>{fullLabels||visible.length<=6||active===item.index||hovered===item.index?`${item.index+1} · ${item.name.slice(0,30)} ${Math.round(item.confidence*100)}%`:String(item.index+1)}</text>
          </g>)}
        </svg>}
      </ImageViewport>:<div className="canvas-empty"><ImageIcon/><h3>{t('选择一张照片')}</h3><p>{t('导入图像，检测位置，并按类别统计数量。')}</p><Button variant="secondary" onPress={onImport}>{t('导入单张图像')}</Button></div>}</div>
      {result&&<div className="result-strip" role="status"><strong>{t('检测完成 · {0} 个目标',[result.total])}</strong><span>{result.counts.map(c=>`${c.name} × ${c.count}`).join(' · ')||t('未检测到目标，可调整阈值或更换模型。')}</span></div>}
      <div className="canvas-caption"><span>{photo?.name||t('尚未选择图像')}</span><span>{result?t('检测结果仅代表当前图像'):t('尚未运行检测')}</span></div>
    </div><aside className="segment-controls detection-controls">

      {state&&<label className="face-model-choice">{t('目标检测模型')}
        <select disabled={busy} value={state.config.yolo} onChange={e=>{
          const model=state.models.models.find(m=>m.id===e.target.value);
          if(model)onAction('model-download',{id:model.id,apply:true});
          else onAction('config',{yolo:e.target.value});
        }}>
          {!state.config.yolo&&<option value="" disabled>{t('选择模型')}</option>}
          {state.models.items.yolo.filter(m=>!m.relative.includes('/segment/')).map(m=><option key={m.path} value={m.path}>{m.name}</option>)}
          {state.models.models.filter(m=>m.role==='yolo'&&m.task==='detect'&&m.mode==='download'&&!m.installed).map(m=><option key={m.id} value={m.id}>{m.label} · {t('下载')} {((m.size||0)/1e6).toFixed(1)} MB</option>)}
        </select></label>}

      <EngineControls state={state} target="detect" onAction={onAction}/>
      <div className="sam-thresholds"><NumberField label={t('置信阈值')} value={conf} onChange={setConf} minValue={0} maxValue={1} step={.05} isDisabled={busy}/><NumberField label={t('IoU 阈值')} value={iou} onChange={setIou} minValue={0} maxValue={1} step={.05} isDisabled={busy}/></div>
      <Button variant="accent" styles={full} isDisabled={busy||!photo} onPress={()=>onDetect({id:selected,conf,iou})}><Play/><Text>{t('检测当前图像')}</Text></Button>
      <Divider size="S"/>
      {result?<><div className="detection-total"><strong>{result.total}</strong><span>{t('个检测目标')}</span></div>
        {result.performance&&<details className="workspace-details"><summary>{t('性能详情')}</summary><section className="detection-performance" aria-label={t('检测性能')}><strong>{t('本次处理 {0} ms',[result.performance.total_ms.toFixed(0)])}</strong><span>{result.performance.gpu_name||result.performance.device}</span><span>{result.performance.model_reused?t('模型已复用'):t('首次加载模型')}</span><dl><dt>{t('加载模型')}</dt><dd>{result.performance.model_load_ms.toFixed(0)} ms</dd><dt>{t('读取图片')}</dt><dd>{result.performance.image_decode_ms.toFixed(0)} ms</dd><dt>{t('检测处理')}</dt><dd>{result.performance.predict_ms.toFixed(0)} ms</dd>{typeof result.performance.stages_ms?.inference==='number'&&<><dt>{t('其中模型推理')}</dt><dd>{result.performance.stages_ms.inference.toFixed(1)} ms</dd></>}</dl></section></details>}
        <p className="microcopy">{t('结果阈值：{0} · IoU：{1}',[result.conf,result.iou])}</p>
        <Picker label={t('类别筛选')} value={category} onChange={key=>{setCategory(String(key));setActive(null);}} styles={full}>
          <PickerItem id="all">{t('全部类别')}</PickerItem>{result.counts.map(c=><PickerItem id={String(c.class_id)} key={c.class_id}>{`${c.name} · ${c.count}`}</PickerItem>)}
        </Picker>
        {!result.total&&<p className="muted">{t('未检测到目标，可调整阈值或更换模型。')}</p>}
        <div className="detection-list">{visible.map(item=><button key={item.index} aria-pressed={active===item.index} title={`${item.index+1} · ${item.name} ${Math.round(item.confidence*100)}%`} className={'detection-row '+(active===item.index?'active':'')} onClick={()=>setActive(item.index)} onMouseEnter={()=>setHovered(item.index)} onMouseLeave={()=>setHovered(null)}><span>{item.index+1} · {item.name}</span><strong>{(item.confidence*100).toFixed(1)}%</strong></button>)}</div>
        <Button variant="secondary" styles={full} isDisabled={busy||!chosen} onPress={()=>chosen&&onSegment(chosen.bbox)}>{t('用 SAM3 提取选中目标')}</Button>
        <Button variant="secondary" styles={full} isDisabled={busy} onPress={onExport}><Export/><Text>{t('导出检测 JSON')}</Text></Button>
      </>:null}

    </aside></div>;
}

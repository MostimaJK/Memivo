import React,{useState} from 'react';
import {Switch} from '@react-spectrum/s2';
import {ModelPicker} from './ModelPicker';
import {type State} from './api';
import {useI18n} from './i18n';

type Role='detector'|'recognition'|'yolo'|'sam';
type Step={name:string;detail:string;role?:Role};
const workflows:Record<string,Step[]>={
  '人物相册':[
    {name:'查找人脸',detail:'在整张照片中找到人脸，并用五个关键点对齐。',role:'detector'},
    {name:'辨认人物',detail:'提取人脸特征，与已登记人物的参考照片比较。',role:'recognition'},
    {name:'补查侧身与背影',detail:'YOLO 定位人体，OSNet 比较同场衣着；候选经确认后归档。'},
    {name:'归入相册',detail:'按匹配结果归档，低把握的候选留待确认。'}],
  '检测与计数':[
    {name:'检测物体',detail:'为图中的物体预测类别、位置和置信度。',role:'yolo'},
    {name:'按类别计数',detail:'汇总保留的检测框，生成各类别的数量。'}],
  '分割工作台':[
    {name:'给出提示',detail:'在工作台输入文字，或在照片上点选、框选目标。'},
    {name:'生成遮罩',detail:'根据提示生成目标的像素遮罩。',role:'sam'},
    {name:'调整与导出',detail:'检查选区，修整边缘后导出结果。'}]
};
const normalize=(p:string)=>p.replaceAll('\\','/').toLowerCase();
type Choice={id:string;label:string;path:string;installed:boolean;mode?:string;page?:string;size?:number};
function choices(state:State,role:Role){
  const rows:Choice[]=[];
  const local=state.models.items[role].filter(f=>role!=='yolo'||!/(?:-seg\.pt|\/segment\/)/i.test(normalize(f.path)));
  for(const m of state.models.models.filter(m=>m.role===role&&(role!=='yolo'||m.task==='detect')&&!m.archive&&!m.detector_file)){
    const name=m.mode==='download'?m.relative.split('/').pop():role==='sam'?'sam3.pt':m.id+'.onnx';
    const file=local.find(f=>f.name.toLowerCase()===name?.toLowerCase());
    rows.push({id:m.id,label:m.label,path:file?.path||state.models.root+'/'+m.relative,installed:!!file,mode:m.mode,page:m.page,size:m.size});
  }
  for(const f of local)if(!rows.some(r=>normalize(r.path)===normalize(f.path)))rows.push({id:f.path,label:f.name,path:f.path,installed:true});
  return rows;
}
function StagePicker({state,role,busy,onAction}:{state:State;role:Role;busy:boolean;onAction:Props['onAction']}){
  const {t}=useI18n();
  const rows=choices(state,role);
  const active=rows.find(r=>normalize(r.path)===normalize(state.config[role]));
  const [preview,setPreview]=useState('');
  const picked=rows.find(r=>r.id===preview)||active;
  function select(id:string){
    const row=rows.find(r=>r.id===id);
    if(!row)return;
    if(row.installed||(['detector','recognition'].includes(role)&&row.mode==='download')){
      setPreview('');onAction('config',{[role]:row.path});
    }else setPreview(id);
  }
  return <div className="stage-choice"><ModelPicker label={t(role==='detector'?'人脸检测模型':role==='recognition'?'人物识别模型':role==='yolo'?'目标检测模型':'分割模型')} disabled={busy} value={picked?.id} rows={rows} onChange={select}/>{picked&&!picked.installed&&(picked.mode==='official'?<a href={picked.page} target="_blank" rel="noreferrer">{t('从官方获取')} ↗</a>:role==='yolo'?<button disabled={busy} onClick={()=>{onAction('model-download',{id:picked.id,apply:true});setPreview('');}}>{t('下载并使用')}</button>:<small>{t('首次运行时下载')} · {((picked.size||0)/1e6).toFixed(1)} MB</small>)}</div>;
}
type Props={state:State;busy:boolean;onAction:(route:string,data?:unknown)=>void};
export function WorkflowSettings(props:Props){
  const {t}=useI18n();
  const [task,setTask]=useState('人物相册');
  return <section className="hardware-card workflow-settings"><h2>{t('任务与模型')}</h2>
    <div className="workflow-switch" aria-label={t('选择任务')}>{Object.keys(workflows).map(name=><button key={name} aria-pressed={task===name} onClick={()=>setTask(name)}>{t(name)}</button>)}</div>
    <ol>{workflows[task].map((step,i)=><li key={step.name}><span className="stage-index" aria-hidden>{i+1}</span><div><strong>{t(step.name)}</strong><p>{t(step.detail)}</p></div>{step.role&&<StagePicker {...props} role={step.role}/>}</li>)}</ol>
  {task==='人物相册'&&<div className="album-policy"><strong>识别方式</strong>
    <Switch isSelected={props.state.preferences.auto_classify_import!==false} isDisabled={props.busy} onChange={enabled=>props.onAction('album-policy',{key:'auto_classify_import',enabled})}>导入后自动分类</Switch>
    <Switch isSelected={props.state.preferences.use_appearance!==false} isDisabled={props.busy} onChange={enabled=>props.onAction('album-policy',{key:'use_appearance',enabled})}>分类时检索人体外观</Switch>
    <small>浏览相册只读取已有结果。人物模型按需加载，任务结束后释放。</small></div>}
  <div className="source-preference"><div><strong>{t('模型下载源')}</strong><p>{props.state.preferences.model_mirror?'HF-Mirror · GH-Proxy':'Hugging Face · GitHub'}</p></div><Switch isSelected={!!props.state.preferences.model_mirror} isDisabled={props.busy} onChange={mirror=>props.onAction('model-source',{mirror})}>{t('使用国内镜像')}</Switch></div><details className="download-help"><summary>{t('下载来源与离线安装')}</summary><p>{t('镜像模式下，应用内下载直连镜像并校验 SHA-256。失败时可以手动切换原站。SAM3 需在官方页面申请访问。')}</p><p>{t('离线使用时，可从另一台电脑复制整个模型目录，再到「模型与项目设置」扫描。')}</p><code>{props.state.models.root}</code></details></section>;
}

import {InsightFaceGuide} from './InsightFaceGuide';
import React,{useState} from 'react';
import {Picker,PickerItem,Button,ActionButton,Checkbox,DialogContainer,Dialog,Heading,Content,ButtonGroup} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type:'macro'};
import {type State,type ModelEntry} from './api';
import {useI18n} from './i18n';
const full=style({width:'full'});
export function ModelCenter({state,busy,onAction}:{state:State;busy:boolean;onAction:(route:string,data?:unknown)=>void}){
  const {t}=useI18n();const [family,setFamily]=useState('YOLO11'),[task,setTask]=useState('detect'),[selected,setSelected]=useState(''),[confirm,setConfirm]=useState<ModelEntry|null>(null);
  const [applyModel,setApplyModel]=useState(false);
  const families=[...new Set(state.models.models.map(m=>m.family))];
  const options=state.models.models.filter(m=>m.family===family&&(!family.startsWith('YOLO')||m.task===task));
  const hardware=state.runtimes.hardware;
  const gpu=hardware?.gpus[0];
  const memory=hardware?.cuda_candidate && gpu && gpu.capability>=8 && gpu.capability<=12 ? gpu.memory_mb : 0;
  // Conservative starting profiles for single-image inference, not a VRAM guarantee.
  const tier=memory>=12*1024?2:memory>=6*1024?1:0;
  const variant=family.startsWith('YOLO')?['n','s','m'][tier]:family==='LVFace'?['T','S','B'][tier]:family==='InsightFace'?['buffalo_sc','buffalo_s','buffalo_l'][tier]:'sam3.pt';
  const recommended=options.find(m=>m.variant===variant)||options[0];
  const entry=options.find(m=>m.id===selected)||recommended;
  return <section id="model-settings" tabIndex={-1} className="model-center"><div className="feature-heading"><div><h2>{t('官方预训练模型')}</h2></div><div className="engine-actions"><ActionButton isDisabled={!state.desktop} onPress={()=>onAction('models-open',{})}>{t('打开模型文件夹')}</ActionButton><ActionButton isDisabled={busy} onPress={()=>onAction('models-scan',{})}>{t('扫描模型')}</ActionButton></div></div><code className="model-root">{state.models.root}</code>
    <div className={'model-catalog-filters'+(family.startsWith('YOLO')?'':' single-task')}><Picker label={t('模型系列')} value={family} onChange={key=>{setFamily(String(key));setSelected('');}} styles={full}>{families.map(name=><PickerItem id={name} key={name}>{name}</PickerItem>)}</Picker>{family.startsWith('YOLO')&&<Picker label={t('训练任务')} value={task} onChange={key=>{setTask(String(key));setSelected('');}} styles={full}><PickerItem id="detect">{t('目标检测')}</PickerItem><PickerItem id="segment">{t('实例分割')}</PickerItem></Picker>}<Picker label={t('权重规格')} value={selected||'auto'} onChange={key=>setSelected(key==='auto'?'':String(key))} styles={full}><PickerItem id="auto">{t('按本机推荐')} · {recommended?.variant}</PickerItem>{options.map(m=><PickerItem id={m.id} key={m.id}>{m.label}</PickerItem>)}</Picker></div>
    {entry&&<article className="model-catalog-detail"><div className="feature-heading"><strong>{entry.label}</strong><span>{entry.mode==='download'?`${((entry.size||0)/1024**2).toFixed(1)} MB`:t('在官方页面选择文件')}</span></div><p className="microcopy">{!selected&&(hardware?(memory&&gpu?gpu.name+' · '+(memory/1024).toFixed(1)+' GiB':t('CPU 参考配置')):t('等待硬件检测，暂用轻量规格'))}</p><p className="microcopy">{family.startsWith('YOLO')?t('n 更轻量，s/m 均衡，l/x 更大；实际速度和精度取决于设备与数据。'):family==='LVFace'?t('T/S/B/L 从小到大；请选择 ONNX，当前人物识别不直接加载 PyTorch 权重。'):family==='SAM3'?t('SAM3 需要在官方页面申请访问并下载 sam3.pt，程序不代替你接受条款。'):t('下载官方模型包并解压，将检测 ONNX 放入 face/detector，识别 ONNX 放入 face/recognition。')}</p><p className="microcopy">{t('模型条款')}: {entry.license} · {t('目录核对日期')}: {state.models.checked}</p><code className="model-root">{state.models.root}/{entry.relative}</code><div className="engine-actions">{entry.mode==='download'&&<Button variant="accent" isDisabled={busy||entry.installed} onPress={()=>{setApplyModel(entry.task==='detect'&&!state.config.yolo);setConfirm(entry);}}>{entry.installed?t('文件已存在'):t('下载模型权重')}</Button>}<a className="official-model-link" href={entry.page} target="_blank" rel="noopener noreferrer">{t('官方说明与下载')} ↗</a></div>{family==='InsightFace'&&<InsightFaceGuide entry={entry}/>}{entry.sha256&&<details className="model-checksum"><summary>SHA-256</summary><code>{entry.sha256}</code></details>}</article>}
    <details className="workspace-details"><summary>{t('模型目录与设置')}</summary><p className="microcopy">{t('权重与引擎分别安装。下载不会自动加载进显存；已有选择保留，下载后可在设置中切换。')}</p><code className="model-root">{state.models.root}</code></details>
    <DialogContainer onDismiss={()=>setConfirm(null)}>{confirm&&<Dialog><Heading slot="title">{t('下载模型权重')}</Heading><Content><div className="dialog-body"><strong>{confirm.label} · {((confirm.size||0)/1024**2).toFixed(1)} MB</strong><p>{t('使用设置中选择的下载源，完成后验证文件大小和 SHA-256。')}</p>{confirm.task==='detect'&&<Checkbox isSelected={applyModel} onChange={setApplyModel}>{t('下载后设为当前检测模型')}</Checkbox>}<p>{t('模型条款')}: {confirm.license} · <a href={confirm.page} target="_blank" rel="noopener noreferrer">{t('官方说明与下载')}</a></p></div></Content><ButtonGroup><Button variant="secondary" onPress={()=>setConfirm(null)}>{t('取消')}</Button><Button variant="accent" isDisabled={busy} onPress={()=>{onAction('model-download',{id:confirm.id,apply:applyModel});setConfirm(null);}}>{t('开始下载')}</Button></ButtonGroup></Dialog>}</DialogContainer>
  </section>;
}

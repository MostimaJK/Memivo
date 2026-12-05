import React from 'react';
import {Picker,PickerItem,Text} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type:'macro'};
import {useI18n} from './i18n';

const knownFiles:Record<string,string>={
  'det_500m.onnx':'SCRFD-500M',
  'det_2.5g.onnx':'SCRFD-2.5G',
  'det_10g.onnx':'SCRFD-10G',
  'scrfd_10g_bnkps.onnx':'SCRFD-10G',
  'w600k_mbf.onnx':'MobileFaceNet · WebFace600K',
  'w600k_r50.onnx':'ResNet-50 · WebFace600K',
  'glintr100.onnx':'ResNet-100 · Glint360K'
};
function displayName(label:string){
  return knownFiles[label.toLowerCase()] ?? label
    .replace(/^(LVFace-[TSBL])_Glint360K.*$/i,'$1 · Glint360K')
    .replace(/^(SCRFD-[\d.]+[GM])\s*· 五点$/i,'$1');
}

export function ModelPicker({label,value,rows,onChange,disabled}:{label:string;value?:string;rows:{id:string;label:string;installed:boolean}[];onChange:(id:string)=>void;disabled?:boolean}){
  const {t}=useI18n();
  return <div className="inline-model-picker"><span aria-hidden="true">{t('模型')}</span><Picker aria-label={label} styles={style({width:'full'})} value={value||null} placeholder={t('选择模型')} isDisabled={disabled} onChange={id=>onChange(String(id))}>
    {rows.map(row=><PickerItem key={row.id} id={row.id} textValue={displayName(row.label)}><Text>{displayName(row.label)}<span className="model-state">{t(row.installed?'已安装':'未安装')}{row.installed&&<i aria-hidden="true"/>}</span></Text></PickerItem>)}
  </Picker></div>;
}

import React from 'react';
import {ModelPicker} from './ModelPicker';
import type {State} from './api';
import {useI18n} from './i18n';

export function FaceModelChoice({state,role,value,onChange}:{state:State;role:'detector'|'recognition';value:string;onChange:(path:string)=>void}){
  const {t}=useI18n();
  const key=(path:string)=>path.replaceAll('\\','/');
  const choices=new Map<string,{path:string;label:string;installed:boolean}>();
  for(const model of state.models.models.filter(m=>m.role===role&&m.mode==='download')){
    const path=key(state.models.root)+'/'+model.relative;
    choices.set(key(path),{path,installed:model.installed,label:model.label});
  }
  for(const file of state.models.items[role]){
    if(!choices.has(key(file.path)))choices.set(key(file.path),{path:file.path,label:file.name,installed:true});
  }
  if(value&&!choices.has(key(value)))choices.set(key(value),{path:value,installed:false,label:key(value).split('/').pop()||value});
  return <ModelPicker label={t(role==='detector'?'查找照片中的人脸':'辨认照片里的人')} value={key(value)} rows={Array.from(choices,([id,item])=>({...item,id}))} onChange={id=>onChange(choices.get(id)!.path)}/>;
}

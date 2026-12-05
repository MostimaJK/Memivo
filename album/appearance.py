"""Same-event body retrieval. Only explicit human decisions can enter exports."""
from pathlib import Path

import numpy as np

from .core import FeatureCache, fingerprint


def associate(faces, bodies):
    """A face must fit one upper body, and that body must have only one face."""
    owners = {}
    occupied = set()
    for face in faces:
        x1, y1, x2, y2 = face['bbox']
        x, y = (x1+x2)/2, (y1+y2)/2
        fits = [i for i, body in enumerate(bodies)
                for l,t,r,b in [body['bbox']] if l <= x <= r and t <= y <= t+.55*(b-t)]
        occupied.update(fits)
        # A wide merged detection can enclose a well-centred individual box.
        # Resolve only nested boxes of similar height, with a clear centre advantage.
        if len(fits) == 2:
            narrow,wide = sorted(fits,key=lambda i:bodies[i]['bbox'][2]-bodies[i]['bbox'][0])
            l,t,r,b = bodies[narrow]['bbox']
            L,T,R,B = bodies[wide]['bbox']
            width,height = r-l,b-t
            if (width>0 and height>0 and R-L>=1.8*width and .85*height<=B-T<=1.2*height
                    and L<=l+.05*width and R>=r-.05*width and abs(T-t)<=.1*height
                    and abs(x-(l+r)/2)<=.2*width and abs(x-(L+R)/2)>=.28*(R-L)
                    and (y-t)<=.30*height):
                fits=[narrow]
        if len(fits) == 1:
            owners.setdefault(fits[0], []).append(face)
    return {i:fs[0] for i,fs in owners.items() if len(fs)==1}, occupied


def rank(photos, observations):
    galleries = {}
    targets = []
    known = {}
    choices = {}
    for photo, bodies in zip(photos, observations, strict=True):
        known[photo['path']]={r['name'] for r in photo.get('references',[])} | {
            f['identity'] for f in photo['faces'] if f.get('identity') and f['status'] in ('matched','confirmed')}
        faces, occupied = associate(photo['faces'], bodies)
        event = (str(Path(photo['path']).parent), (photo.get('captured_at') or '')[:10])
        options = []
        for face in photo['faces']:
            name = face.get('identity')
            if not name or face['status'] not in ('matched','confirmed') or face in faces.values():
                continue
            x1,y1,x2,y2 = face['bbox']
            x,y=(x1+x2)/2,(y1+y2)/2
            boxes=[body['bbox'] for body in bodies for l,t,r,b in [body['bbox']]
                   if l<=x<=r and t<=y<=t+.55*(b-t)]
            if boxes:
                options.append(dict(name=name,boxes=boxes))
        choices[photo['path']]=options
        for i, body in enumerate(bodies):
            face = faces.get(i, {})
            manual = next((b for b in photo.get('references',[]) if b['bbox']==body['bbox']),None)
            if manual:
                galleries.setdefault(event,{}).setdefault(manual['name'],[]).append(body['vector'])
            elif face.get('identity') and not any(a['name']==face['identity'] for a in photo.get('references',[])) and face['status'] in ('matched','confirmed'):
                galleries.setdefault(event, {}).setdefault(face['identity'], []).append(body['vector'])
            elif i not in occupied or (face and face['status'] in ('unknown','review')):
                targets.append((event, photo['path'], body, face.get('candidates',[])))
    result = {p['path']:[] for p in photos}
    for event, path, body, face_candidates in targets:
        scores = sorted(((float(np.max(np.asarray(vectors) @ body['vector'])),name)
                         for name,vectors in galleries.get(event,{}).items()), reverse=True)
        if not scores:continue
        score,name=scores[0]
        # A weak face alone cannot promote identity. Agreement can nominate a photo for review.
        agrees=bool(face_candidates and face_candidates[0]['name']==name and face_candidates[0]['score']>=.35)
        if score < (.60 if agrees else .65) or (len(scores)>1 and score-scores[1][0]<.05):
            continue
        if name not in known[path]:
            result[path].append(dict(name=name,bbox=body['bbox'],score=round(score,4),status='pending',
                                     evidence='face_body' if agrees else 'body'))
    return dict(candidates=result, choices=choices)


class BodyExtractor:
    def __init__(self, paths, device):
        import onnxruntime as ort
        if device=='cuda':
            ort.preload_dlls(directory='')
        provider='CUDAExecutionProvider' if device=='cuda' else 'CPUExecutionProvider'
        if provider not in ort.get_available_providers():
            raise RuntimeError(f'{provider} 不可用')
        self.detector,self.encoder=[ort.InferenceSession(str(p),providers=[provider]) for p in paths]
        if any(s.get_providers()[0]!=provider for s in (self.detector,self.encoder)):
            raise RuntimeError('外观检索引擎未能启用所选设备。')

    def extract(self,path):
        import cv2
        from PIL import Image, ImageOps
        with Image.open(path) as source:
            rgb=np.asarray(ImageOps.exif_transpose(source).convert('RGB'))
        h,w=rgb.shape[:2]
        scale=640/max(h,w)
        rw,rh=max(1,round(w*scale)),max(1,round(h*scale))
        left,top=(640-rw)//2,(640-rh)//2
        canvas=np.full((640,640,3),114,np.uint8)
        canvas[top:top+rh,left:left+rw]=cv2.resize(rgb,(rw,rh))
        pred=self.detector.run(None,{'images':canvas.transpose(2,0,1)[None].astype('float32')/255})[0][0].T
        people=pred[(pred[:,4]>=.35)&(pred[:,4:].argmax(axis=1)==0)]
        if not len(people): return []
        boxes=people[:,:4].copy()
        boxes[:,:2]-=boxes[:,2:]/2
        ids=cv2.dnn.NMSBoxes(boxes.tolist(),people[:,4].tolist(),.34,.45)
        results=[]
        for i in np.asarray(ids).flatten():
            x,y,bw,bh=boxes[i]
            l,t=max(0,round((x-left)/scale)),max(0,round((y-top)/scale))
            r,b=min(w,round((x+bw-left)/scale)),min(h,round((y+bh-top)/scale))
            if r-l<12 or b-t<32:continue
            results.append(dict(bbox=[l,t,r,b]))
        return self.encode_boxes(rgb,results)

    def encode_boxes(self,rgb,results):
        import cv2
        crops=[]
        for item in results:
            l,t,r,b=item['bbox']
            crop=cv2.resize(rgb[t:b,l:r],(128,256)).astype('float32')/255
            crops.append(((crop-[.485,.456,.406])/[.229,.224,.225]).transpose(2,0,1))
        for start in range(0,len(crops),16):
            group=crops[start:start+16]
            batch=np.zeros((16,3,256,128),np.float32)
            batch[:len(group)]=group
            vectors=self.encoder.run(None,{'input':batch})[0]
            for record,vec in zip(results[start:start+len(group)],vectors):
                record['vector']=(vec/max(float(np.linalg.norm(vec)),1e-8)).tolist()
        return results


def retrieve(data, progress):
    photos=data['photos']
    workspace=Path(data['workspace'])
    workspace.mkdir(parents=True,exist_ok=True)
    cache=FeatureCache(workspace/'appearance.sqlite3')
    prefix='body-v1:'+':'.join(fingerprint(p) for p in data['models'])
    extractor=None
    observations=[]
    try:
        for i,p in enumerate(photos):
            progress(i,len(photos),'正在检索同场人物外观')
            key=prefix+':'+fingerprint(p['path'])
            bodies=cache.get(key)
            if bodies is None:
                if extractor is None:extractor=BodyExtractor(data['models'],data['device'])
                bodies=extractor.extract(p['path'])
                cache.put(key,bodies)
            for ref in p.get('references',[]):
                if not ref.get('manual') or any(b['bbox']==ref['bbox'] for b in bodies):
                    continue
                crop_key=key+':crop:'+','.join(map(str,ref['bbox']))
                manual=cache.get(crop_key)
                if manual is None:
                    from PIL import Image,ImageOps
                    if extractor is None:extractor=BodyExtractor(data['models'],data['device'])
                    with Image.open(p['path']) as image:
                        rgb=np.asarray(ImageOps.exif_transpose(image).convert('RGB'))
                    manual=extractor.encode_boxes(rgb,[dict(bbox=ref['bbox'])])
                    cache.put(crop_key,manual)
                bodies=bodies+manual
            observations.append(bodies)
        return rank(photos,observations)
    finally:
        cache.close()

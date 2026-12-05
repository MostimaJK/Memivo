from __future__ import annotations

import copy
import hashlib
import importlib.util
import json
import shutil
import os
import sys
import threading
import time
import uuid
from pathlib import Path

from album.core import IMAGE_SUFFIXES, export_albums, save_json

ROOT = Path(__file__).resolve().parents[1]


def revision(path):
    try:
        stat = Path(path).stat()
        return [stat.st_size, stat.st_mtime_ns]
    except OSError:
        return None


def recognition_signature(config):
    reference_paths = {path for paths in config['references'].values() for path in paths}
    rules = {k:config.get(k) for k in ('references','reference_faces','threshold','margin','detector','recognition')}
    rules['files'] = {p:revision(p) for p in reference_paths | {config['detector'],config['recognition']}}
    return hashlib.sha256(json.dumps(rules,sort_keys=True).encode()).hexdigest()


def current_face_result(photo,config):
    if not photo or not photo.get('processed') or photo.get('error'):
        return False
    stamp = revision(photo['path'])
    return stamp is not None and photo.get('album_revision') == [recognition_signature(config),stamp]


class Application:
    def __init__(self, home=None, backend_factory=None, detection_factory=None, sam_factory=None):
        self.home = Path(home or os.environ.get('MEMIVO_HOME') or ROOT / '.segmentflow')
        self.home.mkdir(parents=True, exist_ok=True)
        from .runtimes import RuntimeManager
        self.runtimes = RuntimeManager(self.home)
        from .datasets import DatasetStore
        from .training import TrainingStore
        self.datasets = DatasetStore(self.home)
        self.training = TrainingStore(self.home,self.datasets,self.runtimes)
        from .models import ModelStore
        self.models = ModelStore(os.environ.get('MEMIVO_MODEL_ROOT') or (self.home/'model' if home is not None else ROOT/'model'))
        self.lock = threading.RLock()
        self.window = None
        self.backend_factory = backend_factory
        self.detection_factory = detection_factory
        self.sam_factory = sam_factory
        self.detection = None
        self.cancel = threading.Event()
        self.worker = None
        self.report = None
        self.photos = []
        self.files = {}
        self.history = []
        self.undo_stack = []
        self.segment = None
        self.sam_backend = None
        self.sam_input_key = None
        self.config = dict(source='', workspace=str(self.home / 'project'), detector='',
                           recognition='', sam='', yolo='', device='cpu', threshold=.55, margin=.08, references={})
        self.preferences = {'language': 'zh-CN', 'album_export_dir': str(self.home / 'exports' / 'albums')}
        try:
            stored_preferences = json.loads((self.home / 'preferences.json').read_text(encoding='utf-8'))
            self.models.mirror = stored_preferences.get('model_mirror') is True
            self.preferences['model_mirror'] = self.models.mirror
            saved_dir = stored_preferences.get('album_export_dir')
            if isinstance(saved_dir, str) and Path(saved_dir).is_absolute():
                self.preferences['album_export_dir'] = saved_dir
            for key in ('auto_classify_import','use_appearance'):
                if isinstance(stored_preferences.get(key),bool):
                    self.preferences[key]=stored_preferences[key]
            if stored_preferences.get('release_after_task') is True:
                self.preferences['release_after_task'] = True
            if stored_preferences.get('language') in ('zh-CN', 'zh-TW', 'en-US'):
                self.preferences['language'] = stored_preferences['language']
        except (OSError, ValueError, AttributeError):
            pass
        self.task = dict(state='idle', kind='', done=0, total=0, message='准备就绪')
        saved = self.home / 'session.json'
        if saved.exists():
            try:
                self.config.update(json.loads(saved.read_text(encoding='utf-8')))
                self.restore_report()
            except (OSError, ValueError, KeyError):
                self.task['message'] = '上次项目未能恢复，请重新打开项目。'

        self.refresh_models()

    def refresh_models(self):
        self.models.scan()
        with self.lock:
            changes=self.models.defaults(self.config)
            if changes:
                self.config.update(changes)
                self.persist()
        return {'models':self.models.snapshot(self.config)}

    def register(self, path):
        import hashlib
        path = Path(path).resolve()
        key = hashlib.sha256(str(path).encode()).hexdigest()[:24]
        self.files[key] = path
        return key

    def view_photo(self, photo, processed=True):
        result = dict(photo, id=self.register(photo['path']), name=Path(photo['path']).name, processed=processed)
        try:
            from PIL import Image
            result.update(file_bytes=Path(photo['path']).stat().st_size, captured_at=None)
            with Image.open(photo['path']) as image:
                width, height = image.size
                exif = image.getexif()
                if exif.get(274, 1) in (5,6,7,8):
                    width, height = height, width
                from math import gcd
                divisor = gcd(width, height)
                result.update(width=width, height=height, aspect=f'{width // divisor}:{height // divisor}')
                from datetime import datetime
                original = exif.get_ifd(0x8769).get(36867) or exif.get(36867)
                if isinstance(original, str):
                    result['captured_at'] = datetime.strptime(original.strip('\0 '), '%Y:%m:%d %H:%M:%S').isoformat(' ')
        except (OSError, ValueError):
            pass
        return result

    def restore_report(self):
        for record in self.history:
            record.pop("image", None)  # File IDs belong to the project being closed.
        self.photos, self.files, self.report, self.undo_stack, self.segment = [], {}, None, [], None
        self.detection = None
        path = Path(self.config['workspace']) / 'report.json'
        if path.exists():
            self.report = json.loads(path.read_text(encoding='utf-8'))
            self.photos = [self.view_photo(p,p.get('processed',True)) for p in self.report['photos']]
        elif (Path(self.config['workspace']) / 'library.json').exists():
            records = json.loads((Path(self.config['workspace']) / 'library.json').read_text(encoding='utf-8'))
            self.photos = [self.view_photo(p, p.get('processed', False)) for p in records]
        for samples in self.config['references'].values():
            for sample in samples:
                self.register(sample)

    def persist(self):
        save_json(self.home / 'session.json', self.config)
        save_json(Path(self.config['workspace']) / 'project.json', self.config)
        save_json(Path(self.config['workspace']) / 'library.json', self.photos)

    def snapshot(self):
        with self.lock:
            return copy.deepcopy(dict(preferences=self.preferences, config=self.config, photos=self.photos, task=self.task,
                history=self.history[-30:], desktop=self.window is not None,
                dependencies={name: importlib.util.find_spec(name) is not None
                              for name in ('numpy', 'PIL', 'cv2', 'onnxruntime', 'insightface', 'ultralytics')},
                segment=self.segment, detection=self.detection, runtimes=self.runtimes.snapshot(),models=self.models.snapshot(self.config),
                datasets=self.datasets.snapshot(self.register),training=self.training.snapshot(),canUndo=bool(self.undo_stack)))

    def require_idle(self):
        if self.task['state'] == 'running':
            raise ValueError('请等待当前任务完成，或先停止任务。')

    @property
    def window_title(self):
        return {'zh-CN': 'Memivo · 影像工作台', 'zh-TW': 'Memivo · 影像工作臺',
                'en-US': 'Memivo · Photo workspace'}[self.preferences['language']]

    def start_task(self, kind, operation):
        with self.lock:
            self.require_idle()
            self.cancel.clear()
            self.task = dict(state='running', kind=kind, done=0, total=0, message='正在准备…')
            def run():
                started = time.perf_counter()
                try:
                    if kind in ('目标检测','人物识别','训练模型','评估模型','加载 YOLO','加载 SAM3') and self.sam_backend is not None:
                        self.sam_backend=None
                        import gc
                        gc.collect()
                        torch=sys.modules.get('torch')
                        if torch and torch.cuda.is_available():torch.cuda.empty_cache()
                    if kind in ('人物识别','训练模型','评估模型','转换 SAM3 标注'):
                        self.runtimes.close_detection()
                    immediate = self.preferences.get('release_after_task', False)
                    vision_task = kind in ('目标检测', 'SAM3 分割', '加载 YOLO', '加载 SAM3')
                    if immediate and vision_task:
                        target = 'detect' if kind in ('目标检测', '加载 YOLO') else 'segment'
                        self.runtimes.release_vision('segment' if target == 'detect' else 'detect')
                    try:
                        message = operation()
                    finally:
                        if immediate and kind in ('目标检测', 'SAM3 分割'):
                            self.runtimes.release_vision(target)
                            self.sam_backend = None
                    with self.lock:
                        stopped = self.cancel.is_set()
                        self.task.update(state='cancelled' if stopped else 'completed',
                                         message=message or ('已停止' if stopped else '完成'))
                except Exception as exc:
                    try:
                        log_file=self.runtimes.last_log_file if self.cancel.is_set() else self.runtimes.capture_exception(kind,exc)
                    except Exception:
                        log_file=''
                    with self.lock:
                        self.task.update(state='cancelled' if self.cancel.is_set() else 'failed', message=str(exc), error=str(exc),log_file=log_file)
                finally:
                    with self.lock:
                        self.history.append(dict(self.task, seconds=round(time.perf_counter()-started, 2),
                                                 time=time.strftime('%H:%M:%S')))
            self.worker = threading.Thread(target=run, name='memivo-worker', daemon=True)
            self.worker.start()
        return {'ok': True}

    def progress(self, done, total, message):
        with self.lock:
            self.task.update(done=done, total=total, message=message)

    def action(self, route, data):
        if route == 'segment-refine':
            return self.refine_segment(data)
        if route == 'vision-warmup':
            target=data.get('target')
            mode=data.get('mode','geometry')
            if target not in ('detect','segment') or mode not in ('geometry','text'):raise ValueError('模型加载参数无效。')
            with self.lock:
                self.require_idle()
                weights=self.config['yolo' if target=='detect' else 'sam'];device=self.config['device']
            if not weights or not Path(weights).is_file() or Path(weights).suffix.lower()!='.pt':raise ValueError('请先选择有效的本地模型权重。')
            def warmup():
                payload=dict(target=target,mode=mode,device=device)
                payload['weights' if target=='detect' else 'model']=weights
                if self.runtimes.python_for('vision'):self.runtimes.job('vision','warmup',payload,self.cancel.is_set,self.progress)
                else:self.runtimes.resident_job(sys.executable,'warmup',payload,self.cancel.is_set,self.progress)
                return '模型已加载就绪。'
            return self.start_task('加载 YOLO' if target=='detect' else '加载 SAM3',warmup)
        if route == 'vision-release':
            target=data.get('target')
            if target not in ('detect','segment'):raise ValueError('关闭参数无效。')
            def release():
                self.runtimes.release_vision(target)
                return '模型已关闭，内存与显存已释放。'
            return self.start_task('卸载模型',release)
        if route == 'diagnostics-open':
            if os.name != 'nt' or self.window is None:
                raise ValueError('请在桌面程序中打开日志文件夹。')
            os.startfile(self.runtimes.log_root)
            return {'ok':True}
        if route == 'segment-open':
            if os.name != 'nt' or self.window is None:
                raise ValueError('请在桌面程序中打开结果文件夹。')
            with self.lock:
                if not self.segment or data.get('id') != self.segment['photo']:
                    raise ValueError('请先生成当前图像的分割结果。')
                folder = Path(self.segment['directory']).resolve()
            if folder.parent != (self.home/'segments').resolve() or not folder.is_dir():
                raise ValueError('结果文件夹不可用。')
            os.startfile(folder)
            return {'ok': True}
        if route == 'models-scan':
            self.require_idle()
            return self.refresh_models()
        if route == 'models-open':
            if os.name!='nt' or self.window is None:raise ValueError('请在桌面程序中打开模型文件夹。')
            os.startfile(self.models.root)
            return {'ok':True}
        if route == 'model-download':
            entry = next((m for m in self.models.catalog['models'] if m['id']==data.get('id')), None)
            apply_model = data.get('apply') is True
            if apply_model and (not entry or entry.get('role')!='yolo' or entry.get('task')!='detect'):
                raise ValueError('请选择目标检测权重。')
            def download():
                message=self.models.download(data.get('id'),self.cancel.is_set,self.progress)
                self.refresh_models()
                if apply_model:
                    with self.lock:
                        self.config['yolo'] = str(self.models.root / entry['relative'])
                        self.persist()
                return message
            return self.start_task('下载官方模型',download)
        if route.startswith('dataset-') or route.startswith('training-'):
            return self.learning_action(route,data)
        if route == 'album-policy':
            key,value=data.get('key'),data.get('enabled')
            if key not in ('auto_classify_import','use_appearance') or not isinstance(value,bool):
                raise ValueError('无效的人物相册设置。')
            with self.lock:
                self.require_idle()
                updated=dict(self.preferences,**{key:value})
                save_json(self.home/'preferences.json',updated)
                self.preferences=updated
            return {'ok':True}
        if route == 'vision-release-policy':
            with self.lock:
                self.require_idle()
                value = data.get('enabled')
                if not isinstance(value, bool):
                    raise ValueError('无效的资源释放策略。')
                updated = dict(self.preferences, release_after_task=value)
                save_json(self.home / 'preferences.json', updated)
                self.preferences = updated
                if value:
                    self.runtimes.release_vision()
            return {'ok': True}
        if route == 'model-source':
            value = data.get('mirror')
            if not isinstance(value,bool):
                raise ValueError('无效的下载源。')
            with self.lock:
                self.require_idle()
                updated=dict(self.preferences,model_mirror=value)
                save_json(self.home/'preferences.json',updated)
                self.preferences=updated
                self.models.mirror=value
            return {'ok':True}
        if route == 'preferences':
            if set(data) - {'language','album_export_dir'} or data.get('language') not in ('zh-CN', 'zh-TW', 'en-US'):
                raise ValueError('不支持的界面语言。')
            with self.lock:
                updated = dict(self.preferences, language=data['language'])
                if 'album_export_dir' in data:
                    raw = data['album_export_dir']
                    if not isinstance(raw,str) or not raw.strip() or not Path(raw.strip()).is_absolute():
                        raise ValueError('请填写绝对文件夹路径。')
                    directory = Path(raw.strip())
                    if directory.exists() and not directory.is_dir():
                        raise ValueError('请选择文件夹。')
                    updated['album_export_dir'] = str(directory)
                save_json(self.home / 'preferences.json', updated)
                self.preferences = updated
                if self.window is not None:
                    self.window.set_title(self.window_title)
            return {'ok': True}
        if route == 'cancel':
            self.cancel.set()
            return {'ok': True}
        if route == 'environment-detect':
            return self.start_task('检测计算机环境', self.runtimes.scan)
        if route == 'engine-install':
            feature, profile = data.get('feature'), data.get('profile','auto')
            self.runtimes.directory(feature)
            return self.start_task('安装可选引擎', lambda:self.runtimes.install(feature,profile,self.cancel.is_set,self.progress))
        if route == 'engine-uninstall':
            feature = data.get('feature')
            self.runtimes.directory(feature)
            return self.start_task('卸载可选引擎',lambda:self.runtimes.uninstall(feature))
        if route == 'scan':
            return self.scan(data['path'])
        if route == 'import-drop':
            return self.import_drop(data['path'])
        if route == 'face-result-status':
            with self.lock:
                photo = next((p for p in self.photos if p['id']==data.get('id')),None)
                return {'current':current_face_result(photo,self.config)}
        if route == 'classify-person':
            name = data.get('name')
            with self.lock:
                if not self.config['references'].get(name):
                    raise ValueError('请先为这个人物登记参考照。')
                if not self.photos:
                    raise ValueError('请先向图库导入照片。')
            def classify():
                status = self.recognize(inline=True)
                if self.cancel.is_set():
                    return status
                with self.lock:
                    accepted = pending = unresolved = 0
                    for photo in self.photos:
                        bodies = [b for b in photo.get('appearance', []) if b['name'] == name]
                        accepted += bool(any(f.get('identity') == name and f['status'] in ('matched','confirmed') for f in photo['faces'])
                                         or any(b['status'] == 'confirmed' for b in bodies))
                        pending += any(b['status'] == 'pending' for b in bodies)
                        unresolved += (any(c['name'] == name for c in photo.get('appearance_choices', []))
                                       and self.preferences.get('use_appearance',True)
                                       and not any(a['name'] == name for a in photo.get('appearance_anchors', []))
                                       and not any(b.get('manual') and b['status']=='confirmed' for b in bodies))
                summary = f'{name}：已归档 {accepted} 张，外观待确认 {pending} 张。'
                if unresolved:
                    summary += f' 请在 {unresolved} 张参考照中选定人体框。'
                return summary + ' ' + status
            return self.start_task('识别图像分类', classify)
        if route == 'recognize':
            return self.recognize(data.get('id'), detector=data.get('detector'))
        if route == 'reveal-photo':
            with self.lock:
                photo = next((p for p in self.photos if p['id']==data.get('id')),None)
            if not photo or not Path(photo['path']).is_file():
                raise ValueError('照片已移动或文件不存在。')
            import subprocess
            path = Path(photo['path']).resolve()
            if os.name == 'nt':
                subprocess.Popen(['explorer.exe','/select,',str(path)])
            elif sys.platform == 'darwin':
                subprocess.Popen(['open','-R',str(path)])
            else:
                subprocess.Popen(['xdg-open',str(path.parent)])
            return {'ok':True}
        if route == 'export':
            with self.lock:
                if not self.report:
                    raise ValueError('请先运行识别并审核结果。')
                report = copy.deepcopy(self.report)
                person = data.get('person')
                if person is not None:
                    if person not in self.config['references']:
                        raise ValueError('请选择已登记的人物。')
                    report['export_person'] = person
                    for photo in report['photos']:
                        photo['appearance'] = [b for b in photo.get('appearance',[]) if b['name']==person]
                    for photo in report['photos']:
                        photo['faces'] = [f for f in photo['faces'] if f.get('identity')==person]
            def export():
                count = export_albums(report, data['path'], self.progress, self.cancel.is_set)
                return f'{"导出已停止" if self.cancel.is_set() else "导出完成"}：{count} 个人物照片关联'
            return self.start_task('导出原图', export)
        if route == 'segment':
            return self.segment_image(data)
        if route == 'detect':
            return self.detect_image(data)
        with self.lock:
            self.require_idle()
            if route == 'config':
                allowed = {'workspace','detector','recognition','sam','yolo','device','threshold','margin'}
                if set(data) - allowed:
                    raise ValueError('包含不支持的设置项。')
                updated = dict(self.config, **data)
                if updated['device'] not in ('cpu','cuda'):
                    raise ValueError('请选择 CPU 或 CUDA。')
                if not all(0 <= float(updated[k]) <= 1 for k in ('threshold','margin')):
                    raise ValueError('阈值必须介于 0 和 1 之间。')
                workspace = Path(updated['workspace']).resolve()
                source = Path(updated['source']).resolve() if updated['source'] else None
                if source and (workspace == source or source in workspace.parents):
                    raise ValueError('工作目录必须在照片目录之外。')
                # Workspace changes are a project switch, rather than moving an old report.
                if updated['workspace'] != self.config['workspace'] and self.photos:
                    raise ValueError('已有照片时请使用“打开项目”切换工作目录。')
                self.config = updated
                self.persist()
            elif route == 'open':
                config = json.loads(Path(data['path']).read_text(encoding='utf-8'))
                if not isinstance(config.get('references'), dict):
                    raise ValueError('不是有效的项目配置。')
                self.config.pop('input_paths', None)
                self.config.pop('person_notes', None)
                self.config.pop('reference_faces', None)
                self.config.update(config)
                self.restore_report()
                self.persist()
            elif route == 'remove-photo':
                photo_id = data.get('id')
                remaining = [p for p in self.photos if p['id'] != photo_id]
                if len(remaining) == len(self.photos):
                    return {'ok': True}
                paths = [p['path'] for p in remaining]
                if self.report:
                    report = dict(self.report, photos=[p for p in self.report['photos'] if self.register(p['path']) != photo_id])
                    save_json(self.report['report_path'], report)
                    self.report = report
                self.photos = remaining
                self.config['input_paths'] = paths
                self.undo_stack = [entry for entry in self.undo_stack if entry[0] in paths]
                if self.segment and self.segment['photo'] == photo_id:
                    self.segment = None
                if self.detection and self.detection['photo'] == photo_id:
                    self.detection = None
                self.persist()
            elif route == 'reference':
                name = str(data['name']).strip()
                paths = [str(Path(p).resolve()) for p in data['paths']]
                if not name or not paths or any(not Path(p).is_file() or Path(p).suffix.lower() not in IMAGE_SUFFIXES for p in paths):
                    raise ValueError('请填写姓名并选择有效的单人参考照片。')
                self.config['references'][name] = list(dict.fromkeys(self.config['references'].get(name, []) + paths))
                self.persist()
                if self.can_sort_library():
                    return self.recognize()
            elif route == 'person-note':
                name = data.get('name')
                note = data.get('note')
                if name not in self.config['references'] or not isinstance(note,str) or len(note)>2000:
                    raise ValueError('人物或备注无效。')
                self.config.setdefault('person_notes', {})[name] = note
                self.persist()
            elif route == 'mark-body':
                name=data.get('name')
                if name not in self.config['references'] or not self.report:
                    raise ValueError('请先点选人脸并登记人物，再补充外观参考。')
                photo=next((p for p in self.photos if p['id']==data.get('id')),None)
                box=data.get('bbox')
                if not photo or not isinstance(box,list) or len(box)!=4 or not all(type(v) is int for v in box):
                    raise ValueError('请选择一个人体范围。')
                l,t,r,b=box
                if not (0<=l<r<=photo.get('width',0) and 0<=t<b<=photo.get('height',0) and r-l>=12 and b-t>=32):
                    raise ValueError('框太小或超出照片，请框住完整人物。')
                from album.core import fingerprint
                report=copy.deepcopy(self.report)
                item=next(p for p in report['photos'] if p['path']==photo['path'])
                digest=fingerprint(photo['path'])
                if item.get('sha256') and item['sha256']!=digest:
                    raise ValueError('照片已更改，请重新检测。')
                bodies=[entry for entry in item.get('appearance',[]) if entry['bbox']!=box]
                bodies.append(dict(name=name,bbox=box,status='confirmed',manual=True))
                item.update(appearance=bodies,sha256=digest)
                save_json(report['report_path'],report)
                self.report=report
                photo.update(appearance=copy.deepcopy(bodies),sha256=digest)
                return self.action('classify-person',dict(name=name))
            elif route in ('appearance-review','appearance-anchor'):
                photo = next(p for p in self.photos if p['id']==data['id'])
                if route=='appearance-anchor':
                    if not any(c['name']==data['name'] and data['bbox'] in c['boxes'] for c in photo.get('appearance_choices',[])):
                        raise ValueError('请重新选择人物范围。')
                    report=copy.deepcopy(self.report)
                    item=next(p for p in report['photos'] if p['path']==photo['path'])
                    anchors=[a for a in item.get('appearance_anchors',[]) if a['name']!=data['name'] and a['bbox']!=data['bbox']]
                    anchors.append(dict(name=data['name'],bbox=data['bbox']))
                    item['appearance_anchors']=anchors
                    save_json(report['report_path'],report)
                    self.report=report
                    photo['appearance_anchors']=anchors
                    return self.start_task('更新外观候选',self.update_appearance)
                decision = data['status']
                if decision not in ('confirmed','rejected'):
                    raise ValueError('无效的复核操作。')
                report = copy.deepcopy(self.report)
                item = next(p for p in report['photos'] if p['path']==photo['path'])
                body = next((b for b in item.get('appearance',[]) if b['name']==data['name'] and b['bbox']==data['bbox']),None)
                if body is None or body['name'] not in self.config['references']:
                    raise ValueError('候选已更新。')
                body['status'] = decision
                save_json(report['report_path'],report)
                self.report = report
                photo['appearance'] = copy.deepcopy(item['appearance'])
            elif route == 'delete-album':
                name = data.get('name')
                if name not in self.config['references']:
                    raise ValueError('请选择已登记的人物。')
                def clear_identity(photos):
                    for photo in photos:
                        photo['appearance'] = [b for b in photo.get('appearance',[]) if b['name']!=name]
                        for face in photo.get('faces', []):
                            candidates = face.get('candidates', [])
                            if any(c['name'] == name for c in candidates):
                                face['candidates'] = [c for c in candidates if c['name'] != name]
                                face.pop('gap', None)
                            if face.get('identity') == name:
                                face.update(identity=None, status='review' if face.get('candidates') else 'unknown')
                                face.pop('reference_box', None)
                if self.report:
                    report = copy.deepcopy(self.report)
                    clear_identity(report['photos'])
                    save_json(report['report_path'], report)
                    self.report = report
                clear_identity(self.photos)
                for field in ('references','reference_faces','person_notes'):
                    self.config.get(field, {}).pop(name, None)
                self.undo_stack = [entry for entry in self.undo_stack if entry[2].get('identity') != name
                                   and all(c['name'] != name for c in entry[2].get('candidates', []))]
                self.persist()
            elif route == 'remove-reference':
                self.config.get('reference_faces', {}).pop(data['name'], None)
                self.config.get('person_notes', {}).pop(data['name'], None)
                self.config['references'].pop(data['name'], None)
                self.persist()
            elif route in ('review', 'mark-face'):
                photo = next(p for p in self.photos if p['id'] == data['id'])
                index = int(data['face'])
                if not 0 <= index < len(photo['faces']) or not self.report:
                    raise ValueError('请选择已检测的人脸。')
                identity = data.get('identity') or None
                marking = route == 'mark-face'
                if marking:
                    identity = (identity or '').strip()
                    note = data.get('note', '')
                    if not identity or len(identity) > 100 or not isinstance(note, str) or len(note) > 2000:
                        raise ValueError('请填写人物名称，并将备注限制在 2000 字内。')
                elif identity and identity not in self.config['references']:
                    raise ValueError('请先登记这位朋友。')
                canonical = next(p for p in self.report['photos'] if p['path'] == photo['path'])
                before = copy.deepcopy(canonical['faces'][index])
                reference_box = before.get('reference_box',before['bbox'])
                path = photo['path']
                owners = [name for name, boxes in self.config.get('reference_faces',{}).items()
                          if boxes.get(path)==reference_box]
                withdraw = not identity and bool(owners)
                if marking:
                    canonical['faces'][index]['reference_box'] = before['bbox']
                elif withdraw:
                    canonical['faces'][index].pop('reference_box',None)
                canonical['faces'][index].update(identity=identity, status='confirmed' if identity else 'rejected')
                try:
                    save_json(self.report['report_path'], self.report)
                except Exception:
                    canonical['faces'][index] = before
                    raise
                if marking or withdraw:
                    old_config = copy.deepcopy(self.config)
                    path = photo['path']
                    for other, selections in self.config.get('reference_faces', {}).items():
                        if other != identity and other in owners:
                            selections.pop(path)
                            self.config['references'][other] = [p for p in self.config['references'][other] if p != path]
                    if marking:
                        refs = self.config['references'].setdefault(identity, [])
                        if path not in refs:
                            refs.append(path)
                        self.config.setdefault('reference_faces', {}).setdefault(identity, {})[path] = before['bbox']
                        self.config.setdefault('person_notes', {})[identity] = note
                    try:
                        self.persist()
                    except Exception:
                        self.config = old_config
                        canonical['faces'][index] = before
                        save_json(self.report['report_path'], self.report)
                        self.persist()
                        raise
                    self.undo_stack.clear()
                else:
                    self.undo_stack.append((photo['path'], index, before))
                photo['faces'] = copy.deepcopy(canonical['faces'])
                if (marking or withdraw) and old_config.get('reference_faces') != self.config.get('reference_faces') and self.can_sort_library():
                    return self.recognize()
            elif route == 'undo':
                if not self.undo_stack or not self.report:
                    raise ValueError('没有可撤销的修改。')
                path, index, before = self.undo_stack[-1]
                canonical = next(p for p in self.report['photos'] if p['path'] == path)
                current = canonical['faces'][index]
                canonical['faces'][index] = before
                try:
                    save_json(self.report['report_path'], self.report)
                except Exception:
                    canonical['faces'][index] = current
                    raise
                next(p for p in self.photos if p['path'] == path)['faces'] = copy.deepcopy(canonical['faces'])
                self.undo_stack.pop()
            elif route == 'save-segment':
                if not self.segment:
                    raise ValueError('请先生成分割结果。')
                if data.get('id') and data['id'] != self.segment['photo']:
                    raise ValueError('图像已切换，请重新选择分割结果。')
                instance = data.get('instance', 'all')
                result = self.segment
                if instance != 'all':
                    try:
                        index = int(instance)
                    except (TypeError, ValueError) as exc:
                        raise ValueError('请选择有效的分割目标。') from exc
                    if not 0 <= index < len(self.segment.get('instances', [])):
                        raise ValueError('请选择有效的分割目标。')
                    result = self.segment['instances'][index]
                import shutil
                output = data.get('output', 'cutout')
                if output not in ('cutout', 'mask'):
                    raise ValueError('请选择透明抠图或黑白掩码。')
                key = 'mask' if output == 'mask' else ('crop' if data.get('crop') else 'cutout')
                target = Path(data['path']).expanduser().resolve() / f'{output}_{uuid.uuid4().hex[:10]}.png'
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(self.files[result[key]], target)
                self.record_image_export(target)
                return {'path': str(target)}
            elif route == 'save-detection':
                if not self.detection or data.get('id') != self.detection['photo']:
                    raise ValueError('请先检测当前图像。')
                target = Path(data['path']).expanduser().resolve() / f'detection_{uuid.uuid4().hex[:10]}.json'
                save_json(target, self.detection)
                return {'path': str(target)}
            else:
                raise ValueError('未知操作。')
        return {'ok': True}

    def scan(self, folder):
        source = Path(folder).resolve()
        if not source.is_dir() and not (source.is_file() and source.suffix.lower() in IMAGE_SUFFIXES):
            raise ValueError('请选择有效的图像或照片文件夹。')
        workspace = Path(self.config['workspace']).resolve()
        if workspace == source or source in workspace.parents:
            raise ValueError('照片目录不能包含工作目录。')
        def operation():
            paths = [source] if source.is_file() else sorted(p for p in source.rglob('*') if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES)
            if not paths:
                raise ValueError('此目录内没有支持的照片。')
            previous = {p['path']:p for p in self.photos} if str(source)==self.config['source'] else {}
            photos = []
            for index, path in enumerate(paths):
                if self.cancel.is_set():
                    return '已停止导入，原项目保持不变。'
                old = previous.get(str(path))
                photos.append(self.view_photo(old,old.get('processed',False)) if old else
                              self.view_photo(dict(path=str(path), faces=[], error=None), False))
                self.progress(index+1, len(paths), path.name)
            with self.lock:
                self.config.pop('input_paths',None)
                # A new source is a fresh project; avoid importing old human decisions.
                if str(source) != self.config['source']:
                    self.config['workspace'] = str(self.home / 'projects' / uuid.uuid4().hex[:12])
                    self.report, self.undo_stack, self.segment, self.detection = None, [], None, None
                self.config['source'] = str(source)
                if self.report:
                    self.report = dict(self.report, photos=copy.deepcopy(photos))
                    save_json(self.report['report_path'], self.report)
                self.photos = photos
                self.persist()
            return self.sort_after_import(f'已导入 {len(photos)} 张照片。')
        return self.start_task('导入照片', operation)

    def import_drop(self, folder):
        source=Path(folder).resolve()
        if source.parent!=(self.home/'imports').resolve() or not source.is_dir():
            raise ValueError('拖入图片目录不可用。')
        def operation():
            from album.core import fingerprint
            paths=sorted(p for p in source.iterdir() if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES)
            if not paths:raise ValueError('请拖入支持的图片文件。')
            with self.lock:photos=copy.deepcopy(self.photos)
            seen=set()
            for photo in photos:
                if self.cancel.is_set():return '已停止导入，原项目保持不变。'
                seen.add(photo.get('sha256') or fingerprint(photo['path']))
            added=0
            for index,path in enumerate(paths):
                if self.cancel.is_set():return '已停止导入，原项目保持不变。'
                key=fingerprint(path)
                if key not in seen:
                    photos.append(self.view_photo(dict(path=str(path),faces=[],error=None,sha256=key),False))
                    seen.add(key);added+=1
                self.progress(index+1,len(paths),path.name)
            with self.lock:
                if self.cancel.is_set():return '已停止导入，原项目保持不变。'
                if not self.config['source']:self.config['source']=str(source.parent)
                self.config['input_paths']=[p['path'] for p in photos]
                self.photos=photos
                if self.report:
                    self.report['photos']=copy.deepcopy(photos)
                    save_json(Path(self.config['workspace'])/'report.json',self.report)
                self.persist()
            return self.sort_after_import(f'已追加 {added} 张照片，重复图像已跳过。')
        return self.start_task('导入照片',operation)

    def can_sort_library(self):
        return (bool(self.photos and self.config['references']) and
                all(Path(self.config[k]).is_file() for k in ('detector','recognition')))

    def sort_after_import(self, message):
        if self.preferences.get('auto_classify_import',True) and self.can_sort_library() and not self.cancel.is_set():
            self.progress(0, len(self.photos), '正在更新人物相册…')
            return message + ' ' + self.recognize(inline=True)
        return message

    def recognize(self, photo_id=None, inline=False, detector=None):
        with self.lock:
            config = copy.deepcopy(self.config)
            if photo_id is not None:
                target = next((p for p in self.photos if p['id'] == photo_id), None)
                if target is None:
                    raise ValueError('照片已移出图库。')
                config.update(input_paths=[target['path']], single_photo=True)
                if detector:
                    config['detector'] = detector
                if current_face_result(target,config):
                    return {'cached':True}
        if not config['source'] or (photo_id is None and not config['references']):
            raise ValueError('请先导入照片并登记至少一位朋友。')
        def operation():
            for role in ('detector', 'recognition'):
                path = Path(config[role])
                if path.is_file():
                    continue
                entry = next((m for m in self.models.catalog['models']
                              if m.get('role') == role and m['mode'] == 'download'
                              and self.models.root / m['relative'] == path), None)
                if not entry:
                    raise ValueError('模型文件缺失，请在识别设置中重新选择。')
                self.models.download(entry['id'], self.cancel.is_set, self.progress)
            from album.service import run_project
            signature = recognition_signature(config)
            batch = photo_id is None and bool(self.photos)
            revisions = {p['path']:revision(p['path']) for p in self.photos if batch or p['id']==photo_id}
            if batch:
                pending = [p['path'] for p in self.photos if p.get('error') or not p.get('processed')
                           or p.get('album_revision') != [signature,revisions[p['path']]]]
                if not pending:
                    return '人物相册已是最新。'
                config.update(input_paths=pending, defer_report=True)
            self.runtimes.begin_execution('recognize',config['device'])
            managed = self.runtimes.python_for('face') if not self.backend_factory else None
            if managed:
                if config['device'] == 'cuda' and self.runtimes.records.get('face', {}).get('profile') not in ('cu128','cu13'):
                    raise ValueError('请先在功能中心将人物识别引擎切换为 NVIDIA 方案。')
                report = self.runtimes.job('face','recognize',{'config':config},self.cancel.is_set,self.progress)
            elif self.backend_factory:
                backend = self.backend_factory(config)
            else:
                from album.backend import FaceBackend
                backend = FaceBackend(config['detector'], config['recognition'], config['device'])
            if not managed:
                if hasattr(backend,'on_execution'):backend.on_execution=self.runtimes.record_execution
                report = run_project(config, backend, self.progress, self.cancel.is_set)
                if hasattr(backend,'execution_report'):
                    report['execution']=backend.execution_report();self.runtimes.record_execution(report['execution'])
            with self.lock:
                if report['cancelled'] or self.cancel.is_set():
                    return '已取消人物分类。'
                previous = {p['path']:p for p in self.photos}
                for item in report['photos']:
                    old = previous.get(item['path'],{})
                    if old.get('sha256') and old['sha256']==item.get('sha256'):
                        for field in ('appearance','appearance_choices','appearance_anchors'):
                            item[field]=old.get(field,[])
                    item['album_revision'] = [signature,revisions.get(item['path'])]
                if batch:
                    updates = {item['path']:self.view_photo(item) for item in report['photos']}
                    merged = [updates.get(p['path'],p) for p in self.photos]
                    combined = dict(report,photos=merged)
                    save_json(report['report_path'],combined)
                    self.report,self.photos = copy.deepcopy(combined),merged
                    self.undo_stack = [e for e in self.undo_stack if e[0] not in updates]
                    failures = sum(bool(p['error']) for p in updates.values())
                    return f'人物相册已更新：处理 {len(updates)} 张，失败 {failures} 张。'
                if photo_id is not None:
                    if report['cancelled'] or self.cancel.is_set():
                        return '已取消照片识别。'
                    item = report['photos'][0]
                    if item['error']:
                        raise ValueError(item['error'])
                    updated = self.view_photo(item)
                    photos = [updated if p['id'] == photo_id else p for p in self.photos]
                    merged = dict(report, photos=photos)
                    save_json(report['report_path'], merged)
                    self.report, self.photos = copy.deepcopy(merged), photos
                    self.undo_stack = [entry for entry in self.undo_stack if entry[0] != item['path']]
                    return f"当前照片检测到 {len(item['faces'])} 张人脸。"
                self.report = report
                self.photos = [self.view_photo(p) for p in report['photos']]
                self.undo_stack = []
            failures = sum(bool(p['error']) for p in report['photos'])
            return f'{"已停止" if report["cancelled"] else "整理完成"}：{len(report["photos"])} 张，{failures} 张失败，缓存命中 {report["cache_hits"]} 次。'
        def update():
            message = operation()
            if photo_id is None and not self.cancel.is_set() and self.runtimes.python_for('face') and self.report:
                try:
                    message += ' ' + self.update_appearance()
                except Exception as exc:
                    if not self.cancel.is_set():
                        self.runtimes.capture_exception('同场外观检索',exc)
                        message += f' 人脸结果已保存，外观检索未完成：{exc}'
            return message
        return update() if inline else self.start_task('人物识别', update)

    def appearance_models(self):
        paths=[]
        for key in ('person-yolov8n','appearance-osnet'):
            entry=next(m for m in self.models.catalog['models'] if m['id']==key)
            path=self.models.root/entry['relative']
            if not path.is_file():
                self.models.download(key,self.cancel.is_set,self.progress)
            paths.append(str(path))
        return paths

    def update_appearance(self):
        if not self.preferences.get('use_appearance',True):
            return '外观检索已关闭。'
        with self.lock:
            names=set(self.config['references'])
            photos=[dict({key:p.get(key) for key in ('path','sha256','faces','captured_at')}, references=[b for b in p.get('appearance',[]) if b['status']=='confirmed' and b['name'] in names]+[a for a in p.get('appearance_anchors',[]) if a['name'] in names and any(f.get('identity')==a['name'] for f in p['faces'])])
                    for p in self.photos if p.get('processed') and not p.get('error')]
        if not any(p['references'] or any(f.get('identity') in names for f in p['faces']) for p in photos):
            return '尚无可用的人物参考。'
        paths=self.appearance_models()
        signature=hashlib.sha256(json.dumps([3,photos,[(p,revision(p)) for p in paths]],sort_keys=True).encode()).hexdigest()
        if self.report.get('appearance_signature')==signature:
            return '外观候选已是最新。'
        result=self.runtimes.job('face','appearance',dict(photos=photos,models=paths,
            workspace=self.config['workspace'],device=self.config['device']),self.cancel.is_set,self.progress)
        with self.lock:
            if self.cancel.is_set():return '检索已停止。'
            report=copy.deepcopy(self.report)
            for p in report['photos']:
                decisions=[b for b in p.get('appearance',[]) if b['status']!='pending' and b['name'] in names]
                decided={(b['name'],tuple(b['bbox'])) for b in decisions}
                p['appearance_choices']=result['choices'].get(p['path'],[])
                p['appearance']=decisions+[b for b in result['candidates'].get(p['path'],[]) if (b['name'],tuple(b['bbox'])) not in decided]
            report['appearance_signature']=signature
            save_json(report['report_path'],report)
            self.report=report
            by_path={p['path']:p for p in report['photos']}
            for p in self.photos:
                for field in ('appearance','appearance_choices'):
                    p[field]=copy.deepcopy(by_path.get(p['path'],{}).get(field,[]))
        return '已更新同场外观候选。' 

    def detect_image(self, data):
        from .detection import validate_options, summarize
        conf, iou = validate_options(data)
        with self.lock:
            self.require_idle()
            path = self.files.get(data.get('id'))
            weights, device = self.config['yolo'], self.config['device']
        if path is None:
            raise ValueError('请选择一张已导入的照片。')
        if not weights or not Path(weights).is_file() or Path(weights).suffix.lower() != '.pt':
            raise ValueError('请选择已有的本地 YOLO .pt 权重。')
        def operation():
            started=time.perf_counter()
            self.progress(0, 0, 'YOLO 正在检测图像…')
            payload=dict(path=str(path),weights=weights,device=device,conf=conf,iou=iou)
            if not self.detection_factory and self.runtimes.python_for('vision'):
                prediction=self.runtimes.job('vision','detect',payload,self.cancel.is_set,self.progress)
            elif self.detection_factory:
                from scripts.detection_worker import DetectorSession
                session=DetectorSession(self.detection_factory)
                prediction=session.detect(payload,lambda message:self.progress(0,0,message))
            else:
                prediction=self.runtimes.detect_job(sys.executable,payload,self.cancel.is_set,self.progress)
            detections=prediction['detections']
            performance=prediction['performance']
            performance['total_ms']=round((time.perf_counter()-started)*1000,2)
            result = dict(photo=data['id'], source=str(path), model=str(Path(weights).resolve()),
                          conf=conf, iou=iou, width=prediction['width'], height=prediction['height'],
                          performance=performance,detections=detections, counts=summarize(detections), total=len(detections))
            with self.lock:
                if self.cancel.is_set():
                    return '检测已停止，原结果保持不变。'
                self.detection = result
                self.task["image"] = self.edit_target(data["id"], width=result["width"], height=result["height"])
            self.progress(1, 1, '检测完成')
            return f'检测完成：{len(detections)} 个目标。'
        return self.start_task('目标检测', operation)

    def learning_action(self,route,data):
        with self.lock:self.require_idle()
        key=data.get('dataset') or self.datasets.active
        if route=='dataset-import':
            def operation():
                result=self.datasets.import_images(key,data['path'],data.get('group',''),self.progress,self.cancel.is_set)
                return f"导入完成：{result['added']} 张，跳过 {result['skipped']} 张，失败 {len(result['errors'])} 张。"
            return self.start_task('导入标注图像',operation)
        if route=='dataset-version':
            def operation():
                self.datasets.export_version(key,self.cancel.is_set,self.progress)
                return '数据集版本已固定。'
            return self.start_task('创建数据集版本',operation)
        if route=='training-start':
            return self.start_task('训练模型',lambda:self.training.run(data,self.cancel.is_set,self.progress))
        if route=='training-evaluate':
            return self.start_task('评估模型',lambda:self.training.evaluate(data['run'],self.cancel.is_set,self.progress))
        if route=='dataset-sam-labels':
            image=next(i for i in self.datasets.load(key)['images'] if i['id']==data['image'])
            file_id=self.register(self.datasets.folder(key)/image['file'])
            if not self.segment or self.segment['photo']!=file_id:raise ValueError('请先为当前标注图像生成 SAM3 结果。')
            paths=[str(self.files[item['cutout']]) for item in self.segment['instances']]
            def operation():
                result=self.runtimes.job('vision','mask-polygons',{'paths':paths},self.cancel.is_set,self.progress)
                annotations=[a for a in image['annotations'] if a['id']!=data.get('replace')]+[dict(id=uuid.uuid4().hex,type='polygon',points=points,class_id=int(data['class_id']),source='sam3') for points in result['polygons']]
                self.datasets.save_labels(key,image['id'],annotations,False,False,data['revision'])
                return 'SAM3 轮廓已加入草稿，请人工确认。'
            return self.start_task('转换 SAM3 标注',operation)
        with self.lock:
            self.require_idle()
            if route=='dataset-create':self.datasets.create(data['name'],data.get('task','detect'))
            elif route=='dataset-select':self.datasets.select(data['dataset'])
            elif route=='dataset-class':self.datasets.add_class(key,data['name'])
            elif route=='dataset-rename-class':self.datasets.rename_class(key,int(data['class_id']),data['name'])
            elif route=='dataset-save':
                return self.datasets.save_labels(key,data['image'],data['annotations'],data.get('reviewed',False),data.get('negative',False),data['revision'])
            elif route=='dataset-group':self.datasets.set_group(key,data['image'],data['group'])
            elif route=='dataset-split':self.datasets.split(key,int(data.get('seed',42)))
            elif route=='dataset-set-split':self.datasets.set_split(key,data['image'],data['split'])
            elif route=='dataset-yolo-labels':
                dataset=self.datasets.load(key); image=next(i for i in dataset['images'] if i['id']==data['image'])
                if not self.detection or self.detection['photo']!=self.register(self.datasets.folder(key)/image['file']):
                    raise ValueError('请先检测当前标注图像。')
                for name in dict.fromkeys(item['name'] for item in self.detection['detections']):
                    if name not in {c['name'] for c in self.datasets.load(key)['classes']}:self.datasets.add_class(key,name)
                classes={c['name']:c['id'] for c in self.datasets.load(key)['classes']}
                annotations=list(image['annotations'])
                for item in self.detection['detections']:
                    if not any(a['type']=='box' and a['class_id']==classes[item['name']] and a['bbox']==item['bbox'] for a in annotations):
                        annotations.append(dict(id=uuid.uuid4().hex,type='box',bbox=item['bbox'],class_id=classes[item['name']],source='yolo'))
                self.datasets.save_labels(key,image['id'],annotations,False,False,data['revision'])
            elif route=='training-apply':
                self.config['yolo']=str(self.training.model(data['run']));self.persist()
            elif route=='training-export':return self.training.export_model(data['run'],data['path'])
            elif route=='dataset-export':
                import shutil
                folder,manifest=self.datasets.version(key,data['version'])
                target=Path(data['path']).resolve()/f"memivo-dataset-{manifest['id'][:8]}"
                if target==folder.resolve() or folder.resolve() in target.parents:raise ValueError('不能将数据集导出到自身目录。')
                if target.exists():raise ValueError('导出目录已存在，请选择其他目录。')
                shutil.copytree(folder,target)
                # Rebase the dataset root without modifying the original fixed version.
                config=json.loads((target/'data.yaml').read_text(encoding='utf-8'));config.pop('path',None);save_json(target/'data.yaml',config)
                from .datasets import digest
                manifest['files']['data.yaml']=digest(target/'data.yaml');save_json(target/'manifest.json',manifest)
                return {'path':str(target)}
            else:raise ValueError('Unknown learning operation.')
        return {'ok':True}

    def segment_image(self, data):
        with self.lock:
            path = self.files.get(data.get('id'))
            model = self.config['sam']
        if path is None:
            raise ValueError('请选择一张已导入的照片。')
        if not model or not Path(model).is_file():
            raise ValueError('请先在模型设置中选择 SAM3 权重。')
        def operation():
            segment_started = time.perf_counter()
            self.runtimes.begin_execution('segment',self.config['device'])
            import numpy as np
            from PIL import Image, ImageOps
            with Image.open(path) as image:
                original = ImageOps.exif_transpose(image).convert('RGB')
            width, height = original.size
            points = data.get('points', [])
            labels = data.get('labels', [])
            boxes = data.get('boxes', [])
            if len(points) != len(labels) or any(x not in (0,1) for x in labels):
                raise ValueError('点标记格式错误。')
            for x,y in points:
                if not 0 <= x < width or not 0 <= y < height:
                    raise ValueError('标记超出图像范围。')
            for x1,y1,x2,y2 in boxes:
                if not (0 <= x1 < x2 <= width and 0 <= y1 < y2 <= height):
                    raise ValueError('框选范围无效。')
            work = self.home / 'segments'
            work.mkdir(exist_ok=True)
            import hashlib
            stat=path.stat()
            source_key=hashlib.sha256(f'{path.resolve()}:{stat.st_mtime_ns}:{stat.st_size}'.encode()).hexdigest()[:24]
            normalized = work/'input.png'
            self.progress(0, 0, 'SAM3 正在分割图像…')
            confidence = float(data.get('conf', .3))
            iou = float(data.get('iou', .7))
            if not 0 <= confidence <= 1 or not 0 <= iou <= 1:
                raise ValueError('分割阈值必须介于 0 与 1 之间。')
            if not data.get('text','').strip() and not points and not boxes:
                raise ValueError('请添加点、框选或文本提示。')
            if self.sam_input_key!=source_key or not normalized.exists():
                original.save(normalized);self.sam_input_key=source_key
            if not self.sam_factory:
                self.sam_backend = None
                mask_file = work / f'masks-{uuid.uuid4().hex}.npz'
                try:
                    payload=dict(path=str(normalized),model=model,device=self.config['device'],conf=confidence,iou=iou,text=data.get('text',''),points=points,labels=labels,boxes=boxes,mask_file=str(mask_file))
                    if self.runtimes.python_for('vision'):self.runtimes.job('vision','segment',payload,self.cancel.is_set,self.progress)
                    else:self.runtimes.resident_job(sys.executable,'segment',payload,self.cancel.is_set,self.progress)
                    with np.load(mask_file,allow_pickle=False) as output:masks = [output[key] for key in output.files]
                finally:mask_file.unlink(missing_ok=True)
            else:
                if self.sam_backend is None or self.sam_backend.model_path!=model or getattr(self.sam_backend,'device','cpu')!=('0' if self.config['device']=='cuda' else 'cpu'):
                    self.sam_backend = self.sam_factory();self.sam_backend.model_path = model
                self.sam_backend.device = '0' if self.config['device'] == 'cuda' else 'cpu'
                if data.get('text','').strip():_,masks=self.sam_backend.process_text_prompt(str(normalized),data['text'],confidence,iou)
                else:_,masks=self.sam_backend.process_image(str(normalized),points,boxes,confidence,iou,labels=labels)
                if getattr(self.sam_backend,'execution',None):self.runtimes.record_execution(self.sam_backend.execution)
            if self.cancel.is_set():
                return '分割已停止，原结果保持不变。'
            masks = [np.asarray(mask, dtype=bool) for mask in masks if np.any(mask)]
            if not masks:
                raise ValueError('没有找到分割目标，请调整提示或阈值后重试。')
            export_started = time.perf_counter()
            result = self.write_segment(data['id'], original, masks)
            export_ms = (time.perf_counter() - export_started) * 1000
            self.runtimes.log('Segmentation output performance: ' + json.dumps(dict(
                export_ms=round(export_ms, 2), total_ms=round((time.perf_counter()-segment_started)*1000, 2),
                instances=len(masks), png_files=4+3*len(masks), single_instance_reused=len(masks)==1)))
            with self.lock:
                if self.cancel.is_set():
                    return '分割已停止，原结果保持不变。'
                self.segment = result
                self.task["image"] = self.edit_target(data["id"], result)
            return f'分割完成：{len(masks)} 个掩码，可导出透明 PNG。'
        return self.start_task('SAM3 分割', operation)

    def write_segment(self, photo_id, original, masks):
        import numpy as np
        from PIL import Image
        width, height = original.size
        work = self.home / "segments"
        combined = np.zeros((height, width), dtype=bool)
        for mask in masks:
            if mask.shape != (height, width):
                raise ValueError('分割掩码尺寸与图像不一致。')
            combined |= mask
        rgba = original.convert('RGBA')
        combined_alpha = Image.fromarray(combined.astype(np.uint8)*255)
        rgba.putalpha(combined_alpha)
        run_id = uuid.uuid4().hex
        output_dir = work / run_id
        output_dir.mkdir()
        mask_path = output_dir / 'mask.png'
        combined_alpha.save(mask_path)
        cutout = output_dir / 'cutout.png'
        rgba.save(cutout)
        crop = output_dir / 'crop.png'
        rgba.crop(rgba.getbbox()).save(crop)
        del rgba, combined_alpha
        instances = []
        for index, mask in enumerate(masks):
            item_path = output_dir / f'instance-{index+1}.png'
            crop_path = output_dir / f'instance-{index+1}-crop.png'
            item_mask_path = output_dir / f'instance-{index+1}-mask.png'
            if len(masks) == 1:
                # All three instance outputs equal the combined outputs. Keep
                # separate, independently editable files without re-encoding.
                shutil.copyfile(mask_path, item_mask_path)
                shutil.copyfile(cutout, item_path)
                shutil.copyfile(crop, crop_path)
                bounds = Image.fromarray(mask).getbbox()
            else:
                alpha = Image.fromarray(mask.astype(np.uint8)*255)
                item = original.convert('RGBA')
                item.putalpha(alpha)
                alpha.save(item_mask_path)
                bounds = item.getbbox()
                item.save(item_path)
                item.crop(bounds).save(crop_path)
                del item, alpha
            instances.append(dict(cutout=self.register(item_path), crop=self.register(crop_path),
                                  mask=self.register(item_mask_path), bbox=list(bounds)))
        from .image_ops import segmentation_overlay
        overlay = segmentation_overlay(original, combined)
        overlay_path = output_dir / 'overlay.png'
        Image.fromarray(overlay).save(overlay_path)
        return dict(photo=photo_id, count=len(masks), instances=instances,
                                    width=width, height=height, directory=str(output_dir.resolve()),
                                    mask=self.register(mask_path), cutout=self.register(cutout),
                                    crop=self.register(crop), overlay=self.register(overlay_path))


    def edit_target(self, photo_id, segment=None, width=None, height=None):
        return dict(photo=photo_id, name=self.files[photo_id].name,
                    width=width or segment['width'], height=height or segment['height'], segment=segment)

    def record_image_export(self, path):
        from PIL import Image
        with Image.open(path) as image:
            width, height = image.size
        with self.lock:
            target = self.edit_target(self.register(path), width=width, height=height)
            self.history.append(dict(kind='导出照片', state='completed', seconds=0,
                                     time=time.strftime('%H:%M:%S'), message=path.name, image=target))

    def refine_segment(self, data):
        import base64
        import io
        import numpy as np
        from PIL import Image, ImageOps
        with self.lock:
            self.require_idle()
            current = self.segment
            if not current or (data.get('photo'), data.get('revision')) != (current['photo'], current['mask']):
                raise ValueError('分割结果已更新，请重新打开编辑器。')
            changes = data.get('changes', {})
            instances = current['instances']
            if not changes or not set(changes).issubset({item['mask'] for item in instances}):
                raise ValueError('请选择本次分割的遮罩。')
            with Image.open(self.files[current['photo']]) as source:
                original = ImageOps.exif_transpose(source).convert('RGB')
            masks = []
            for item in instances:
                key = item['mask']
                source = io.BytesIO(base64.b64decode(changes[key], validate=True)) if key in changes else self.files[key]
                with Image.open(source) as image:
                    if image.size != original.size or image.format != 'PNG':
                        raise ValueError('遮罩尺寸或格式不匹配。')
                    mask = np.asarray(image.convert('L')) >= 128
                if mask.any():
                    masks.append(mask)
            if not masks:
                raise ValueError('所有遮罩均为空，请补回需要保留的部分。')
            result = self.write_segment(current['photo'], original, masks)
            self.segment = result
            self.history.append(dict(kind='修整分割结果', state='completed', seconds=0,
                                     time=time.strftime('%H:%M:%S'), message=self.files[current['photo']].name,
                                     image=self.edit_target(current['photo'], result)))
            return {'ok': True}

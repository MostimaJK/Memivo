from __future__ import annotations

import time
from pathlib import Path

from .core import GalleryIndex, overlap, FeatureCache, IMAGE_SUFFIXES, fingerprint, match_identity, save_json


def run_project(config, backend, progress=lambda done, total, message: None, cancelled=lambda: False):
    source = Path(config['source']).resolve()
    workspace = Path(config['workspace']).resolve()
    if not source.is_dir() and not (source.is_file() and source.suffix.lower() in IMAGE_SUFFIXES):
        raise ValueError('相册目录不存在。')
    if workspace == source or source in workspace.parents:
        raise ValueError('工作目录必须位于原始相册目录之外。')
    threshold, margin = float(config.get('threshold', .55)), float(config.get('margin', .08))
    if not 0 <= threshold <= 1 or not 0 <= margin <= 1:
        raise ValueError('匹配阈值和差距必须位于 0 到 1 之间。')
    if not config.get('references') and not config.get('single_photo'):
        raise ValueError('请至少登记一位朋友的参考照。')
    if 'input_paths' in config:
        if not isinstance(config['input_paths'],list) or any(not isinstance(p,str) for p in config['input_paths']):
            raise ValueError('导入的图像文件不可用，请检查项目文件。')
        paths=[Path(p).resolve() for p in config['input_paths']]
        if any(not p.is_file() or p.suffix.lower() not in IMAGE_SUFFIXES for p in paths):
            raise ValueError('导入的图像文件不可用，请检查项目文件。')
    else:
        paths = [source] if source.is_file() else sorted(p for p in source.rglob('*') if p.is_file() and p.suffix.lower() in IMAGE_SUFFIXES)
    if not paths:
        raise ValueError('目录内没有支持的照片。')
    workspace.mkdir(parents=True, exist_ok=True)
    cache = FeatureCache(workspace / 'features.sqlite3')
    hits = 0

    def extract(path, digest=None):
        nonlocal hits
        key = backend.cache_id + ':' + (digest or fingerprint(path))
        faces = cache.get(key)
        if faces is None:
            faces = backend.extract(str(path))
            cache.put(key, faces)
        else:
            hits += 1
        return faces

    started = time.perf_counter()
    report = {'schema': 1, 'source': str(source), 'workspace': str(workspace),
              'model_id': backend.model_id, 'providers': backend.providers,
              'threshold': threshold, 'margin': margin, 'photos': [], 'cancelled': False,
              'reference_errors': [], 'cache_hits': 0}
    try:
        gallery = {}
        reference_total = sum(map(len, config['references'].values()))
        reference_index = 0
        for name, references in config['references'].items():
            gallery[name] = []
            for path in references:
                if cancelled():
                    report['cancelled'] = True
                    break
                progress(reference_index, reference_total, f'读取人物参考照：{name}')
                reference_index += 1
                try:
                    faces = extract(path)
                    selected = config.get('reference_faces', {}).get(name, {}).get(path)
                    if selected is not None:
                        # A small change in detector precision can move a box by a few pixels.
                        def overlaps(face):
                            a, b, c, d = face['bbox']
                            l, t, r, bottom = selected
                            common = max(0, min(c, r)-max(a, l)) * max(0, min(d, bottom)-max(b, t))
                            union = (c-a)*(d-b) + (r-l)*(bottom-t) - common
                            return union > 0 and common / union >= .7
                        faces = [face for face in faces if overlaps(face)]
                    if len(faces) != 1:
                        raise ValueError(f'参考照必须恰好包含一张可检测的人脸，检测到 {len(faces)} 张。')
                    gallery[name].append(faces[0]['embedding'])
                except Exception as exc:
                    report['reference_errors'].append(f'{name} / {path}: {exc}')
        if any(config['references'].values()) and not any(gallery.values()) and not config.get('single_photo') and not report['cancelled']:
            raise ValueError('没有有效参考照。' + '\n'.join(report['reference_errors']))
        # Human labels belong to unchanged images; embeddings belong to a model space.
        gallery = GalleryIndex(gallery)
        previous = {}
        report_path = workspace / 'report.json'
        if report_path.exists():
            import json
            old = json.loads(report_path.read_text(encoding='utf-8'))
            if old.get('model_id') == backend.model_id:
                previous = {p['path']: p for p in old['photos']}
        progress(0, len(paths), '正在匹配图库照片…')
        for index, path in enumerate(paths):
            if cancelled():
                report['cancelled'] = True
                break
            photo = {'path': str(path), 'faces': [], 'error': None}
            try:
                photo['sha256'] = fingerprint(path)
                for face in extract(path, photo['sha256']):
                    result = {k: v for k, v in face.items() if k != 'embedding'}
                    result.update(match_identity(face['embedding'], gallery, threshold, margin))
                    photo['faces'].append(result)
                old_photo = previous.get(str(path), {})
                if old_photo.get('sha256') == photo['sha256']:
                    old_faces = old_photo.get('faces', [])
                    # Require an unambiguous correspondence in both directions.
                    matches = [[j for j,old in enumerate(old_faces) if overlap(face['bbox'],old['bbox']) >= .7]
                               for face in photo['faces']]
                    from collections import Counter
                    uses = Counter(j for row in matches for j in row)
                    for face, candidates in zip(photo['faces'],matches):
                        if not candidates:
                            continue
                        if len(candidates)!=1 or uses[candidates[0]]!=1:
                            if any(old_faces[j]['status'] in ('confirmed','rejected') for j in candidates):
                                face.update(identity=None,status='review')
                            continue
                        old = old_faces[candidates[0]]
                        if old['status'] in ('confirmed','rejected'):
                            face.update(identity=old['identity'],status=old['status'])
                            source_box = old.get('reference_box',old['bbox'])
                            if config.get('reference_faces',{}).get(old['identity'],{}).get(str(path)) == source_box:
                                face['reference_box'] = source_box
            except Exception as exc:
                photo['error'] = str(exc)
            report['photos'].append(photo)
            progress(index + 1, len(paths), f'匹配图库照片 · {path.name}')
        report['elapsed_seconds'] = round(time.perf_counter() - started, 3)
        report['cache_hits'] = hits
        # Cancelled runs preserve an existing completed report and its human decisions.
        filename = 'report.partial.json' if report['cancelled'] else 'report.json'
        report['report_path'] = str(workspace / filename)
        if not config.get("single_photo") and not config.get("defer_report"):
            save_json(report['report_path'], report)
        return report
    finally:
        cache.close()

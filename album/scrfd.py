"""Decode the nine-output SCRFD models shipped with the buffalo packs."""
import cv2
import numpy as np


def aligned_face(image, points):
    target = np.array([[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366],
                       [41.5493, 92.3655], [70.7299, 92.2041]], dtype=np.float64)
    # Least-squares similarity transform: translation, uniform scale and rotation.
    xy = np.asarray(points, dtype=float)
    centered = xy - xy.mean(axis=0)
    dest = target - target.mean(axis=0)
    denom = np.square(centered).sum()
    if denom < 1e-8:
        raise ValueError('无法对齐人脸关键点。')
    a = (centered * dest).sum() / denom
    b = (centered[:, 0] * dest[:, 1] - centered[:, 1] * dest[:, 0]).sum() / denom
    linear = np.array([[a, -b], [b, a]])
    transform = np.column_stack((linear, target.mean(axis=0) - linear @ xy.mean(axis=0)))
    return cv2.warpAffine(image, transform, (112, 112))


class Detector:
    def __init__(self, session):
        self.session = session
        self.input = session.get_inputs()[0].name
        if len(session.get_outputs()) != 9:
            raise ValueError('此轻量引擎需要带五点定位的三尺度 SCRFD 权重。')

    def detect(self, image, max_num=0):
        height, width = image.shape[:2]
        scale = 640 / max(height, width)
        w, h = max(1, int(width * scale)), max(1, int(height * scale))
        canvas = np.zeros((640, 640, 3), np.uint8)
        canvas[:h, :w] = cv2.resize(image, (w, h))
        blob = cv2.dnn.blobFromImage(canvas, 1/128, (640, 640), (127.5,)*3, swapRB=True)
        outputs = self.session.run(None, {self.input: blob})
        boxes, scores, points = [], [], []
        for level, stride in enumerate((8, 16, 32)):
            score = outputs[level].reshape(-1)
            indices = np.flatnonzero(score >= .5)
            grid = 640 // stride
            anchors = len(score) // (grid * grid)
            cells = indices // anchors
            centers = np.column_stack((cells % grid, cells // grid)) * stride
            distances = outputs[level+3].reshape(-1, 4)[indices] * stride
            box = np.column_stack((centers - distances[:, :2], centers + distances[:, 2:])) / scale
            boxes.extend(box)
            scores.extend(score[indices])
            landmarks = outputs[level+6].reshape(-1, 5, 2)[indices] * stride
            points.extend((centers[:, None] + landmarks) / scale)
        if not boxes:
            return [], []
        boxes = np.asarray(boxes)
        rects = np.column_stack((boxes[:, :2], boxes[:, 2:] - boxes[:, :2]))
        keep = np.asarray(cv2.dnn.NMSBoxes(rects.tolist(), list(map(float, scores)), .4999, .4)).reshape(-1)
        return np.column_stack((boxes[keep], np.asarray(scores)[keep])), np.asarray(points)[keep]

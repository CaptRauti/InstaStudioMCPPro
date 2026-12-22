"""Score only the used MP4 ranges. No network, stored frames or face identities."""
import json
import subprocess
import sys
import cv2 as cv
import numpy as np

cv.setNumThreads(2)
face = cv.CascadeClassifier(cv.data.haarcascades + 'haarcascade_frontalface_default.xml')  # ty: ignore[missing-attribute]
if face.empty():
    raise RuntimeError('Face detector unavailable')


def score(shot):
    raw = subprocess.check_output(['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-ss', str(shot['start']),
        '-protocol_whitelist', 'file', '-f', 'mov', '-i', shot['path'], '-t', str(shot['seconds']), '-an',
        '-vf', 'fps=5,scale=288:512:flags=area', '-pix_fmt', 'bgr24', '-f', 'rawvideo', '-'], timeout=90)
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 512, 288, 3)
    if len(frames) < max(2, int(shot['seconds'] * 5) - 1):
        raise ValueError('Incomplete sample')
    prev = None
    motion, warm, light = [], [], []
    faces = 0
    for frame in frames:
        gray = cv.cvtColor(frame, cv.COLOR_BGR2GRAY)
        faces += int(len(face.detectMultiScale(cv.equalizeHist(gray), 1.1, 5, minSize=(22, 22))) > 0)
        h, s, v = cv.split(cv.cvtColor(frame[:256], cv.COLOR_BGR2HSV))
        warm.append(((h < 28) & (s > 75) & (v > 100)).mean())
        light.append(gray.mean())
        small = cv.resize(gray, (144, 256), interpolation=cv.INTER_AREA)
        if prev is not None:
            flow = cv.calcOpticalFlowFarneback(prev, small, None, .5, 3, 17, 3, 5, 1.2, 0)
            motion.append(np.percentile(np.linalg.norm(flow, axis=2), 70))
        prev = small
    return dict(samples=len(frames), faceFrames=faces, motion=round(float(np.median(motion)), 3),
                warm=round(float(np.median(warm)), 3), light=round(float(np.median(light)), 1))


print(json.dumps([score(shot) for shot in json.loads(sys.argv[1])]))

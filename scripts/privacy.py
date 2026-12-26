"""Offline video inspection. Supply --output NEW.mp4 to pixelate every detected region."""
import argparse
import json
import math
import os
from pathlib import Path
import tempfile

# Restrict FFmpeg to single-file containers, not playlists or network protocols.
os.environ['OPENCV_FFMPEG_CAPTURE_OPTIONS'] = 'protocol_whitelist;file|format_whitelist;mov,mp4,m4a,3gp,3g2,mj2,avi,matroska,webm'
import cv2 as cv


def local(path):
    if not path.is_absolute() or str(path).startswith(('\\\\', '//')) or ':' in str(path)[len(path.drive):]:
        raise ValueError('Expected an absolute local path')
    if os.name == 'nt':
        import ctypes
        if ctypes.windll.kernel32.GetDriveTypeW(path.anchor) not in (2, 3, 5, 6):
            raise ValueError('Local drives only')
    return path


def detect(target):
    face = cv.CascadeClassifier(cv.data.haarcascades + 'haarcascade_frontalface_default.xml')
    hog = cv.HOGDescriptor()
    hog.setSVMDetector(cv.HOGDescriptor_getDefaultPeopleDetector())

    def boxes(frame):
        h, w = frame.shape[:2]
        scale = min(1, 1280 / max(w, h))
        view = cv.resize(frame, (max(1, round(w * scale)), max(1, round(h * scale))), interpolation=cv.INTER_AREA)
        gray = cv.equalizeHist(cv.cvtColor(view, cv.COLOR_BGR2GRAY))
        groups = {}
        if target != 'people':
            groups['faces'] = face.detectMultiScale(gray, 1.1, 5, minSize=(24, 24))
        if target != 'faces' and view.shape[0] >= 128 and view.shape[1] >= 64:
            groups['people'] = hog.detectMultiScale(view, winStride=(8, 8), padding=(8, 8), scale=1.05)[0]
        for kind, rects in groups.items():
            for x, y, width, height in rects:
                # Expand boxes to cover edges and map back to source pixels.
                sx, sy = w / view.shape[1], h / view.shape[0]
                yield (kind, max(0, int((x - width * .2) * sx)), max(0, int((y - height * .2) * sy)),
                       min(w, math.ceil((x + width * 1.2) * sx)), min(h, math.ceil((y + height * 1.2) * sy)))
    return boxes


def process(source, target, staged):
    capture = cv.VideoCapture(str(source), cv.CAP_FFMPEG)
    writer = None
    counts = {'faces': 0, 'people': 0}
    samples = []
    frames = hits = 0
    try:
        fps = capture.get(cv.CAP_PROP_FPS)
        expected = round(capture.get(cv.CAP_PROP_FRAME_COUNT))
        if not capture.isOpened() or not math.isfinite(fps) or fps <= 0 or expected <= 0:
            raise ValueError('Cannot decode video with known frame count and rate')
        boxes = detect(target)
        while True:
            ok, frame = capture.read()
            if not ok:
                break
            h, w = frame.shape[:2]
            if frames == 0:
                size = (w, h)
                if staged:
                    if w % 2 or h % 2:
                        raise ValueError('MP4 requires even dimensions')
                    writer = cv.VideoWriter(str(staged), cv.CAP_FFMPEG, cv.VideoWriter_fourcc(*'mp4v'), fps, size)
                    if not writer.isOpened():
                        raise ValueError('MP4 encoder unavailable')
            if size != (w, h):
                raise ValueError('Variable dimensions are unsupported')
            regions = list(boxes(frame))
            hits += bool(regions)
            for kind, left, top, right, bottom in regions:
                counts[kind] += 1
                if len(samples) < 100:
                    samples.append(dict(frame=frames, target=kind, xyxy=[left, top, right, bottom]))
                if writer is not None:
                    roi = frame[top:bottom, left:right]
                    mosaic = cv.resize(roi, (5, 5), interpolation=cv.INTER_AREA)
                    roi[:] = cv.resize(mosaic, (right-left, bottom-top), interpolation=cv.INTER_NEAREST)
            if writer is not None:
                writer.write(frame)
            frames += 1
        if frames != expected:
            raise ValueError(f'Incomplete decode: {frames} of {expected} frames')
    finally:
        capture.release()
        if writer is not None:
            writer.release()
    if staged:
        check = cv.VideoCapture(str(staged), cv.CAP_FFMPEG)
        try:
            for _ in range(frames):
                ok, image = check.read()
                if not ok or image.shape[:2] != (h, w):
                    raise ValueError('Output verification failed')
            if check.read()[0]:
                raise ValueError('Unexpected extra output frames')
        finally:
            check.release()
    return dict(frames=frames, fps=fps, width=w, height=h, framesWithDetections=hits,
                counts=counts, samples=samples, truncated=sum(counts.values()) > len(samples),
                reviewRequired=True, warning='Detections can miss people and faces. Review every frame before sharing.')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('file', type=Path)
    parser.add_argument('--target', choices=['faces', 'people', 'both'], default='both')
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    source = local(local(args.file).resolve(strict=True))
    if not source.is_file() or source.suffix.lower() not in {'.mp4', '.mov', '.m4v', '.avi', '.mkv'}:
        raise ValueError('Expected a local video file')
    if not args.output:
        return process(source, args.target, None)
    output = local(args.output)
    parent = local(output.parent.resolve(strict=True))
    if output.suffix.lower() != '.mp4' or os.path.lexists(output):
        raise ValueError('Expected a new .mp4 output; refusing overwrite')
    with tempfile.TemporaryDirectory(dir=parent) as folder:
        staged = Path(folder) / 'silent.mp4'
        result = process(source, args.target, staged)
        # Atomic no-clobber publication even if another job created output meanwhile.
        if os.name == 'nt':
            os.rename(staged, output)
        else:
            os.link(staged, output)
        return dict(result, output=str(output), silent=True, bytes=output.stat().st_size)


if __name__ == '__main__':
    try:
        print(json.dumps(main()))
    except (ValueError, OSError, cv.error) as error:
        raise SystemExit(str(error))

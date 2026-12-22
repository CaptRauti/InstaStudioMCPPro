"""Conservative per-shot correction of bright neutral foreground in real exports."""
import json, os, subprocess as sp, sys, tempfile
from pathlib import Path
import numpy as np
import cv2 as cv
from functools import lru_cache
from fractions import Fraction


def check_clock(video, audio, packets, total):
    for stream in (video, audio):
        unit = Fraction(stream['time_base'])
        if int(stream['start_pts']) != 0 or int(stream['duration_ts']) * unit != Fraction(total, 30):
            raise ValueError('Expected zero origin and exact A/V duration')
    # Presentation order, not decode order (B frames). A matching average can hide drift.
    step = Fraction(1, 30) / Fraction(video['time_base'])
    if (step.denominator != 1 or len(packets) != total or
            any(int(p['pts']) != i * step or int(p['duration']) != step
                for i, p in enumerate(sorted(packets, key=lambda p: int(p['pts']))))):
        raise ValueError('Expected an uninterrupted 30 fps presentation clock')


def inspect(file, ends, strict=False, *, aligned=False):
    info = json.loads(sp.check_output(['ffprobe','-v','error','-show_streams','-of','json',file]))['streams']
    v, = [s for s in info if s['codec_type']=='video']
    a, = [s for s in info if s['codec_type']=='audio']
    rate = v['r_frame_rate'] if aligned and not strict else v['avg_frame_rate']
    if (v['width'],v['height']) not in [(3840,2160),(1920,1080)] or rate!='30/1' or int(v['nb_frames'])!=ends[-1] or abs(float(a['duration'])-ends[-1]/30)>.05:
        raise ValueError('Expected exact 30 fps UHD/FHD timeline and matching audio')
    if strict:
        packets = json.loads(sp.check_output(['ffprobe','-v','error','-select_streams','v:0',
            '-show_entries','packet=pts,duration','-of','json',file]))['packets']
        check_clock(v, a, packets, ends[-1])
    raw = sp.check_output(['ffmpeg','-v','error','-xerror','-i',file,'-vf','select=not(mod(n\\,10)),scale=320:180','-fps_mode','passthrough','-pix_fmt','rgb24','-f','rawvideo','-'])
    frames = np.frombuffer(raw,np.uint8).reshape(-1,180,320,3)
    if len(frames)!=(ends[-1]+9)//10:
        raise ValueError('Incomplete decode')
    return v['width'], [frames[(start+9)//10:(end+9)//10] for start,end in zip([0]+ends,ends)]


def risk(images):
    # Concentrated bright, low-chroma areas touching the lower border, not a semantic detector.
    strip = images[:,-images.shape[1]//6:,:,:]
    mask = (strip.min(3)>157)&(np.ptp(strip,axis=3)<55)
    return float(np.mean([max(b.mean() for b in np.array_split(m,4,axis=1)) for m in mask]))


def choose(images):
    base = risk(images)
    best = (base,320,0,0)
    if base>.09:
        for w in (304,288,272,256,240):
            h = w*9//16
            for x in (0,(320-w)//2,320-w):
                y = (180-h)//6
                window = images[:,y:y+h,x:x+w]
                sky = (window[:,:h//3].mean(3)>200).mean()
                cost = risk(window)+.36*(1-w/320)+.15*max(0,sky-.55)
                if cost<best[0]-.01:
                    best = (cost,w,x,y)
    return best[1:]


@lru_cache(maxsize=1)
def face_models():
    cascade = getattr(cv, 'CascadeClassifier', None)
    if cascade is None:
        raise RuntimeError('OpenCV lacks cascade support; refusing correction')
    models = tuple(cascade(str(Path(cv.data.haarcascades) / f'haarcascade_{name}.xml'))
                   for name in ('frontalface_default', 'profileface'))
    if any(model.empty() for model in models):
        raise RuntimeError('Missing local face detector; refusing correction')
    return models


def face_hit(images):
    front, profile = face_models()
    for frame in images:
        gray = cv.cvtColor(frame, cv.COLOR_RGB2GRAY)
        for model, view in ((front, gray), (profile, gray), (profile, cv.flip(gray, 1))):
            if len(model.detectMultiScale(view, 1.1, 5, minSize=(18, 18))):
                return True
    return False


def assess_shot(images):
    # Seek camera-fixed, smooth foreground against a changing scene. This cannot
    # identify a car: an operator must still confirm the subject before writing.
    gray = images.mean(3, dtype=np.float32)
    motion = float(np.median(gray[:, 60:130].std(0)))
    strip = images[:, -30:]
    neutral = (strip.min(3) > 157) & (np.ptp(strip, axis=3) < 55)
    stable = (neutral.mean(0) > .8) & (gray[:, -30:].std(0) < 15)
    median = np.median(gray[:, -30:], axis=0)
    variance = cv.blur(median**2, (3, 3)) - cv.blur(median, (3, 3))**2
    _, labels, stats, _ = cv.connectedComponentsWithStats(stable.astype(np.uint8))
    anchored = 0
    for i, (_, y, width, height, area) in enumerate(stats[1:], 1):
        if y + height == 30 and width >= 48 and area >= 350:
            region = labels == i
            if region[-3:].any(0).sum() >= 12 and (variance[region] < 64).mean() >= .9:
                anchored = max(anchored, int(area))
    reasons = []
    if len(images) < 6:
        reasons.append('short-sample')
    if motion < 18:
        reasons.append('weak-background-change')
    if not anchored:
        reasons.append('no-stable-smooth-edge')
    if face_hit(images):
        reasons.append('possible-face')
    before = np.array([risk(f[None]) for f in images])
    crop = (320, 0, 0)
    after = before
    # Prefer the mildest centered crop; do not trade a bad frame for a good mean.
    for w in (304, 288):
        h, x = w*9//16, (320-w)//2
        y = (180-h)//6
        trial = np.array([risk(f[None, y:y+h, x:x+w]) for f in images])
        gain = before - trial
        if gain.mean() >= .12 and gain.min() >= .03:
            if not reasons:
                crop, after = (w, x, y), trial
            break
    else:
        reasons.append('insufficient-bounded-gain')
    return dict(samples=len(images), before=float(before.mean()), crop320=crop,
                simulatedAfter=float(after.mean()), eligible=not reasons, reasons=reasons,
                stableEdgePixels=anchored, backgroundChange=motion)


def correct(cfg):
    src,out = Path(cfg['file']),Path(cfg['output'])
    if out.exists():
        raise FileExistsError(out)
    ends = cfg['ends']
    width, blocks = inspect(src,ends)
    factor = width//320
    shots = list(map(assess_shot, blocks))
    before = [s['before'] for s in shots]
    changed = cfg.get('confirmedCarShots', [])
    if len(set(changed)) != len(changed) or any(type(i) is not int or not 0 <= i < len(shots)
            or not shots[i]['eligible'] for i in changed):
        raise ValueError('Invalid, duplicate or blocked car shot; run without confirmedCarShots for diagnostics')
    crops = [s['crop320'] if i in changed else (320, 0, 0) for i, s in enumerate(shots)]
    if not changed:
        return dict(changed=[], before=before, output=None, shots=shots)
    graph = ['[0:v]split='+str(len(ends))+''.join(f'[s{i}]' for i in range(len(ends)))]
    for i,(w,x,y) in enumerate(crops):
        start = ends[i-1] if i else 0
        graph.append(f'[s{i}]trim=start_frame={start}:end_frame={ends[i]},setpts=PTS-STARTPTS,crop={w*factor}:{w*9//16*factor}:{x*factor}:{y*factor},scale={width}:-2:flags=lanczos,setsar=1[v{i}]')
    graph.append(''.join(f'[v{i}]' for i in range(len(ends)))+f'concat=n={len(ends)}:v=1:a=0,setpts=N/(30*TB)[v]')
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        file = Path(tmp)/'candidate.mp4'
        encoder = ['h264_nvenc','-preset','p6','-b:v','70M'] if cfg.get('nvenc') else ['libx264','-preset','fast','-crf','17']
        sp.run(['ffmpeg','-n','-v','error','-filter_complex_threads','3','-i',src,'-filter_complex',';'.join(graph),'-map','[v]','-map','0:a:0','-c:a','copy','-c:v',*encoder,'-pix_fmt','yuv420p','-movflags','+faststart',file],check=True)
        size,checked = inspect(file,ends)
        after = list(map(risk,checked))
        if size!=width or any(after[i]>=before[i] for i in changed):
            raise ValueError('No verified improvement; candidate discarded')
        os.link(file,out)
    return dict(output=str(out),changed=changed,before=before,after=after,crops320=crops,shots=shots)


def analyze(cfg):
    width, blocks = inspect(cfg['file'], cfg['ends'], strict=True)
    return dict(width=width, shots=list(map(assess_shot, blocks)))


if __name__=='__main__':
    cfg = json.load(sys.stdin)
    print(json.dumps(analyze(cfg) if cfg.get('analysisOnly') else correct(cfg)))

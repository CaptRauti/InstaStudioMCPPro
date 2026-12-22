"""Offline X6 dual-fisheye proxy director. Native yaw is approximate, not gyro corrected."""
import json, sys, subprocess
from pathlib import Path
import cv2 as cv
import numpy as np


def cuts(wav, frames, count):
    if not 2 <= count <= 30 or not 75*count <= frames <= 240*count:
        raise ValueError('Use 2.5 to 8 seconds per shot')
    raw = subprocess.check_output(['ffmpeg','-v','error','-i',wav,'-ac','1','-ar','12000','-t',str(frames/30),'-f','f32le','-'])
    audio = np.frombuffer(raw, np.float32)
    if len(audio) < (frames-1)*400:
        raise ValueError('Short WAV')
    blocks = np.pad(audio[:frames*400],(0,max(0,frames*400-len(audio)))).reshape(frames,400)
    spectrum = np.abs(np.fft.rfft(blocks*np.hanning(400)))
    flux = np.maximum(0,np.diff(spectrum,axis=0)).sum(axis=1)
    edges = [0]
    for i in range(1,count):
        center = round(i*frames/count)
        idx = np.arange(center-14,center+15)
        edges.append(int(idx[np.argmax(flux[idx-1] * (1-abs(idx-center)/45))]))
    return edges+[frames]


def studio_yaw(lens, angle):
    return (angle + 180*(1-lens) + 180) % 360 - 180


def project(image, lens, angle, fov=76, width=320):
    # Approximate equidistant fisheye, slightly above optical axis to avoid nadir.
    h = image.shape[0]
    y,x = np.indices((width*9//16,width),dtype=np.float32)
    focal = width/(2*np.tan(np.deg2rad(fov/2)))
    x = (x-width/2)/float(focal)
    y = (y-width*9/32)/float(focal)-.07
    a = np.deg2rad(angle)
    z = np.cos(a)-x*np.sin(a)
    x = np.cos(a)*x+np.sin(a)
    r = np.hypot(x,y)
    scale = h*np.arctan2(r,z)/(np.maximum(r,1e-6)*np.deg2rad(200))
    return cv.remap(image,(h*(lens+.5)+x*scale).astype('f'),(h*.5+y*scale).astype('f'),cv.INTER_LINEAR)


def follow(rows, center):
    for label,x,area in sorted(rows[0],key=lambda b:(b[0]!=15,-b[2])):
        path=[x]
        for row in rows[1:]:
            matches=[u for tag,u,size in row if tag==label and abs(u-path[-1])<.22 and .45<size/area<2.2]
            if not matches:
                break
            path.append(min(matches,key=lambda u:abs(u-path[-1])))
        if len(path)==len(rows) and len(rows)>=3:
            angles=np.rad2deg(np.arctan((2*np.array(path)-1)*np.tan(np.deg2rad(38))))
            mid=np.clip(np.median(angles),-18,18)
            drift=np.clip((angles[-1]-angles[0])/2,-12,12)
            return [round(center+mid-drift),round(center+mid+drift)]
    return None


def border_loss(hsv, edges):
    # A large smooth warm patch entering the frame can be a nearby hand.
    h,s,v=cv.split(hsv)
    warm=((h<21)|(h>170)) & (s>44) & (v>70) & (edges==0)
    patches=[warm[:35],warm[-35:],warm[:,:45],warm[:,-45:]]
    return 3*max(0.,max(float(p.mean()) for p in patches)-.25)


def assess(img, net):
    gray = cv.cvtColor(img,cv.COLOR_BGR2GRAY)
    edges = cv.Canny(gray,60,130)
    lines = cv.HoughLinesP(edges,1,np.pi/180,45,minLineLength=85,maxLineGap=8)
    horizon = any(abs(y-v)<8 and 40<y<115 for x,y,u,v in ([] if lines is None else lines[:,0]))
    hsv = cv.cvtColor(img,cv.COLOR_BGR2HSV)
    blue = ((hsv[65:125,:,0]>84)&(hsv[65:125,:,0]<125)&(hsv[65:125,:,1]>40)).mean()
    # Prefer distant, open views; reject near-ground views without bright sky.
    sky = ((gray[:45]>145)&(hsv[:45,:,1]<145)).mean()
    roof = max(((part>175)&(sat<55)).mean() for part,sat in
               zip(np.hsplit(gray[-45:],4),np.hsplit(hsv[-45:,:,1],4)))
    obstruction = ((gray[-40:]>218)|(gray[-40:]<25)).mean()+.5*(edges[-40:].mean()<5)+1.4*roof
    score = min(gray.std()/35,1)+min(edges.mean()/20,1)+.5*horizon+min(blue*3,.8)-2*obstruction-4*(gray<10).mean()
    score += 1.8*min(sky,.65)-1.5*(sky<.08 and gray.mean()>80)
    objects = []
    boxes = []
    net.setInput(cv.dnn.blobFromImage(img,1/127.5,(300,300),(127.5,)*3))
    for _,label,conf,x,y,u,v in net.forward().reshape(-1,7):
        if label in (2,6,7,14,15) and conf>.55:
            objects.append('person' if label==15 else 'vehicle')
            if conf>.65 and (u-x)*(v-y)>.025 and min(x,y,1-u)>.025:
                boxes.append((int(label),float((x+u)/2),float((u-x)*(v-y))))
            score += .5 if min(x,y,1-u,1-v)>.03 else -.65
            if label==15 and min(x,y,1-u,1-v)<.025 and (u-x)*(v-y)>.055:
                score-=.9
    return float(score-border_loss(hsv,edges)),objects,boxes


def scan(file, proxy, net, length):
    cap = cv.VideoCapture(str(proxy))
    try:
        fps = cap.get(cv.CAP_PROP_FPS)
        if not fps or cap.get(3)!=2*cap.get(4):
            return []
        last = int(cap.get(7)*30/fps)-length-5
        if last<1:
            return []
        options = []
        for start,lens in [(s,l) for s in sorted({last//4,3*last//4}) for l in range(2)]:
            frames = []
            for t in (0,.5,1):
                cap.set(0,1000*(start+t*(length-1))/30)
                ok,img = cap.read()
                if not ok:
                    return []
                frames.append(img)
            grid=(-48,-24,0,24,48)
            values = [[assess(project(img,lens,a),net) for a in grid] for img in frames]
            scores = np.array([[v[0] for v in row] for row in values])
            tracks=[follow([row[j][2] for row in values],a) for j,a in enumerate(grid)]
            # Avoid a strong middle masking a poorly framed entrance or exit.
            stable = .7*scores.mean(0)+.3*scores.min(0)+np.array([.45 if t else 0 for t in tracks])
            k = int(stable.argmax())
            labels = [tag for row in values for tag in row[k][1]]
            drift = np.clip((scores[-1].argmax()-scores[0].argmax())*8,-12,12) or (5 if labels else 10)
            center = grid[k]
            drift=int(np.clip(drift,-6,6))
            options.append(dict(file=str(file),proxy=str(proxy),start=start,lens=lens,score=round(float(stable[k]),3),objects=labels,angles=[int(center-drift),int(center+drift)]))
            if tracks[k]:
                options[-1].update(angles=tracks[k],tracked=True)
            path=tracks[k] or [center-drift,center+drift]
            worst=min(assess(project(img,lens,a,82),net)[0] for img,a in zip(frames,np.linspace(path[0],path[1],3)))
            options[-1]['score']=round(.6*float(stable[k])+.4*worst,3)
            options[-1]['preview']=project(frames[1],lens,center)[:,:,::-1].copy()
        return options
    finally:
        cap.release()


def direct(cfg):
    net = cv.dnn.readNetFromCaffe(cfg['network'],cfg['weights'])  # ty: ignore[missing-attribute]
    mp = json.loads(Path(cfg['musicProject']).read_bytes())
    m, = [c for t in mp['tracks'] if t['type']==2 and t['audible'] for c in t['clips']]
    if m['leftTrim'] or not m['url'].lower().endswith('.wav') or not Path(m['url']).is_file():
        raise ValueError('Need untrimmed WAV start')
    edges = cuts(m['url'],mp['frames'],cfg['count'])
    lengths = np.diff(edges).tolist()
    target = cfg.get('sphereCount',len(lengths))
    if not 1 <= target <= len(lengths):
        raise ValueError('Invalid sphere count')
    folder = Path(cfg['folder']).resolve()
    options = []
    for f in sorted(folder.glob('VID_*_00_*.insv')):
        if f.name in cfg.get('exclude',[]) or not f.name.startswith('VID_'+cfg.get('date','')):
            continue
        proxy = f.with_name(f.stem.replace('VID_','LRV_',1).replace('_00_','_01_')+'.lrv')
        if proxy.exists():
            options.extend(scan(f,proxy,net,max(lengths)))
    from scene_labels import classify
    for o,scene in zip(options,classify([v.pop('preview') for v in options])):
        o['scene']=scene
    ranked = sorted(options,key=lambda o:-o['score'])
    chosen = []
    # Prefer another direction when comparably framed, not at any cost.
    def direction(o):
        return o['lens'], sum(o['angles'])
    remaining = ranked.copy()
    while remaining and len(chosen)<(target if 'sphereCount' in cfg else len(lengths)-1):
        recent = {direction(c) for c in chosen[-2:]}
        seen={c['scene'] for c in chosen}-{None,'other','uncertain'}
        best = max(remaining,key=lambda o:o['score']-.55*(direction(o) in recent)-.45*(o['scene'] in seen))
        chosen.append(best)
        remaining = [o for o in remaining if o['file']!=best['file']]
    for o in ranked:
        if len(chosen)==target:
            break
        if all(c['file']!=o['file'] or abs(c['start']-o['start'])>=max(lengths) for c in chosen):
            chosen.append(o)
    if len(chosen)!=target:
        raise ValueError('Not enough paired X6 sources')
    shots = []
    chosen.sort(key=lambda c:(c['file'],c['start']))
    for i,(c,n) in enumerate(zip(chosen,lengths)):
        start = c['start']

        views = [[studio_yaw(c['lens'],a),4,fov] for a,fov in zip(c['angles'],[80,72] if i%2==0 else [72,82])]
        shots.append(dict(file=c['file'],start=start,frames=n,**{'from':views[0],'to':views[1]}))
        shots[-1].update(scene=c['scene'],tracked=c.get('tracked',False))
    return dict(edges=edges,shots=shots,selected=chosen,views=len(options))


if __name__=='__main__':
    print(json.dumps(direct(json.load(sys.stdin))))

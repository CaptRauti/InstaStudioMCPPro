"""Render a portrait derivative; leave the mixed audio and all cut frames fixed."""
import json, sys, subprocess as sp, tempfile, os
from pathlib import Path
import cv2 as cv
import numpy as np

cv.setNumThreads(4)

ff = ['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-protocol_whitelist', 'file']


def verify(path, n):
    info = json.loads(sp.check_output(['ffprobe','-v','error','-protocol_whitelist','file','-f','mov','-show_streams','-of','json',str(path)]))
    v, a = info['streams']
    if (v['width']*16 != v['height']*9 or v['r_frame_rate']!='30/1' or int(v['nb_frames'])!=n or
        abs(float(v['duration'])-n/30)>.001 or a['codec_name']!='aac' or abs(float(a['duration'])-n/30)>.025):
        raise ValueError('Expected exact portrait export with matching AAC')
    return v['width'],v['height']


def plan(d):
    n = d['frames']
    pcm = np.frombuffer(sp.check_output(ff+['-f','wav','-i',d['music'],'-t',str(n/30),'-ac','1','-ar','12000','-f','f32le','-']),np.float32)
    power = (pcm.reshape(n,400)**2).mean(axis=1)
    beat = 1800/d['bpm']
    beats = np.rint(np.arange(d['phase']*30,n,beat)).astype(int)
    levels = {int(b):float(np.sqrt(power[b:b+int(beat)].mean())) for b in beats if b+beat<=n}
    peak = max(levels.values())
    # Four-beat RMS blocks. Do not invent an arc for a level track.
    blocks = list(levels)[::4]
    rms = np.array([np.sqrt(power[b:e].mean()) for b,e in zip(blocks,blocks[1:]+[n])])
    crest = int(np.argmax(rms))
    labels = ['steady']*len(blocks)
    if len(blocks)>=3 and rms[crest]>0 and np.ptp(rms)>.05*rms[crest]:
        for i,v in enumerate(rms):
            if v>=.98*rms[crest] or np.isclose(v,.98*rms[crest],rtol=1e-6,atol=0):
                labels[i]='peak'
            elif i<crest:
                labels[i]='build'
            elif max(rms[i:])<.95*rms[crest]:
                labels[i]='outro'
            else:
                labels[i]='release'
    d['sections']=[dict(frame=b,phase=labels[i],rms=round(float(rms[i]),4)) for i,b in enumerate(blocks)]
    def phase(b):
        return labels[int(np.searchsorted(blocks,b,side='right'))-1]
    def strength(b):
        return levels[b]/peak*{'build':.72,'peak':1,'release':.78,'outro':.4,'steady':1}[phase(b)]
    cues = []
    for shot in d['shots']:
        lo, hi = shot['start']+5, shot['end']-6
        choices = [b for b in levels if lo+20<=b<=hi-20]
        if shot['skip'] or not choices:
            continue
        b = max(choices,key=strength)
        energy = strength(b)
        shot['phase']=phase(b)
        if energy<.45:
            continue
        radius = min(round(2*beat), b-lo, hi-b)
        cues.append(dict(lo=lo,hi=hi,beat=b,radius=radius,energy=round(energy,3),phase=phase(b)))
    if not cues:
        raise ValueError('No suitable shot without face detections or FX')
    return cues


def curve(i,c):
    # Odd displacement with zero slope at both ends: no accumulated drift.
    x = (i-c['beat'])/c['radius']
    offset = .55*c['energy']*c['radius']*x*(1-x*x)**3 if abs(x)<1 else 0
    u = (i-c['lo'])/(c['hi']-c['lo'])
    return i+offset, np.sin(np.pi*u)**2


def render(d, cues, dest):
    W,H=d['width'],d['height']
    factor=W/270
    inp = ff+['-f','mov','-i',d['file'],'-an','-vf',f'scale={W}:{H}:in_color_matrix=bt709:flags=lanczos','-pix_fmt','bgr24','-f','rawvideo','-']
    out = ff[:-2]+['-f','rawvideo','-pix_fmt','bgr24','-s',f'{W}x{H}','-r','30','-protocol_whitelist','pipe','-i','pipe:0',
        '-protocol_whitelist','file','-f','mov','-i',d['file'],'-map','0:v','-map','1:a:0','-vf','scale=out_color_matrix=bt709,format=yuv420p',
        '-colorspace','bt709','-color_primaries','bt709','-color_trc','bt709','-c:v','libx264','-preset','veryfast','-crf','16','-c:a','copy','-movflags','+faststart',str(dest)]
    y,x = np.indices((H,W),dtype=np.float32)
    flow = cv.DISOpticalFlow.create(cv.DISOPTICAL_FLOW_PRESET_MEDIUM)
    def gray(f):
        return cv.cvtColor(cv.resize(f,(270,480),interpolation=cv.INTER_AREA),cv.COLOR_BGR2GRAY)
    with sp.Popen(inp,stdout=sp.PIPE) as dec, sp.Popen(out,stdin=sp.PIPE) as enc:
        assert dec.stdout is not None and enc.stdin is not None
        cache = {}
        cursor = -1
        try:
            for i in range(d['frames']):
                cue = next((c for c in cues if c['lo']<=i<=c['hi']),None)
                t,z = curve(i,cue) if cue else (i,0)
                j = int(t)
                while cursor<np.ceil(t):
                    cursor+=1
                    cache[cursor]=np.frombuffer(dec.stdout.read(W*H*3),np.uint8).reshape(H,W,3)
                for old in list(cache):
                    if old<j:
                        del cache[old]
                frame = cache[j]
                if cue and z>1e-6:
                    if 'anchor' not in cue:
                        g=gray(frame)
                        corners=cv.goodFeaturesToTrack(g,120,.025,9)
                        anchor=np.median(corners[:,0],axis=0)*factor if corners is not None else [W/2,H/2]
                        cue['anchor']=np.clip(anchor,[W*.25,H*.25],[W*.75,H*.75]).astype(int).tolist()
                    ax,ay=cue['anchor']
                    scale=float(1+.085*cue['energy']*z)
                    mx,my=(x-ax)/scale+ax,(y-ay)/scale+ay
                    f=t-j
                    if f>0:
                        nxt=cache[j+1]
                        a,b=gray(frame),gray(nxt)
                        def warp(img,start,end,part):
                            initial=np.zeros((*start.shape,2),np.float32)
                            delta=cv.resize(flow.calc(start,end,initial),(W,H))*(factor*part)
                            return cv.remap(img,mx-delta[:,:,0],my-delta[:,:,1],cv.INTER_LINEAR,borderMode=cv.BORDER_REFLECT_101)
                        frame=cv.addWeighted(warp(frame,a,b,f),1-f,warp(nxt,b,a,1-f),f,0)
                    else:
                        frame=cv.remap(frame,mx,my,cv.INTER_CUBIC)
                enc.stdin.write(frame.tobytes())
            enc.stdin.close()
            if dec.stdout.read(1) or dec.wait() or enc.wait():
                raise RuntimeError('Unexpected frame count or codec failure')
        finally:
            for proc in (dec,enc):
                if proc.poll() is None:
                    proc.kill()


if __name__=='__main__':
    data=json.loads(sys.argv[1])
    target=Path(data['output'])
    if target.exists():
        raise FileExistsError(target)
    data['width'],data['height']=verify(data['file'],data['frames'])
    if data['width'] not in (1080,2160):
        raise ValueError('Expected FHD or UHD portrait')
    cues=plan(data)
    if data.get('native'):
        print(json.dumps(dict(cues=cues,sections=data['sections'])))
        sys.exit(0)
    with tempfile.TemporaryDirectory(dir=target.parent) as folder:
        tmp=Path(folder)/'render.mp4'
        render(data,cues,tmp)
        if verify(tmp,data['frames'])!=(data['width'],data['height']):
            raise ValueError('Resolution changed')
        os.link(tmp,target)
    print(json.dumps(dict(output=str(target),frames=data['frames'],bpm=data['bpm'],cues=cues,sections=data['sections'])))

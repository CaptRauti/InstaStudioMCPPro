"""Compare aligned Studio renders. Feature overlap is not object identity."""
import json, sys, subprocess as sp
import cv2 as cv
import numpy as np
from render_feedback import inspect, risk


def motion(file, ends):
    cmd = ['ffmpeg','-v','error','-xerror','-i',file,'-vf','scale=640:360','-fps_mode','passthrough','-pix_fmt','gray','-f','rawvideo','-']
    scores = []
    with sp.Popen(cmd, stdout=sp.PIPE) as proc:
        assert proc.stdout is not None
        for start,end in zip([0]+ends, ends):
            rows = []
            for i in range(end-start):
                b = np.frombuffer(proc.stdout.read(640*360),np.uint8).reshape(360,640)
                if 4 <= i < end-start-4:
                    x = cv.goodFeaturesToTrack(a,300,.01,9)
                    row = [np.nan]*3
                    if x is not None and len(x)>=12:
                        y,s,_ = cv.calcOpticalFlowPyrLK(a,b,x,None)
                        ok = s.ravel()>0
                        if ok.sum()>=12:
                            m,inliers = cv.estimateAffinePartial2D(x[ok]-[320,180],y[ok]-[320,180],ransacReprojThreshold=2)
                            if m is not None and inliers.sum()>=12:
                                row = [*m[:,2],m[1,0]*200]
                    rows.append(row)
                a = b
            z = np.linalg.norm(np.diff(rows,axis=0),axis=1)
            valid = z[np.isfinite(z)]
            scores.append(float(np.median(valid)) if len(valid)>=.85*len(z) else None)
        if proc.stdout.read() or proc.wait():
            raise ValueError('Decode length or status mismatch')
    return scores


def overlap(a,b):
    sift = cv.SIFT.create(nfeatures=400)
    matcher = cv.BFMatcher()
    values = []
    for x,y in zip(a,b):
        _,u = sift.detectAndCompute(cv.cvtColor(x[25:155,48:272],cv.COLOR_RGB2GRAY),None)
        _,v = sift.detectAndCompute(cv.cvtColor(y[25:155,48:272],cv.COLOR_RGB2GRAY),None)
        if u is None or v is None or min(len(u),len(v))<15:
            continue
        values.append(sum(m.distance<.72*n.distance for m,n in matcher.knnMatch(u,v,k=2))/len(u))
    return float(np.median(values)) if len(values)>=len(a)*.7 else None


def analyze(cfg):
    cv.setNumThreads(3)
    ends = cfg['ends']
    clocks = []
    for key in ['reference','standard','directionLock']:
        packets = json.loads(sp.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_packets','-show_entries','packet=pts_time','-of','json',cfg[key]]))['packets']
        clocks.append(sorted(float(p['pts_time']) for p in packets))
    pts = np.array(clocks[0])
    gaps = np.flatnonzero(np.diff(pts)>.05)+1
    if (not clocks[0]==clocks[1]==clocks[2] or len(pts)!=ends[-1] or pts[0]!=0 or
            len(gaps)>1 or not set(gaps).issubset(ends[:-1]) or
            not np.allclose(np.diff(pts)*30,np.where(np.diff(pts)>.05,2,1),atol=.0001)):
        raise ValueError('Unaligned renders or unexpected timing gap')
    _,ref = inspect(cfg['reference'],ends,aligned=True)
    result = []
    for mode in ['standard','directionLock']:
        file = cfg[mode]
        _,shots = inspect(file,ends,aligned=True)
        result.append([dict(jitter=j,overlap=overlap(r,s),foreground=risk(s))
                       for j,r,s in zip(motion(file,ends),ref,shots)])
    return dict(gaps=gaps.tolist(), shots=list(zip(*result)))


if __name__ == '__main__':
    print(json.dumps(analyze(json.load(sys.stdin)),allow_nan=False))

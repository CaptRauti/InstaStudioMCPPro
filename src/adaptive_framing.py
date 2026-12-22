"""Estimate one stable reframing target per approved shot, not a tracker."""
import json, sys
import cv2 as cv
import numpy as np
from render_feedback import inspect, risk


def vanishing(frame):
    edges = cv.Canny(cv.cvtColor(frame,cv.COLOR_RGB2GRAY),55,150)
    lines = cv.HoughLinesP(edges,1,np.pi/180,24,minLineLength=25,maxLineGap=7)
    if lines is None:
        return None
    slopes = []
    for x,y,u,v in lines[:,0]:
        if min(y,v)<60 or max(y,v)<110 or max(y,v)>163 or abs(u-x)<5:
            continue
        m = (v-y)/(u-x)
        if .18<abs(m)<2.5:
            slopes.append((m,y-m*x))
    points = []
    for m,b in slopes:
        for n,d in slopes:
            if m<0<n:
                x = (d-b)/(m-n)
                if 20<x<300 and 60<m*x+b<135:
                    points.append(x/320)
    return float(np.median(points)) if points else None


def people(frames,net):
    centers = []
    for frame in frames:
        net.setInput(cv.dnn.blobFromImage(frame,1/127.5,(300,300),(127.5,)*3,swapRB=True))
        boxes = [(x,y,u,v) for _,label,c,x,y,u,v in net.forward().reshape(-1,7) if label==15 and c>.5 and v-y>.13]
        if boxes:
            x,y,u,v = np.array(boxes).T
            centers.append([(x.min()+u.max())/2,(y.min()+v.max())/2])
    return centers


def analyze(cfg):
    cv.setNumThreads(3)
    _,shots = inspect(cfg['file'],cfg['ends'],aligned=True)
    net = None
    result = []
    for spec in cfg['subjects']:
        frames = shots[spec['index']]
        roof = risk(frames)
        person = spec['kind']=='people'
        if person:
            if net is None:
                net = cv.dnn.readNetFromCaffe(cfg['network'],cfg['weights'])  # ty: ignore[missing-attribute]
            pts = people(frames,net)
        else:
            pts = [(x,.5) for f in frames if (x:=vanishing(f)) is not None]
        anchor = spec.get('anchor')
        if anchor is None and (len(pts)<max(3,len(frames)*.3) or np.std(np.array(pts)[:,0])>.13):
            result.append(dict(index=spec['index'],samples=len(pts),review=True,foreground=roof))
            continue
        x,y = anchor if anchor else np.median(pts,axis=0).tolist()
        tilt = np.clip((.52-y)*52,-14,10) if person else min(12,roof*17)
        result.append(dict(index=spec['index'],samples=len(pts),foreground=roof,center=[x,y],
                           source='anchor' if anchor else spec['kind'],pan=float(np.clip((.5-x)*105,-30,30)),
                           tilt=float(tilt),fov=0 if person else -min(16,roof*22)))
    return result


if __name__=='__main__':
    print(json.dumps(analyze(json.load(sys.stdin)),allow_nan=False))

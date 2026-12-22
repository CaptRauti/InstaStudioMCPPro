"""Match one subject through seven projected X6 proxy views."""
import json, sys
from pathlib import Path
import cv2 as cv
import numpy as np
from sphere_director import project, studio_yaw


def detect(img,net):
    net.setInput(cv.dnn.blobFromImage(img,1/127.5,(300,300),(127.5,)*3))
    out=[]
    for _,tag,p,x,y,r,b in net.forward().reshape(-1,7):
        if tag in (2,6,7,14,15) and p>.55 and min(x,y,1-r)>.01 and (r-x)*(b-y)>.009:
            out.append((int(tag),float((x+r)/2),float((y+b)/2),float((r-x)*(b-y)),float(p)))
    return out


def select(rows):
    paths=[]
    for first in rows[0]:
        path=[first]
        for row in rows[1:]:
            tag,x,y,a,_=path[-1]
            matches=sorted((np.hypot(u-x,v-y),obj) for obj in row for t,u,v,s,_ in [obj] if tag==t and .5<s/a<2 and np.hypot(u-x,v-y)<.17)
            if not matches or (len(matches)>1 and matches[1][0]-matches[0][0]<.04):
                break
            path.append(matches[0][1])
        if len(path)==7:
            score=np.mean([p+min(.25,a)-abs(x-.5)*.4 for _,x,y,a,p in path])+.15*(first[0]==15)
            paths.append((float(score),path))
    return max(paths,default=None)


def follow(shot,net):
    f=Path(shot['file'])
    proxy=f.with_name(f.stem.replace('VID_','LRV_',1).replace('_00_','_01_')+'.lrv')
    cap=cv.VideoCapture(str(proxy))
    images=[]
    try:
        if not cap.isOpened() or cap.get(3)!=2*cap.get(4):
            raise ValueError('Missing dual fisheye proxy')
        for i in range(7):
            frame=shot['start']+int((shot['frames']-1)*i/6+.5)
            cap.set(0,1000*frame/30)
            ok,img=cap.read()
            if not ok: raise ValueError('Short proxy')
            images.append(img)
    finally:
        cap.release()
    options=[]
    for lens in range(2):
        for angle in (-48,-24,0,24,48):
            rows=[detect(project(images[0],lens,angle),net)]
            if not rows[0]: continue
            rows.extend(detect(project(img,lens,angle),net) for img in images[1:])
            result=select(rows)
            if result: options.append((*result,lens,angle))
    if not options: return None
    score,path,lens,angle=max(options)
    xy=np.array([p[1:3] for p in path])
    smooth=np.pad(xy,((1,1),(0,0)),mode='edge')
    xy=(smooth[:-2]+2*smooth[1:-1]+smooth[2:])/4
    offsets=np.rad2deg(np.arctan((xy-.5)*[2,-1.125]*np.tan(np.deg2rad(38))))
    # X6 LRV right half faces Studio yaw zero, left half faces backwards.
    return dict(subject='person' if path[0][0]==15 else 'vehicle',lens=lens,score=round(score,3),views=[[round(studio_yaw(lens,angle+x),3),round(4+y,3),76] for x,y in offsets])


if __name__=='__main__':
    cfg=json.load(sys.stdin)
    net=cv.dnn.readNetFromCaffe(cfg['network'],cfg['weights'])  # ty: ignore[missing-attribute]
    print(json.dumps([follow(s,net) for s in cfg['shots']]))

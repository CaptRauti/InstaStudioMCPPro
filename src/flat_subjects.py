"""Local MobileNet SSD evidence for travel shots; no identity tracking."""
import json
import sys
import cv2 as cv


def subjects(net, img):
    net.setInput(cv.dnn.blobFromImage(img, 1/127.5, (300, 300), (127.5,)*3))
    found = set()
    for _, label, conf, x, y, u, v in net.forward().reshape(-1, 7):
        if conf < .65 or (u-x)*(v-y) < .025:
            continue
        if label == 15:
            found.add('person' if min(x, 1-u, y, 1-v) > .025 else 'edgePerson')
        elif label in (2, 6, 7, 14):
            found.add('vehicle')
    return found


def analyze(cfg):
    net = cv.dnn.readNetFromCaffe(cfg['network'], cfg['weights'])  # ty: ignore[missing-attribute]
    from scene_labels import classify
    rows, images, indices = [], [], []
    for group in cfg['groups']:
        cap = cv.VideoCapture(group['proxy'])
        try:
            for start in group['starts']:
                evidence = []
                for fraction in (.12, .5, .85):
                    if not cap.set(cv.CAP_PROP_POS_MSEC, (start+fraction*cfg['length'])*1000/30):
                        continue
                    ok, img = cap.read()
                    if ok:
                        if fraction == .5:
                            images.append(cv.resize(img,(320,180))[:,:,::-1].copy())
                            indices.append(len(rows))
                        evidence.append(subjects(net, img))
                rows.append(dict(samples=len(evidence), **{
                    tag: sum(tag in labels for labels in evidence)
                    for tag in ('person', 'edgePerson', 'vehicle')}))
        finally:
            cap.release()
    for i,scene in zip(indices,classify(images)):
        rows[i]['scene']=scene
    return rows


if __name__ == '__main__':
    print(json.dumps(analyze(json.load(sys.stdin))))

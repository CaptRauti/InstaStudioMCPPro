"""Bounded offline timing evidence, not an import or a location dump."""
from datetime import datetime
import json
from math import asin, cos, isfinite, radians, sin, sqrt
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET


def instant(text):
    if not re.fullmatch(r'\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:[0-5]\d)', text or ''):
        raise ValueError()
    return datetime.fromisoformat(text.replace('Z', '+00:00'))


def sample(pt, ns, t):
    values = pt.findall(ns+'ele')
    elevation = None
    if len(values) == 1:
        try:
            value = float(values[0].text or '')
            if isfinite(value) and abs(value) <= 1e6:
                elevation = value
        except ValueError:
            pass
    return t, radians(float(pt.attrib['lat'])), radians(float(pt.attrib['lon'])), elevation


def profile(edges):
    # Sweep half-open intervals. Never choose between competing tracks.
    events = []
    for i, (a, b, _, _) in enumerate(edges):
        events.extend([(a, 1, i), (b, -1, i)])
    active = set()
    last = unique = ambiguous = vertical = pieces = 0
    distance = peak = ascent = descent = 0.0
    low, high = float('inf'), -float('inf')
    preview = []
    for end, sign, i in sorted(events):
        dt = end-last
        if dt and len(active) > 1:
            ambiguous += dt
        elif dt and active:
            _, _, p, q = edges[next(iter(active))]
            t, lat, lon, h = p
            u, lat2, lon2, k = q
            hav = sin((lat2-lat)/2)**2 + cos(lat)*cos(lat2)*sin((lon2-lon)/2)**2
            metres = 2*6371000*asin(sqrt(min(1, hav)))
            speed = metres*1e6/(u-t)
            distance += metres*dt/(u-t)
            peak = max(peak, speed)
            unique += dt
            pieces += 1
            start_h = end_h = None
            if h is not None and k is not None:
                start_h = h+(k-h)*(last-t)/(u-t)
                end_h = h+(k-h)*(end-t)/(u-t)
                low = min(low, start_h, end_h)
                high = max(high, start_h, end_h)
                ascent += max(0, end_h-start_h)
                descent += max(0, start_h-end_h)
                vertical += dt
            if len(preview) < 64:
                preview.append(dict(fromMs=last/1000, toMs=end/1000, speedMps=speed,
                                    fromElevationM=start_h, toElevationM=end_h))
        last = end
        if sign == 1:
            active.add(i)
        else:
            active.remove(i)
    return dict(uniqueMs=unique/1000, ambiguousMs=ambiguous/1000, elevationMs=vertical/1000,
                distanceM=distance if unique else None, meanSpeedMps=distance*1e6/unique if unique else None,
                peakIntervalSpeedMps=peak if unique else None, minElevationM=low if vertical else None,
                maxElevationM=high if vertical else None, ascentM=ascent if vertical else None,
                descentM=descent if vertical else None, intervals=pieces, preview=preview,
                truncated=pieces > len(preview))


def coverage(path, start, duration, offset, gap, with_profile=0, left=0, right=None):
    window = right is not None
    if not window:
        right = duration
    if not 0 <= left < right <= duration:
        raise ValueError()
    limit = 8 * 1024 * 1024
    if not path.is_file() or path.stat().st_size > limit:
        raise ValueError()
    with path.open('rb') as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit or b'\0' in raw or b'<!DOCTYPE' in raw or b'<!ENTITY' in raw:
        raise ValueError()
    root = ET.fromstring(raw.decode('utf-8-sig'))
    if root.tag not in ('gpx', '{http://www.topografix.com/GPX/1/0}gpx', '{http://www.topografix.com/GPX/1/1}gpx'):
        raise ValueError()
    ns = root.tag[:-3]
    origin = instant(start)
    spans = []
    edges = []
    points = gaps = segments = 0
    for seg in root.findall(f'./{ns}trk/{ns}trkseg'):
        segments += 1
        prev = None
        for pt in seg.findall(ns+'trkpt'):
            if not (-90 <= float(pt.attrib['lat']) <= 90 and -180 <= float(pt.attrib['lon']) <= 180):
                raise ValueError()
            times = pt.findall(ns+'time')
            if len(times) != 1:
                raise ValueError()
            t = round((instant(times[0].text)-origin).total_seconds()*1000000) + offset*1000
            points += 1
            if with_profile:
                current = sample(pt, ns, t)
            if prev is not None:
                if t <= prev:
                    raise ValueError()
                if t-prev > gap*1000:
                    gaps += 1
                elif t > left and prev < right:
                    spans.append((max(left, prev), min(right, t)))
                    if with_profile:
                        edges.append((*spans[-1], previous, current))
            if with_profile:
                previous = current
            prev = t
    if not points or not isfinite(duration) or duration <= 0:
        raise ValueError()
    end, covered = left, 0
    missing = []
    for a, b in sorted(spans):
        if window and a > end:
            missing.append((end, a))
        covered += max(0, b-max(a, end))
        end = max(end, b)
    extra = {}
    if window:
        if end < right:
            missing.append((end, right))
        extra['window'] = dict(fromMs=left/1000, toMs=right/1000, sourceDurationMs=duration/1000,
                               missingCount=len(missing), missingPreview=[dict(fromMs=a/1000, toMs=b/1000)
                                                                        for a, b in missing[:64]])
    duration = right-left
    return dict(points=points, segments=segments, excludedGaps=gaps, offsetMs=offset, maxGapMs=gap,
                durationMs=duration/1000, coveredMs=covered/1000, uncoveredMs=(duration-covered)/1000,
                coverage='full' if covered == duration else 'partial' if covered else 'none',
                imported=False, syncVerified=False, **extra, **({'profile': profile(edges)} if with_profile else {}))


if __name__ == '__main__':
    try:
        print(json.dumps(coverage(Path(sys.argv[1]), sys.argv[2], *map(int, sys.argv[3:]))))
    except (OSError, ValueError, OverflowError, KeyError, ET.ParseError, LookupError):
        print(json.dumps(dict(error='Invalid GPX or timing: require UTF-8 track points with coordinates and increasing zoned timestamps per segment, up to 8 MiB.')))

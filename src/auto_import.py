"""Submit only the verified German Studio import picker via window messages."""
import json,sys,time
from pathlib import Path
import win32gui as gui
import win32process as proc

owner=int(sys.argv[1])
files=[Path(p) for p in json.load(sys.stdin)]
if not files or not all(p.is_absolute() and p.is_file() and p.suffix.lower() in ('.insv','.mp4') for p in files):
    raise ValueError('Expected existing absolute local video paths')
pid=proc.GetWindowThreadProcessId(owner)[1]
for _ in range(24):
    dialogs=[]
    gui.EnumWindows(lambda w,_: dialogs.append(w) if gui.IsWindowVisible(w) and gui.GetClassName(w)=='#32770' and proc.GetWindowThreadProcessId(w)[1]==pid and gui.GetWindowText(w)=='Bitte wählen Sie eine Datei oder einen Ordner' else None,None)
    if len(dialogs)==1:
        break
    time.sleep(.25)
else:
    raise RuntimeError('No unique Studio import dialog')
controls=[]
gui.EnumChildWindows(dialogs[0],lambda w,_: controls.append(w),None)
edit,=[w for w in controls if gui.GetClassName(w)=='Edit' and gui.GetDlgCtrlID(w)==1148]
button,=[w for w in controls if gui.GetClassName(w)=='Button' and gui.GetDlgCtrlID(w)==1 and gui.GetWindowText(w)=='Importieren']
text=' '.join('"'+str(p)+'"' for p in files)
if not gui.SendMessage(edit,12,0,text):
    raise RuntimeError('Cannot populate picker')
gui.PostMessage(button,245,0,0)

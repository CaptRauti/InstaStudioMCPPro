"""Read only a detached SQLite image. Never open a path from project JSON."""
import json
import sqlite3
import sys

con = sqlite3.connect(':memory:')
con.deserialize(sys.stdin.buffer.read())
con.execute('PRAGMA trusted_schema=OFF')
con.execute('PRAGMA query_only=ON')
con.execute('PRAGMA temp_store=MEMORY')
con.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 65536)
if con.execute("SELECT type FROM sqlite_master WHERE name='deep_track_areas'").fetchall() != [('table',)]:
    raise ValueError('Missing tracking table')
if con.execute('PRAGMA quick_check(1)').fetchall() != [('ok',)]:
    raise ValueError('Invalid database')
rows = con.execute('SELECT databaseid,time,src_time_stamp,pan,tilt,roll,fov,distance FROM deep_track_areas ORDER BY id LIMIT 30003').fetchall()
if len(rows) > 30002 or not all(type(v) in (float, int) for row in rows for v in row):
    raise ValueError('Unsupported samples')
json.dump(rows, sys.stdout, allow_nan=False, separators=(',', ':'))

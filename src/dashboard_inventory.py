"""Read installed resources only. A preview is not a selectable template."""
import json
from pathlib import Path
import sys
import xml.etree.ElementTree as ET


def inventory(data):
    web = data / 'web_dashboard'
    rows, issues, styles = {}, [], []
    try:
        root = ET.parse(data / 'dashboardSystem.xml')
        for style in root.findall('./style_list/style'):
            items = style.findall('./item_style_list/item_style')
            if not style.get('style_name') or not style.get('style_uuid') or not items:
                raise ValueError()
            styles.append(dict(name=style.get('style_name'), id=style.get('style_uuid'),
                               items=[dict(type=i.get('item_type'), visible={'true': True, 'false': False}.get(i.get('item_visible'))) for i in items]))
        if not styles:
            raise ValueError()
    except (OSError, ET.ParseError, ValueError, LookupError):
        issues.append('system-styles-unreadable')
        styles = []

    def row(name):
        return rows.setdefault(name.casefold(), dict(key=name, images=0, fonts=0, previews=0, imageGroups=[]))

    library = 'pages/sport/mask/template/library'
    for folder, field, extensions in [(web / 'src' / library, 'images', {'.png', '.svg', '.jpg'}),
                                      (web / library, 'fonts', {'.ttf', '.otf'}),
                                      (web / 'public/sport/controller/template', 'previews', {'.png', '.jpg', '.jpeg'})]:
        try:
            for entry in sorted(folder.iterdir()):
                if entry.is_symlink() or getattr(entry, 'is_junction', lambda: False)():
                    continue
                if field == 'previews':
                    if entry.is_file() and entry.suffix.lower() in extensions and entry.stat().st_size:
                        row(entry.stem)[field] += 1
                    continue
                base = entry / field
                if not base.is_dir() or base.is_symlink():
                    continue
                groups = set()
                for f in base.rglob('*'):
                    if not f.is_symlink() and f.suffix.lower() in extensions and f.is_file() and f.stat().st_size:
                        record = row(entry.name)
                        record[field] += 1
                        parts = f.relative_to(base).parts
                        if field == 'images' and len(parts) > 1:
                            groups.add(parts[0])
                if groups:
                    row(entry.name)['imageGroups'] = sorted(groups)
        except OSError:
            issues.append(field + '-unreadable')
    return dict(systemStyles=styles, webResources=[rows[k] for k in sorted(rows)], issues=issues,
                selectableVerified=False, renderedVerified=False)


if __name__ == '__main__':
    print(json.dumps(inventory(Path(sys.argv[1]) / 'data')))

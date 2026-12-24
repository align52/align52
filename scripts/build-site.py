"""Build the GitHub Pages site (the product page and the guide) into build/pages.

The site is static. Copy the reviewed assets and refuse incomplete or private files.
"""
from pathlib import Path
import re
import shutil
import sys

root = Path(__file__).resolve().parents[1]
site = root / 'site'
out = root / 'build' / 'pages'
# The install lines' scripts (site/install.sh, site/install.ps1), published as they are and as a .txt copy to read.
SCRIPTS = ('install.sh', 'install.ps1')

# Everything the pages name must be there: a picture or a script that is missing fails here, not on the public site.
missing = []
for page in (site / 'index.html', site / 'docs' / 'index.html'):
    if not page.is_file():
        missing.append(str(page.relative_to(root)))
        continue
    text = page.read_text()
    names = re.findall(r'(?:src|href)="([^"#]+)"', text)
    for group in re.findall(r'srcset="([^"]+)"', text):
        names += [part.split()[0] for part in group.split(',')]
    for name in names:
        if re.match(r'[a-z]+:', name):
            continue
        target = (page.parent / name)
        if name.endswith('/'):
            target = target / 'index.html'
        if target.resolve() in [(site / (s + '.txt')).resolve() for s in SCRIPTS]:
            continue
        if not target.exists():
            missing.append(f'{page.relative_to(root)} names {name}')
for css in site.rglob('*.css'):
    if css.is_file():
        for ref in re.findall(r'url\((?:"([^"]+)"|\'([^\']+)\'|([^)"\']+))\)', css.read_text()):
            name = next(x for x in ref if x).strip()
            if re.match(r'(?:[a-z]+:|data:)', name):
                continue
            if not (css.parent / name).exists():
                missing.append(f'{css.relative_to(root)} names {name}')
for name in ('tokens.css', 'raster-band.svg'):
    if not (site / 'app' / name).is_file():
        missing.append(f'site/app/{name}')
for name in SCRIPTS:
    if not (site / name).is_file():
        missing.append(f'site/{name}')
if missing:
    sys.exit('The site is incomplete. Restore the missing files:\n  ' + '\n  '.join(missing))

# Nothing from a person's machine: the only home folder a published file may name is the fixtures' invented one.
private = re.compile(r'/Users/(?!example/)[^\s"\'<>]*|/private/tmp/[^\s"\'<>]*|/home/[a-z][^\s"\'<>]*|[\w.-]+/\.claude/')
found = []
for file in sorted(site.rglob('*')):
    if file.is_file() and file.suffix in ('.html', '.css', '.js', '.ts', '.json', '.svg', '.txt', '.xml', '.md', '.sh', '.ps1', ''):
        for hit in private.findall(file.read_text(errors='replace')):
            found.append(f'{file.relative_to(root)}: {hit}')
if found:
    sys.exit('A private path would be published:\n  ' + '\n  '.join(found[:20]))

for src in ('tokens.css', 'kit/raster-band.svg'):
    if (root / 'ui/src' / src).read_bytes() != (site / 'app' / Path(src).name).read_bytes():
        print(f'::warning::Site copy differs from ui/src/{src}. Review and refresh with node scripts/render-site.cjs.')

if out.exists():
    shutil.rmtree(out)
shutil.copytree(site, out, ignore=shutil.ignore_patterns('src', '.DS_Store'))
(out / '.nojekyll').touch()
# The install lines' scripts are served as they are; GitHub Pages gives .sh and .ps1 a type a browser downloads, so a
# copy of each as .txt is what the page links for reading.
for name in SCRIPTS:
    shutil.copyfile(site / name, out / f'{name}.txt')
print(out)

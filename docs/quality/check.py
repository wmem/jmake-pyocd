#!/usr/bin/env python3
"""Documentation-only checks; never imports/builds the product."""
from pathlib import Path
import hashlib,json,re,subprocess

root=Path(__file__).resolve().parents[2]
base=json.loads((root/'docs/quality/protected-baseline.json').read_text())
files=subprocess.check_output(['git','ls-files','-z'],cwd=root).decode().split('\0')
groups={}
for group in ['product','evidence']:
 chosen=[f for f in files if f and ((f.startswith(('src/','assets/','native/','dist/','runtime/')) or f in ['package.json','package-lock.json']) if group=='product' else f.startswith('evidence/'))]
 h=hashlib.sha256()
 for f in sorted(chosen): h.update(f.encode()+b'\0'+hashlib.sha256((root/f).read_bytes()).digest())
 groups[group]={'files':len(chosen),'sha256':h.hexdigest()}
assert groups==base['groups'], 'product or original evidence bytes changed'
pages=[root/'README.md',root/'AGENTS.md',*sorted((root/'docs/usage').rglob('*.md')),*sorted((root/'docs/usage').rglob('*.mdoc')),*sorted((root/'docs/agent').rglob('*.md'))]
links=0
for p in pages:
 text=re.sub(r'```[\s\S]*?```','',p.read_text())
 for target in re.findall(r'\[[^\]]+\]\(([^)]+)\)',text):
  if re.match(r'^(?:https?:|mailto:|#)',target):continue
  dest=(p.parent/target.split('#')[0]).resolve()
  assert dest.is_relative_to(root),f'{p}: link escapes independent repository: {target}'
  assert dest.exists(),f'{p}: missing {target}'
  links+=1
# In the maintenance route, source and regression paths must exist exactly.
route=(root/'docs/agent/routes.md').read_text()
paths=re.findall(r'`((?:src|assets|native|runtime|dist|test|tests|scripts|licenses)/[^`]+)`',route)
for path in paths: assert (root/path).exists(),f'route has nonexistent path: {path}'
result={'status':'PASS','base':base['base'],'pages':len(pages),'localLinks':links,'routePaths':len(paths),'protected':groups}
(root/'docs/quality/check-result.json').write_text(json.dumps(result,indent=2)+'\n')
print(json.dumps(result,indent=2))

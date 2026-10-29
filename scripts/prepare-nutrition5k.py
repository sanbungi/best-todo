"""Download only official metadata, test IDs, and ten deterministic overhead photos."""
import csv, hashlib, io, json, urllib.request, xml.etree.ElementTree as ET
from pathlib import Path
from PIL import Image
ROOT = Path('artifacts/nutrition5k-benchmark')
BASE = 'https://storage.googleapis.com/nutrition5k_dataset/nutrition5k_dataset/'
def get(relative):
    with urllib.request.urlopen(BASE + relative, timeout=40) as r: return r.read()
for rel in ['metadata/dish_metadata_cafe1.csv','metadata/dish_metadata_cafe2.csv','dish_ids/splits/depth_test_ids.txt']:
    target=ROOT/'source'/Path(rel).name
    if not target.exists(): target.write_bytes(get(rel))
    print('source',rel, target.stat().st_size,flush=True)
ids=set((ROOT/'source/depth_test_ids.txt').read_text().split())
rows={}
for file in (ROOT/'source').glob('dish_metadata*.csv'):
    for row in csv.reader(io.StringIO(file.read_text())):
        if row and row[0] in ids:
            rows[row[0]]={k:float(row[i+1]) for i,k in enumerate(['kcal','weight_g','fat_g','carbs_g','protein_g'])}
# A stable hash permutation, selected before seeing model predictions or label magnitudes.
order=sorted(rows,key=lambda x:hashlib.sha256(('nutrition5k-mini-v1:'+x).encode()).hexdigest())
samples=[]
for dish in order:
    rel=f'imagery/realsense_overhead/{dish}/rgb.png'
    original=ROOT/'source'/f'{dish}.png'
    try:
        if not original.exists(): original.write_bytes(get(rel))
    except urllib.error.HTTPError as e:
        if e.code==404: print('missing image',dish,flush=True);continue
        raise
    image=Image.open(original).convert('RGB'); image.thumbnail((1024,1024))
    dest=ROOT/'images'/f'{dish}.jpg';image.save(dest,quality=80)
    samples.append({'id':dish,'image':str(dest),'image_source':BASE+rel,'sha256_source':hashlib.sha256(original.read_bytes()).hexdigest(),'sha256_input':hashlib.sha256(dest.read_bytes()).hexdigest(),'truth':rows[dish]})
    print('sample',dish,flush=True)
    if len(samples)==10: break
if len(samples)!=10: raise RuntimeError('Expected 10 matched samples')
manifest={'dataset':'Nutrition5k','split':'depth_test_ids.txt','protocol':'one overhead RGB photo; no depth; max edge 1024 JPEG quality 80','sampling':'first 10 available images in ascending SHA256(nutrition5k-mini-v1:<dish_id>), no label or prediction based selection','license':'CC BY 4.0','source':'https://github.com/google-research-datasets/Nutrition5k','samples':samples}
(ROOT/'manifest.json').write_text(json.dumps(manifest,indent=2))
print('ready:',len(samples),flush=True)

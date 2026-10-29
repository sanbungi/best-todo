"""Secondary scoring only: extract exactly one fenced JSON block from saved replies.
No new model requests; keep primary strict app outcomes unchanged in results.json.
"""
import json,re,copy
from pathlib import Path
root=Path('artifacts/nutrition5k-benchmark')
original=json.loads((root/'results.json').read_text())
scored=copy.deepcopy(original)
for row in scored['results']:
    if row['status']=='ok':continue
    raw=json.loads((root/row['response_file']).read_text())
    text=raw['body']['choices'][0]['message']['content']
    blocks=re.findall(r'```(?:json)?\s*\n(.*?)\n```',text,re.S|re.I)
    if len(blocks)!=1:continue
    try:
        p=json.loads(blocks[0]);foods=p['foods']
        assert isinstance(foods,list) and 1<=len(foods)<=10
        assert isinstance(p['assumptions'],str) and len(p['assumptions'])<=1000
        for food in foods:
            assert isinstance(food['name'],str) and 1<=len(food['name'])<=100
            for k in ['kcal','weight_g','protein_g','fat_g','carbs_g']:
                assert type(food[k]) in (float,int) and 0<=food[k]<=10000
    except (ValueError,KeyError,AssertionError,TypeError):continue
    row['primary_status']=row['status'];row['status']='ok';row['json_recovered']=True
    row['prediction']={**p,'model':row['model'],'cost':row['cost']}
    row['totals']={k:sum(f[k] for f in foods) for k in ['kcal','weight_g','protein_g','fat_g','carbs_g']}
(root/'scored-results.json').write_text(json.dumps(scored,ensure_ascii=False,indent=2))
print('Recovered without API calls:',sum(r.get('json_recovered',False) for r in scored['results']))

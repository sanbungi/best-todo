import json,statistics,csv
from pathlib import Path
base=Path('artifacts/nutrition5k-benchmark');out=base/'luna-thinking-low'
truth={s['id']:s['truth'] for s in json.loads((base/'manifest.json').read_text())['samples']}
off=[r for r in json.loads((base/'scored-results.json').read_text())['results'] if r['model']=='openai/gpt-6-luna']
low=json.loads((out/'results.json').read_text())['results'];ids=[i for i in truth if all(any(r['id']==i and r['status']=='ok' for r in rows) for rows in [off,low])]
summary={}
for name,rows in [('off',off),('low',low)]:
 selected=[r for r in rows if r['id'] in ids and r['status']=='ok'];tokens=[]
 for r in rows:
  raw=json.loads(((base if name=='off' else out)/r['response_file']).read_text());tokens.append(raw.get('body',{}).get('usage',{}).get('completion_tokens_details',{}).get('reasoning_tokens'))
 summary[name]={'attempts':len(rows),'success':sum(r['status']=='ok' for r in rows),'common_n':len(ids),'mae':{k:statistics.mean(abs(r['totals'][k]-truth[r['id']][k]) for r in selected) for k in ['kcal','weight_g','protein_g','fat_g','carbs_g']},'kcal_bias':statistics.mean(r['totals']['kcal']-truth[r['id']]['kcal'] for r in selected),'cost_usd':sum(r['cost'] or 0 for r in rows),'unknown_cost_count':sum(r['cost'] is None for r in rows),'mean_seconds':statistics.mean(r['milliseconds']/1000 for r in rows),'reasoning_tokens':tokens,'reasoning_tokens_total':sum(x or 0 for x in tokens),'monthly90_usd':sum(r['cost'] or 0 for r in rows)/len(rows)*90,'providers':sorted(set(r.get('provider') or 'unknown' for r in rows))}
summary['paired_kcal']=[{'id':i,'truth':truth[i]['kcal'],**{name:next(r['totals']['kcal'] for r in rows if r['id']==i) for name,rows in [('off',off),('low',low)]}} for i in ids]
(out/'summary.json').write_text(json.dumps(summary,indent=2))
with (out/'comparison.csv').open('w') as f:
 w=csv.DictWriter(f,fieldnames=['id','truth','off','low']);w.writeheader();w.writerows(summary['paired_kcal'])
print(json.dumps(summary,indent=2))

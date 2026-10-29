import csv, json, math, statistics
from pathlib import Path
ROOT=Path('artifacts/nutrition5k-benchmark')
manifest=json.loads((ROOT/'manifest.json').read_text())
results=json.loads((ROOT/'scored-results.json').read_text())['results']
truth={s['id']:s['truth'] for s in manifest['samples']}
models=list(dict.fromkeys(r['model'] for r in results))
common=[s['id'] for s in manifest['samples'] if all(any(r['id']==s['id'] and r['model']==m and r['status']=='ok' for r in results) for m in models)]
def metrics(rows):
    out={}
    for k in ['kcal','weight_g','protein_g','fat_g','carbs_g']:
        errors=[r['totals'][k]-truth[r['id']][k] for r in rows]
        actual=[truth[r['id']][k] for r in rows]
        if not errors: continue
        mae=statistics.mean(abs(e) for e in errors)
        out[k]={'mae':mae,'rmse':math.sqrt(statistics.mean(e*e for e in errors)),'bias':statistics.mean(errors),'normalized_mae_percent':100*mae/statistics.mean(actual),'mape_percent':statistics.mean([100*abs(e)/t for e,t in zip(errors,actual) if t>0]),'within20_count':sum(abs(e)<=0.2*t for e,t in zip(errors,actual))}
    return out
summary=[]
for model in models:
    attempted=[r for r in results if r['model']==model]
    rows=[r for r in attempted if r['status']=='ok']
    costs=[r['cost'] for r in attempted if r['cost'] is not None]
    summary.append({'model':model,'attempts':len(attempted),'success':len(rows),'direct_success':sum(r.get('primary_status',r['status'])=='ok' for r in attempted),'json_recovered':sum(bool(r.get('json_recovered')) for r in attempted),'failures':len(attempted)-len(rows),'metrics_available':metrics(rows),'metrics_common':metrics([r for r in rows if r['id'] in common]),'common_n':len(common),'cost_usd':sum(costs),'unknown_cost_count':len(attempted)-len(costs),'mean_seconds_all':statistics.mean(r['milliseconds']/1000 for r in attempted),'mean_seconds_success':statistics.mean(r['milliseconds']/1000 for r in rows) if rows else None,'monthly90_usd':sum(costs)/len(rows)*90 if rows and len(costs)==len(attempted) else None})
(ROOT/'summary.json').write_text(json.dumps({'common_ids':common,'models':summary},indent=2))
with (ROOT/'predictions.csv').open('w') as f:
    w=csv.writer(f); w.writerow(['id','model','status','truth_kcal','predicted_kcal','error_kcal','cost_usd','seconds'])
    for r in results:
        actual=truth[r['id']]['kcal'];p=r.get('totals',{}).get('kcal')
        w.writerow([r['id'],r['model'],r['status'],actual,p,p-actual if p is not None else '',r['cost'],r['milliseconds']/1000])
# Export in the official evaluator's column order (fat before carb and protein).
for model in models:
    name=model.replace('/','_')
    with (ROOT/f'{name}-official-predictions.csv').open('w') as f:
        w=csv.writer(f)
        for r in results:
            if r['model']==model and r['status']=='ok': w.writerow([r['id']]+[r['totals'][k] for k in ['kcal','weight_g','fat_g','carbs_g','protein_g']])
with (ROOT/'groundtruth.csv').open('w') as f:
    w=csv.writer(f)
    for s in manifest['samples']:w.writerow([s['id']]+[s['truth'][k] for k in ['kcal','weight_g','fat_g','carbs_g','protein_g']])
print(json.dumps(summary,indent=2))

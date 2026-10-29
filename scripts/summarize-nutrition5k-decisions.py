"""Compare fixed-grid decisions to saved generative baselines. No API calls."""
import json,csv,math,statistics
from pathlib import Path
ROOT=Path('artifacts/nutrition5k-benchmark');OUT=ROOT/'decisions'
manifest=json.loads((ROOT/'manifest.json').read_text());truth={s['id']:s['truth'] for s in manifest['samples']}
run=json.loads((OUT/'results.json').read_text());rows=run['results'];FIELDS=['kcal','weight_g','protein_g','fat_g','carbs_g']
def metrics(rs,prediction):
 out={}
 for k in FIELDS:
  if not rs:continue
  es=[r[prediction][k]-truth[r['id']][k] for r in rs];ts=[truth[r['id']][k] for r in rs]
  out[k]={'mae':statistics.mean(abs(e) for e in es),'rmse':math.sqrt(statistics.mean(e*e for e in es)),'bias':statistics.mean(es),'mape_percent':statistics.mean(100*abs(e)/t for e,t in zip(es,ts) if t>0),'within20_count':sum(abs(e)<=0.2*t for e,t in zip(es,ts))}
 return out
models=list(dict.fromkeys(r['model'] for r in rows));summary=[]
for model in models:
 rs=[r for r in rows if r['model']==model];ok=[r for r in rs if r['status']=='ok'];known=[r['cost'] for r in rs if r['cost'] is not None]
 summary.append({'model':model,'attempts':len(rs),'success':len(ok),'expected_metrics':metrics(ok,'totals'),'map_metrics':metrics(ok,'argmax'),'cost_usd':sum(known) if len(known)==len(rs) else None,'known_cost_usd':sum(known),'unknown_cost_count':len(rs)-len(known),'mean_seconds':statistics.mean(r['milliseconds']/1000 for r in rs),'mean_kcal_confidence':statistics.mean(r['distributions']['kcal']['confidence'] for r in ok if r['distributions']['kcal']['confidence'] is not None) if ok else None,'mean_kcal_edge_mass':statistics.mean(r['distributions']['kcal']['edge_mass'] for r in ok) if ok else None})
base=json.loads((ROOT/'summary.json').read_text())['models'];reference=[{'model':m['model'],'kind':'generative-sync','success':m['success'],'metrics':m['metrics_available'],'cost_usd':m['cost_usd']} for m in base]
batch_path=ROOT/'batch/summary.json'
if batch_path.exists():
 b=json.loads(batch_path.read_text());reference += [{'model':g['model']+' ('+g['condition']+')','kind':'generative-batch','success':g['success'],'metrics':g['metrics_available'],'cost_usd':g.get('cost_usd')} for g in b['groups'] if g['source']=='batch']
(OUT/'summary.json').write_text(json.dumps({'models':summary,'reference_models_different_task':reference,'note':'Fixed numeric-choice questions are a different protocol from free-form generation; no ingredient names are generated. Primary estimator is probability-weighted mean, secondary is returned MAP choice.'},ensure_ascii=False,indent=2))
with (OUT/'predictions.csv').open('w') as f:
 w=csv.writer(f);w.writerow(['id','model','status','truth_kcal','expected_kcal','map_kcal','expected_error_kcal','map_error_kcal','seconds','cost_usd'])
 for r in rows:
  t=truth[r['id']]['kcal'];p=r.get('totals',{}).get('kcal');a=r.get('argmax',{}).get('kcal');w.writerow([r['id'],r['model'],r['status'],t,p,a,p-t if p is not None else '',a-t if a is not None else '',r['milliseconds']/1000,r['cost']])
print(json.dumps([{'model':m['model'],'success':m['success'],'expected_kcal_mae':m['expected_metrics'].get('kcal',{}).get('mae'),'map_kcal_mae':m['map_metrics'].get('kcal',{}).get('mae'),'cost_usd':m['cost_usd'],'seconds':m['mean_seconds']} for m in summary],indent=2))

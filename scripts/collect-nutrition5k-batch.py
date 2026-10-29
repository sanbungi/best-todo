"""Score saved OpenRouter batches. Never creates API calls or retries."""
import json,re,statistics,math,csv
from pathlib import Path
ROOT=Path('artifacts/nutrition5k-benchmark');OUT=ROOT/'batch'
def load(p):return json.loads(p.read_text())
manifest=load(ROOT/'manifest.json');truth={s['id']:s['truth'] for s in manifest['samples']}
state=load(OUT/'state.json');rows=[];batches=[]
FIELDS=['kcal','weight_g','protein_g','fat_g','carbs_g']
def valid(p):
    assert isinstance(p,dict) and isinstance(p.get('foods'),list) and 1<=len(p['foods'])<=10
    assert isinstance(p.get('assumptions'),str) and len(p['assumptions'])<=1000
    for f in p['foods']:
        assert isinstance(f.get('name'),str) and 1<=len(f['name'])<=100
        assert all(type(f.get(k)) in [int,float] and math.isfinite(f[k]) and 0<=f[k]<=10000 for k in FIELDS)
    return p
for index,entry in enumerate(state['batches'],1):
    batch=load(OUT/f'batch-{index}.json')
    batches.append({'id':batch['id'],'model':entry['model'],'snapshot':batch.get('model'),'status':batch['status'],'request_counts':batch.get('request_counts'),'usage':batch.get('usage'),'error':batch.get('error')})
    for result in batch.get('results') or []:
        dish,condition=result['custom_id'].rsplit('__',1)
        if dish not in truth or condition not in ['off','low']:raise ValueError('Unexpected result ID')
        response=result.get('response') or {};body=response.get('body') or {};usage=body.get('usage') or {}
        row={'id':dish,'model':entry['model'],'condition':condition,'snapshot':body.get('model',batch.get('model')),'batch_id':batch['id'],'custom_id':result['custom_id'],'status':'error','cost':usage.get('cost'),'prompt_tokens':usage.get('prompt_tokens'),'completion_tokens':usage.get('completion_tokens'),'reasoning_tokens':(usage.get('completion_tokens_details') or {}).get('reasoning_tokens'),'finish_reason':None,'json_recovered':False}
        try:
            if result.get('error') or response.get('status_code',200)>=400:raise ValueError(str(result.get('error') or body.get('error')))
            choice=body['choices'][0];row['finish_reason']=choice.get('finish_reason');text=choice['message']['content']
            try:prediction=valid(json.loads(re.sub(r'\s*```$','',re.sub(r'^```(?:json)?\s*','',text.strip(),flags=re.I))))
            except (ValueError,AssertionError,KeyError,TypeError):
                blocks=re.findall(r'```(?:json)?\s*\n(.*?)\n```',text,re.S|re.I)
                if len(blocks)!=1:raise ValueError('No unambiguous JSON prediction')
                prediction=valid(json.loads(blocks[0]));row['json_recovered']=True
            row['status']='ok';row['prediction']=prediction;row['totals']={k:sum(f[k] for f in prediction['foods']) for k in FIELDS}
        except (ValueError,AssertionError,KeyError,TypeError,IndexError) as error:row['error']=str(error)
        rows.append(row)
if len({(r['id'],r['model'],r['condition']) for r in rows})!=len(rows):raise ValueError('Duplicate scored result')
(OUT/'scored-results.json').write_text(json.dumps({'batches':batches,'results':rows},ensure_ascii=False,indent=2))
# Keep the original 3-model results as an explicit OFF baseline.
baseline=load(ROOT/'scored-results.json')['results']
combined=[dict(r,condition='off',source='sync-baseline',reasoning_tokens=0) for r in baseline]+[dict(r,source='batch') for r in rows]
groups=list(dict.fromkeys((r['model'],r['condition']) for r in combined))
complete_groups=[g for g in groups if sum(r['status']=='ok' for r in combined if (r['model'],r['condition'])==g)==10]
common=[s['id'] for s in manifest['samples'] if all(any(r['id']==s['id'] and (r['model'],r['condition'])==g and r['status']=='ok' for r in combined) for g in complete_groups)]
def metrics(rs):
    output={}
    for k in FIELDS:
        if not rs:continue
        errs=[r['totals'][k]-truth[r['id']][k] for r in rs];actual=[truth[r['id']][k] for r in rs]
        output[k]={'mae':statistics.mean(abs(e) for e in errs),'rmse':math.sqrt(statistics.mean(e*e for e in errs)),'bias':statistics.mean(errs),'mape_percent':statistics.mean(100*abs(e)/a for e,a in zip(errs,actual) if a>0),'normalized_mae_percent':100*statistics.mean(abs(e) for e in errs)/statistics.mean(actual),'within20_count':sum(abs(e)<=0.2*a for e,a in zip(errs,actual))}
    return output
summary=[]
for model,condition in groups:
    attempts=[r for r in combined if r['model']==model and r['condition']==condition]
    ok=[r for r in attempts if r['status']=='ok']
    summary.append({'model':model,'condition':condition,'source':attempts[0]['source'],'received':len(attempts),'success':len(ok),'direct_success':sum(r['status']=='ok' and not r.get('json_recovered') and not r.get('primary_status') for r in attempts),'json_recovered':sum(bool(r.get('json_recovered')) for r in ok),'metrics_available':metrics(ok),'cost_usd_known':sum(r['cost'] or 0 for r in attempts),'unknown_cost_count':sum(r['cost'] is None for r in attempts),'reasoning_tokens_known':sum(r.get('reasoning_tokens') or 0 for r in attempts),'unknown_reasoning_count':sum(r.get('reasoning_tokens') is None for r in attempts)})
# Per-request batch replies may omit cost; never turn missing charges into $0.
# A completed single-condition batch can still provide an exact group total.
for group in summary:
    matching=[r for r in combined if r['model']==group['model'] and r['condition']==group['condition']]
    if group['unknown_cost_count']==0:
        group['cost_usd']=group['cost_usd_known'];group['cost_source']='per-response usage.cost'
    else:
        ids={r.get('batch_id') for r in matching}
        related=[b for b in batches if b['id'] in ids]
        single_condition=all(len({r['condition'] for r in rows if r['batch_id']==b['id']})==1 for b in related)
        complete=related and all(b['status']=='completed' and isinstance((b.get('usage') or {}).get('cost'),(int,float)) for b in related)
        group['cost_usd']=sum(b['usage']['cost'] for b in related) if single_condition and complete else None
        group['cost_source']='batch aggregate usage.cost' if group['cost_usd'] is not None else 'unavailable per condition'
def paired(a,b):
    aa={r['id']:r for r in combined if (r['model'],r['condition'])==a and r['status']=='ok'}
    bb={r['id']:r for r in combined if (r['model'],r['condition'])==b and r['status']=='ok'}
    ids=[s['id'] for s in manifest['samples'] if s['id'] in aa and s['id'] in bb]
    if not ids:return None
    result={'from':a,'to':b,'n':len(ids),'fields':{}}
    for k in FIELDS:
        old=[abs(aa[i]['totals'][k]-truth[i][k]) for i in ids];new=[abs(bb[i]['totals'][k]-truth[i][k]) for i in ids]
        result['fields'][k]={'from_mae':statistics.mean(old),'to_mae':statistics.mean(new),'mae_change':statistics.mean(new)-statistics.mean(old),'improved_count':sum(n<o for o,n in zip(old,new)),'worsened_count':sum(n>o for o,n in zip(old,new)),'tie_count':sum(n==o for o,n in zip(old,new))}
    return result
pairs=[paired(('openai/gpt-6-luna','off'),('openai/gpt-6.1-terra','off')),paired(('openai/gpt-6.1-terra','off'),('openai/gpt-6.1-terra','low')),paired(('anthropic/claude-haiku-5.5','off'),('anthropic/claude-sonnet-5.5','low'))]
(OUT/'summary.json').write_text(json.dumps({'batches':batches,'groups':summary,'paired_comparisons':[p for p in pairs if p],'results':combined},ensure_ascii=False,indent=2))
with (OUT/'predictions.csv').open('w') as f:
    w=csv.writer(f);w.writerow(['id','model','reasoning','source','status','truth_kcal','predicted_kcal','kcal_error','weight_error_g','cost','reasoning_tokens'])
    for r in combined:
        t=truth[r['id']];p=r.get('totals',{});w.writerow([r['id'],r['model'],r['condition'],r['source'],r['status'],t['kcal'],p.get('kcal'),p['kcal']-t['kcal'] if p else '',p['weight_g']-t['weight_g'] if p else '',r.get('cost'),r.get('reasoning_tokens')])
print(json.dumps({'batch_statuses':[(b['model'],b['status']) for b in batches],'scored_batch_results':len(rows),'groups':[{'model':s['model'],'reasoning':s['condition'],'success':s['success'],'kcal_mae':s['metrics_available'].get('kcal',{}).get('mae'),'weight_mae':s['metrics_available'].get('weight_g',{}).get('mae'),'reasoning_tokens':s['reasoning_tokens_known'],'cost_usd':s['cost_usd']} for s in summary]},indent=2))

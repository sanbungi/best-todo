"""Build a small Japanese display vocabulary from a saved OFF taxonomy export.
Keeps original IDs, names, parents and synonyms; Japanese display additions are tagged.
No model calls and no nutrition values are inferred from category membership.
"""
import json,hashlib,csv
from pathlib import Path
ROOT=Path('data/food-taxonomy')
source=ROOT/'source/categories.full.json'
all_categories=json.loads(source.read_text())
# App-facing groups: these three buckets are our curation, not an OFF hierarchy level.
selection={
 'beverages':('飲み物',[
 ('waters','水'),('carbonated-waters','炭酸水'),('teas','お茶'),('green-teas','緑茶'),('black-teas','紅茶'),('iced-teas','アイスティー'),('coffees','コーヒー'),('coffee-drinks','コーヒー飲料'),('fruit-juices','果汁ジュース'),('vegetable-juices','野菜ジュース'),('sodas','炭酸飲料'),('colas','コーラ'),('energy-drinks','エナジードリンク'),('milks','牛乳'),('dairy-drinks','乳飲料'),('plant-based-beverages','植物性飲料'),('soy-based-drinks','豆乳飲料'),('oat-based-drinks','オーツ飲料'),('yogurt-drinks','飲むヨーグルト'),('fermented-milk-drinks','発酵乳・乳酸菌系飲料'),('beers','ビール'),('non-alcoholic-beers','ノンアルコールビール'),('wines','ワイン'),('rice-wines','米を原料とする酒')]),
 'instant_noodles':('即席麺',[
 ('instant-noodles','即席麺'),('instant-noodle-soups','スープ付き即席麺'),('instant-udon','即席うどん'),('instant-soba','即席そば'),('instant-pasta','即席パスタ')]),
 'snacks_and_desserts':('菓子・おやつ・デザート',[
 ('snacks','菓子・軽食'),('salty-snacks','塩味スナック'),('sweet-snacks','甘い菓子'),('potato-crisps','ポテトチップス'),('corn-chips','コーンチップス'),('rice-crackers','せんべい・米菓'),('popcorn','ポップコーン'),('nuts','ナッツ'),('biscuits','ビスケット・クッキー'),('chocolate-chip-cookies','チョコチップクッキー'),('wafers','ウエハース'),('chocolates','チョコレート'),('chocolate-bars','チョコレートバー'),('confectioneries','砂糖菓子'),('gummi-candies','グミ'),('hard-candies','飴・キャンディー'),('chewing-gums','ガム'),('cakes','ケーキ'),('pastries','ペストリー'),('ice-creams','アイスクリーム'),('ice-pops','アイスキャンディー'),('fruit-jellies','フルーツゼリー'),('cereal-bars','シリアルバー'),('protein-bars','プロテインバー')]),
}
groups=[]
for group,(ja,items) in selection.items():
 candidates=[]
 for slug,display in items:
  category_id='en:'+slug
  if category_id not in all_categories:raise ValueError(f'Official source has no category {category_id}')
  original=all_categories[category_id]
  candidates.append({'id':category_id,'label_ja':display,'label_origin':'source_ja' if display==original.get('name',{}).get('ja') else 'app_japanese_display','source_name':original.get('name',{}),'source_synonyms':{k:v for k,v in original.get('synonyms',{}).items() if k in ['en','ja']},'source_parents':original.get('parents',[]),'source_children':original.get('children',[])})
 groups.append({'id':group,'label_ja':ja,'group_origin':'app-curated grouping','candidates':candidates})
facets=[
 {'id':'container','label_ja':'容器・提供形態','origin':'app-defined; not OFF category IDs','values':['カップ・丼型容器','袋','ボトル','缶','紙パック','皿・器','不明']},
 {'id':'preparation','label_ja':'状態','origin':'app-defined','values':['乾燥・未調理','調理済み・湯戻し後','不明']},
 {'id':'sweetening','label_ja':'加糖','origin':'app-defined; package text or user confirmation required','values':['加糖','無糖','不明']},
 {'id':'consumed_amount','label_ja':'摂取量','origin':'user input or readable package; not inferred from category','values':['食べたg','飲んだml','食べた個数・袋数','残した量','不明']},
]
result={'version':'off-packaged-food-v1','retrieved_date':'2026-10-29','source_url':'https://static.openfoodfacts.org/data/taxonomies/categories.full.json','source_repository':'https://github.com/openfoodfacts/openfoodfacts-server/blob/main/taxonomies/food/categories.txt','source_sha256':hashlib.sha256(source.read_bytes()).hexdigest(),'source_category_count':len(all_categories),'source_with_japanese_name_count':sum('ja' in x.get('name',{}) for x in all_categories.values()),'selected_category_count':sum(len(g['candidates']) for g in groups),'groups':groups,'facets':facets,'compound_display_example':{'label_ja':'カップラーメン','food_category':'en:instant-noodle-soups','container':'カップ・丼型容器','origin':'application composition; not an official OFF category ID'},'notes':['This selection is a supplement to the earlier fixed 40 meal candidates, not an exhaustive food ontology.','Groups can overlap and categories have multiple parents. Do not sum parent and child nutrition values.','Japanese display names tagged app_japanese_display are our additions, not official translations.','No nutrition values, brands, or product identifiers are inferred from this taxonomy.','No new paid model evaluation was run with this vocabulary.']}
(ROOT/'jev-packaged-food-candidates.json').write_text(json.dumps(result,ensure_ascii=False,indent=2))
with (ROOT/'jev-packaged-food-candidates.csv').open('w') as f:
 w=csv.writer(f);w.writerow(['app_group','source_id','japanese_display','source_english_name','source_japanese_name','japanese_display_origin','source_parents'])
 for g in groups:
  for c in g['candidates']:w.writerow([g['label_ja'],c['id'],c['label_ja'],c['source_name'].get('en',''),c['source_name'].get('ja',''),c['label_origin'],';'.join(c['source_parents'])])
print('Source categories:',len(all_categories),'Selected:',result['selected_category_count'],'Japanese in source:',result['source_with_japanese_name_count'])
print('Per group:',[(g['label_ja'],len(g['candidates'])) for g in groups])

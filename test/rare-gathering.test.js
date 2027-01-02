const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const page=fs.readFileSync(path.join(__dirname,'..','rare-gathering.html'),'utf8');
const index=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const script=id=>page.match(new RegExp('<script id="'+id+'">([\\s\\S]*?)<\\/script>'))[1];
const C=vm.runInNewContext(script('rare-core')+';RareCore');
const at=(h,m=0)=>(h*60+m)*1500;
const namesAt=h=>Array.from(C.items.filter(d=>C.active(d,h*60)),d=>d.name).sort();
test('all 19 resources have distinct names, valid hours and source links',()=>{
 assert.equal(C.items.length,19);
 assert.equal(new Set(C.items.map(d=>d.name)).size,19);
 for(const d of C.items){assert.ok(d.start>=0&&d.start<24&&d.end>=0&&d.end<=24);assert.ok(d.start!==d.end);assert.ok(d.area&&d.gate&&d.skill&&d.guide);assert.ok(d.x>=0&&d.x<=100&&d.y>=0&&d.y<=100)}
});
test('Erinn time advances one minute per 1.5 real seconds and rolls over',()=>{
 assert.equal(C.minute(0),0);assert.equal(C.minute(1499),0);assert.equal(C.minute(1500),1);
 assert.equal(C.minute(C.cycle-1),1439);assert.equal(C.minute(C.cycle),0);
 assert.equal(C.minute(Date.parse('2027-01-02T11:56:35Z')),1303);
});
test('availability uses inclusive start and exclusive end, including midnight',()=>{
 const carrot=C.items.find(d=>d.name==='월광 당근');
 for(const [h,ok] of [[0,true],[4,true],[5,false],[22,false],[23,true]])assert.equal(C.active(carrot,h*60),ok);
 const milk=C.items.find(d=>d.name==='브리움 우유');
 assert.equal(C.active(milk,5*60-1),false);assert.equal(C.active(milk,5*60),true);assert.equal(C.active(milk,6*60),false);
 assert.deepEqual(namesAt(0),['노랑망태버섯','월광 당근'].sort());
 assert.deepEqual(namesAt(23),['마력 심재핵','월광 당근'].sort());
});
test('countdowns cross midnight without negative durations',()=>{
 const d=C.items.find(x=>x.name==='월광 당근');
 assert.equal(C.remaining(d,at(23,30)),495000);
 assert.equal(C.remaining(d,at(6)),1530000);
 assert.equal(C.remaining(d,at(23)),540000);
});
test('timeline lanes never overlap and wrap is split',()=>{
 const layout=C.lanes(C.items),used=Array.from({length:layout.count},()=>[]);
 for(const p of layout.placed)for(const [a,b] of p.ranges){
  assert.ok(a<b);
  for(const [x,y] of used[p.lane])assert.ok(b<=x||y<=a,'overlap in lane '+p.lane);
  used[p.lane].push([a,b]);
 }
 assert.equal(layout.placed.length,19);
 assert.equal(layout.placed.find(p=>p.id===18).ranges.length,2);
});
test('all page scripts compile and navigation/search point to the same resources',()=>{
 assert.doesNotThrow(()=>new vm.Script(script('rare-app')));
 assert.match(index,/href="\.\/rare-gathering\.html"/);
 const entries=JSON.parse(index.match(/const entries=(\[[^\n]+\]);/)[1]);
 assert.deepEqual(entries.map(r=>r[0]),Array.from(C.items,d=>d.name));
 assert.deepEqual(entries.map(r=>r[5]),Array.from(C.items,d=>d.area));
});


test('regional backgrounds are the official Nexon game maps, not generated terrain',()=>{
 const app=script('rare-app');
 const urls=[...app.matchAll(/url:'(https:\/\/static\.nexon\.co\.jp\/[^']+)'/g)].map(x=>x[1]);
 assert.equal(urls.length,3);
 assert.ok(urls.some(x=>x.endsWith('img_uladh_map.jpg')));
 assert.ok(urls.some(x=>x.endsWith('img_iria_map.jpg')));
 assert.ok(urls.some(x=>x.endsWith('img_belfast_map_200122.jpg')));
 assert.match(page,/img-src data: https:\/\/static\.nexon\.co\.jp/);
 assert.match(app,/<img src=/);
 assert.doesNotMatch(app,/const mapArt=/);
});

test('map labels are Korean, aligned to the original and can be toggled',()=>{
 const app=script('rare-app'),part=app.slice(app.indexOf('const mapImages='),app.indexOf("let filter='now'"));
 const {mapNames,mapImages,mapColors,placeLabels}=vm.runInNewContext(part+';({mapNames,mapImages,mapColors,placeLabels})');
 for(const world of ['울라','이리아','아발론']){
  assert.equal(mapNames[world].length,mapColors[world].length);
  const labels=placeLabels(mapNames[world],mapColors[world],mapImages[world].height);
  for(const p of labels){assert.match(p.name,/[가-힣]/);assert.doesNotMatch(p.name,/[\u3040-\u30ff]/);assert.match(p.color,/^#[0-9a-f]{6}$/);assert.ok(p.x-p.w/2>=0&&p.x+p.w/2<=471);assert.ok(p.y>=0&&p.y+p.h/2<=mapImages[world].height)}
 }
 assert.deepEqual(Array.from(mapNames['울라'].find(x=>x[3]==='탈틴')).slice(0,2),[183,100]);
 assert.match(page,/id="map-lang"/);assert.match(app,/show-original/);
});

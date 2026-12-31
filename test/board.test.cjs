// 仅用 Node 内置模块。真实快照只做本地校验，错误信息不打印商品行。
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readFileSync} = require('node:fs');
const {execFileSync} = require('node:child_process');
const {join} = require('node:path');
const vm = require('node:vm');

const root = join(__dirname, '..');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const version = readFileSync(join(root, 'version.txt'), 'utf8');
const marker = 'const DATA = ';
function payload(source) {
  const start = source.indexOf(marker);
  const end = source.indexOf('\n', start);
  assert.ok(start >= 0 && end > start && source.indexOf(marker, end) === -1);
  return source.slice(start + marker.length, end).trimEnd().replace(/;$/, '');
}
const raw = payload(html);
const data = JSON.parse(raw);
const code = [...html.replace(raw, 'snapshot').matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)]
  .map(match => new vm.Script(match[1]));

function board(snapshot, hash = '#/') {
  // 只替换浏览器边界，执行页面实际使用的数据解码、统计及渲染代码。
  const elements = {};
  const context = vm.createContext({
    snapshot, location:{protocol:'file:', hash},
    history:{state:null},
    window:{addEventListener(){}, scrollTo(){}},
    document:{getElementById(id) {
      return elements[id] ||= {addEventListener(){}, querySelector(){return null;}};
    }}
  });
  for (const script of code) script.runInContext(context);
  return {
    read: expr => vm.runInContext(expr, context),
    visit(route, state=null) {
      context.location.hash = route;
      context.history.state = state;
      context.route();
      return elements.app.innerHTML;
    }
  };
}

function summary(d) {
  let on = 0, points = 0;
  const shops = new Set();
  assert.equal(d.tl.length, d.tl_ts.length);
  for (const rows of [d.items, d.gone]) {
    const ids = new Set();
    for (const row of rows) {
      assert.ok(Array.isArray(row) && row.length >= 9 && !ids.has(row[0]));
      ids.add(row[0]);
      assert.ok(Number.isFinite(row[2]) && row[2] >= 0);
      if (rows === d.items) {
        shops.add(row[4]);
        if (row[3] > 0) on++;
      }
      for (const [t, p] of row[8]) {
        assert.ok(Number.isInteger(t) && t >= 0 && t < d.tl.length);
        assert.ok(Number.isFinite(p) && p >= 0);
        points++;
      }
    }
  }
  return {built:d.built, items:d.items.length, on, shops:shops.size, gone:d.gone.length, points};
}

test('快照、版本、历史点和页面统计一致', t => {
  const metrics = summary(data);
  t.diagnostic(JSON.stringify(metrics));
  assert.equal(metrics.built, version.trim());
  const site = board(data);
  for (const field of ['items', 'on', 'shops', 'gone']) {
    assert.equal(metrics[field], data.stats[field]);
    assert.equal(site.read('counts.' + field), metrics[field]);
  }
  assert.equal(site.read('ITEMS.concat(GONE).reduce((n,it)=>n+it.h.length,0)'), metrics.points);
  assert.ok(site.read('ITEMS.every((it,i)=>it.p===DATA.items[i][2] && it.l===DATA.items[i][5])'));
  assert.ok(site.read('GONE.every((it,i)=>it.p===DATA.gone[i][2] && it.l===DATA.gone[i][5])'));
  assert.ok(site.read('ITEMS.every(it=>BYID.get(it.id)===it)'));
  assert.ok(site.read('GONE.every(it=>GONE_BYID.get(it.id)===it)'));
  // 用真实快照逐条核对详情，避免只校验索引而遗漏路由选错来源。
  const fmt = site.read('fmt'), esc = site.read('esc');
  for (const it of site.read('GONE')) {
    const detail = site.visit('#/gone/' + encodeURIComponent(it.id));
    assert.ok(detail.includes('<h1>'+esc(it.n)+'</h1>'));
    assert.ok(detail.includes('已下架 · 下架前库存 <b>'+(it.s ?? '未知')+'</b>'));
    assert.ok(detail.includes('<div class="dp">¥'+fmt(it.p)+'</div>'));
    const history = detail.match(/class="hist".*?<tbody>(.*?)<\/tbody>/s)?.[1] || '';
    const expected = it.h.map(([t,p])=>esc(data.tl[t])+'¥'+fmt(p)).join('');
    assert.ok(history.replace(/<[^>]+>/g,'')===expected, '下架历史记录与快照不一致');
  }
  assert.equal(site.read('statsAll(GONE).on'), 0);
  assert.ok(site.read(`Object.keys(SKUS).every(k=>pickFor(k).every(({it})=>
    !it.gone && it.s>0 && BYID.get(it.id)===it))`), '推荐只能来自有库存的在列记录');
  assert.equal(site.read('shopsData().length'), metrics.shops);
  for (const key of ['plus_yj','grok']) {
    const expected = new Map();
    for (const it of site.read('skuList("' + key + '")')) {
      if (it.s <= 0) continue;
      const stats = expected.get(it.sh) || {n:0, mn:it.p};
      stats.n++;
      stats.mn = Math.min(stats.mn, it.p);
      expected.set(it.sh, stats);
    }
    for (const shop of site.read('shopsData()')) {
      assert.equal(shop.sk[key]?.mn, expected.get(shop.sh)?.mn);
      assert.equal(shop.sk[key]?.n, expected.get(shop.sh)?.n);
    }
  }
});

if (process.argv[2]) {
  test('与指定 Git 基线比对快照和版本', () => {
    const ref = process.argv[2];
    assert.match(ref, /^[0-9a-f]{7,40}$/i);
    const read = name => execFileSync('git', ['show', ref + ':' + name],
      {cwd:root, maxBuffer:128 * 1024 * 1024, encoding:'utf8'});
    const previous = payload(read('index.html'));
    assert.ok(raw === previous, '原始 JSON 不一致');
    assert.equal(version.trim(), read('version.txt').trim());
    assert.deepEqual(summary(data), summary(JSON.parse(previous)));
  });
}

test('空快照、缺失详情和无法解码的链接不会保留上页内容', () => {
  const site = board({items:[], tl:[], cats:[]});
  assert.match(site.visit('#/list/all'), /暂无报价/);
  assert.match(site.visit('#/item/missing'), /没找到这个商品/);
  assert.match(site.visit('#/item/%'), /链接格式有误/);
  assert.match(site.visit('#/cat/99'), /没找到这个分类/);
  assert.match(site.visit('#/search/test'), /没有找到相关商品/);
  assert.doesNotMatch(site.visit('#/'), /NaN|undefined|Infinity/);
  assert.equal(site.read('statsAll([]).min'), null);
});

test('同一 ID 的下架详情与在列详情分别保留名称、价格、库存和历史', () => {
  const id = '重叠 /?#%';
  const row = (id,name,p,s,h) => [id,name,p,s,'样本店','',0,0,h];
  const site = board({
    items:[row(id,'在列记录',8,2,[[1,8]]),row('current','仅在列',6,1,[])],
    gone:[row(id,'下架记录',5,4,[[0,7],[1,5]]),row('old','仅下架',9,0,[])],
    tl:['第一天','第二天'], cats:[]
  });
  const archived = '#/gone/'+encodeURIComponent(id);
  const current = '#/item/'+encodeURIComponent(id);
  const list = site.visit('#/list/gone');
  // 桌面表格和移动卡片都要给整行与原生链接相同的来源。
  assert.equal(list.split('data-href="'+archived+'"').length-1, 2);
  assert.equal(list.split(' href="'+archived+'"').length-1, 2);
  assert.ok(!list.includes(current));
  const gone = site.visit(archived);
  assert.match(gone, /<h1>下架记录<\/h1>/);
  assert.match(gone, /class="dp">¥5</);
  assert.match(gone, /已下架 · 下架前库存 <b>4</);
  assert.match(gone, /<td>第一天<\/td>.*¥7<.*<td>第二天<\/td>.*¥5</);
  const live = site.visit(current);
  assert.match(live, /<h1>在列记录<\/h1>/);
  assert.match(live, /class="dp">¥8</);
  assert.match(live, /库存 <b>2</);
  assert.doesNotMatch(live, /下架前库存|第一天/);
  assert.equal(site.visit(archived), gone);
  assert.ok(site.visit('#/list/all').includes(' href="'+current+'"'));
  assert.equal(site.visit('#/gone/old'), site.visit('#/item/old'));
  assert.match(site.visit('#/item/current'), /仅在列/);
  assert.match(site.visit('#/gone/current'), /没找到这条下架记录/);
  assert.match(site.visit('#/gone/'), /没找到这条下架记录/);
  assert.match(site.visit('#/gone/%'), /链接格式有误/);
});

test('后退到已加载的下架列表仍能找到第二页记录', () => {
  const gone = Array.from({length:45}, (_,i)=>['id'+i,'示例',i+2,1,'店铺','',0,0,[]]);
  const site = board({items:[],gone,tl:[],cats:[]});
  const list = '#/list/gone';
  assert.ok(!site.visit(list).includes('#/gone/id40'));
  assert.match(site.visit('#/gone/id40'), /下架前库存/);
  assert.ok(site.visit(list,{sku:'gone',shown:60,fold:{},y:0}).includes('#/gone/id40'));
  assert.ok(!site.visit(list,{sku:'all',shown:60,fold:{},y:0}).includes('#/gone/id40'));
});

test('下架旧库存不能进入推荐，重合 ID 的在列记录仍可正常显示', () => {
  const row = (id,name,s) => [id,name+' · 质保30天',8,s,'样本店','https://example.invalid/',0,1,[]];
  const site = board({
    items:[row('both','在列样本',2),row('out','售罄样本',0),row('unknown','库存未知',-1)],
    gone:[row('both','同 ID 旧样本',9),row('old','已下架样本',12)],
    tl:[],cats:[],focus:{key:'gone',label:'失效的关注分类'}
  }, '#/pick/gone');
  assert.equal(site.read('pickFor("gone").length'), 0);
  assert.equal(site.read('pickScore(GONE[0],"plus_yj")'), null);
  assert.equal(site.read('pickCard({it:GONE[1],tags:[]},1)'), '');
  assert.equal(site.read('focusCfg().key'), 'grok');
  site.read('globalThis.localStorage={getItem:()=>"gone"}');
  assert.equal(site.read('focusCfg().custom'), false);
  for (const route of ['#/pick', '#/pick/plus_yj', '#/pick/all', '#/', '#/shop/'+encodeURIComponent('样本店')]) {
    const html = site.visit(route);
    assert.ok(html.includes(route==='#/'?'class="bcpick"':'class="pcard"'));
    assert.ok(html.includes('href="#/item/both"'));
    assert.ok(!html.includes('同 ID 旧样本') && !html.includes('已下架样本'));
  }
  assert.equal(site.read('pickFor("plus_yj").length'), 1);
  assert.ok(site.read('pickFor("plus_yj")[0].it===BYID.get("both")'));
  assert.match(site.visit('#/gone/both'), /下架前库存 <b>9</);
  assert.match(site.visit('#/list/gone'), /已下架样本/);
  assert.doesNotMatch(site.visit('#/pick/not-a-category'), /class="pcard"|class="buy"/);
  for (const route of ['#/pick/gone', '#/pick/%67one']) {
    const html = site.visit(route);
    assert.match(html, /role="status".*下架/);
    assert.doesNotMatch(html, /class="pcard"|class="buy"|href="#\/gone\/|https:\/\//);
  }
});

test('无效推荐地址不会沿用或回退到其他商品，无结果时提供空态', () => {
  const site = board({items:[],gone:[],tl:[],cats:[]});
  for (const key of ['missing','constructor','__proto__','gone/extra']) {
    assert.equal(site.read('pickFor('+JSON.stringify(key)+').length'), 0);
    assert.match(site.visit('#/pick/'+key), /没找到这个推荐分类/);
  }
  assert.match(site.visit('#/pick/%'), /链接格式有误/);
  assert.match(site.visit('#/pick'), /暂无符合条件的现货推荐/);
  assert.match(site.visit('#/pick/team'), /暂无符合条件的现货推荐/);
  assert.match(site.visit('#/missing'), /没找到这个页面/);
  assert.match(site.visit('#/list/missing'), /没找到这个报价分类/);
});

test('店铺总览和详情使用同一组分类报价，全部列表仍保留原始记录', () => {
  const row = (id,p,flag) => [id,'示例'+id,p,1,'样本店','',0,flag,[]];
  const site = board({
    items:[row('x',2,1|512),row('y',8,1)], tl:[], cats:[]
  });
  assert.equal(site.read('shopsData()[0].sk.plus_yj.mn'), 8);
  const route = '#/shop/' + encodeURIComponent('样本店');
  const all = site.visit(route);
  assert.match(all, /Plus·已接码 最低<\/span><b>¥8<\/b>/);
  assert.match(all, /data-id="x"/);
  site.read("S.shopF='plus_yj'");
  const filtered = site.visit(route);
  assert.doesNotMatch(filtered, /data-id="x"/);
  assert.match(filtered, /data-id="y"/);
});

test('保留零价，忽略缺价和无效历史点，未知库存与已下架分开显示', () => {
  const row = (id,p,s,h) => [id,'示例',p,s,'样本店','',0,0,h,null];
  const site = board({
    items:[row('a',0,3,[[0,0],[1,null],[-1,2],null]), row('b',2,-1), row('c',null,1),
           row('d',-1,1), row('e',NaN,1), row('f',4,1), row('g',1,0)],
    gone:[row('a',5,1),row('h',8,2)], tl:['第一天','第二天'], cats:[],
    daily:{plus_yj:[null,['第一天',null],['第二天',0]]}
  });
  assert.equal(site.read('counts.items'), 4);
  assert.equal(site.read('statsAll(ITEMS).min'), 0);
  assert.equal(site.read('statsAll(ITEMS).med'), 4);
  assert.equal(site.read('statsAll(ITEMS).avg'), 2);
  assert.equal(site.read('BYID.get("a").h.length'), 1);
  assert.equal(site.read('dailyPoints(DAILY.plus_yj).length'), 1);
  assert.match(site.visit('#/item/a'), /¥0/);
  assert.match(site.visit('#/item/b'), /库存 <b>未知/);
  assert.match(site.visit('#/item/h'), /已下架/);
  assert.match(site.visit('#/list/all'), /售罄/);
  assert.equal(site.read('isNew24(ITEMS[0])'), false);
  assert.equal(site.read('withinDay([1,86401],0)'), true);
  assert.equal(site.read('withinDay([1,86402],0)'), false);
});

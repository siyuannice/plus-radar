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
    window:{addEventListener(){}, scrollTo(){}},
    document:{getElementById(id) {
      return elements[id] ||= {addEventListener(){}, querySelector(){return null;}};
    }}
  });
  for (const script of code) script.runInContext(context);
  return {
    read: expr => vm.runInContext(expr, context),
    visit(route) {
      context.location.hash = route;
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
  assert.equal(site.read('statsAll(GONE).on'), 0);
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

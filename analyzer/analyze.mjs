// スナップショットのサムネイル画像特徴量を計算し、
// Discover掲載群（Hero Spot / Trending / Top 10 / Epic's Picks）と
// 対照群（New 行の新着島）を比較して data/insights.json と docs/insights.md を生成する。
//
// - 全スナップショットを島コードで重複排除（最新優先）して蓄積するので、
//   収集が進むほどサンプルが増える
// - Epic公式島（code が experience_ で始まる）は掲載群から除外（制作体制が違うため）
// - 画像特徴量はサムネイルURL単位で data/features-cache.json にキャッシュ
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// fortnite.gg の行名と FCHQ MCP の行名(Featured / Popular)の両方に対応
const FEATURED_SECTIONS = ['Hero Spot', 'Trending', 'Top 10', "Epic's Picks", 'Featured', 'Popular'];
const CONTROL_SECTION = 'New';
const MAX_PER_GROUP = 60;
const CONCURRENCY = 8;

const FEATURE_DEFS = [
  ['meanSaturation', '平均彩度', '0-1'],
  ['meanValue', '平均明度(V)', '0-1'],
  ['contrast', 'コントラスト(輝度SD)', '0-1'],
  ['colorfulness', '色の多様さ(colorfulness)', ''],
  ['edgeDensity', 'エッジ密度(輪郭・文字の多さの代理)', '0-1'],
  ['centerSaturation', '中央領域の平均彩度', '0-1'],
  ['centerValue', '中央領域の平均明度', '0-1'],
  ['dominantHueShare', '支配的色相の占有率(色の統一感)', '0-1'],
  ['hueEntropy', '色相分布のエントロピー', 'bit'],
  ['redShare', '赤系ピクセル比', '0-1'],
  ['blueShare', '青系ピクセル比', '0-1'],
  ['darkShare', '暗部ピクセル比(V<0.2)', '0-1'],
  ['brightShare', '明部ピクセル比(V>0.8)', '0-1'],
  ['titleLength', '島タイトル文字数', '字'],
  ['titleEmoji', '島タイトル絵文字あり率', '0-1'],
  ['titleUpperRatio', '島タイトル大文字率', '0-1'],
];

async function loadSnapshots() {
  const dir = path.join(ROOT, 'data', 'snapshots');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.json')).sort();
  const snaps = [];
  for (const f of files) snaps.push(JSON.parse(await readFile(path.join(dir, f), 'utf8')));
  return snaps;
}

function collectGroups(snaps) {
  const featured = new Map();
  const control = new Map();
  // 古い順に処理し、新しいスナップショットで上書き（最新優先）
  for (const snap of snaps) {
    for (const sec of snap.sections) {
      const target = FEATURED_SECTIONS.includes(sec.name)
        ? featured
        : sec.name === CONTROL_SECTION
          ? control
          : null;
      if (!target) continue;
      for (const isl of sec.islands) {
        if (!isl.thumbnail) continue;
        if (/^(experience_|playlist_)/.test(isl.code) || isl.code === 'campaign') continue; // Epic公式島を除外
        target.set(isl.code, { ...isl, section: sec.name, capturedAt: snap.capturedAt });
      }
    }
  }
  // 掲載群に入った島は対照群から除く
  for (const code of featured.keys()) control.delete(code);
  return {
    featured: [...featured.values()].slice(-MAX_PER_GROUP),
    control: [...control.values()].slice(-MAX_PER_GROUP),
  };
}

function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max === 0 ? 0 : d / max, max];
}

export function computeFeatures(data, width, height, channels) {
  const n = width * height;
  const lum = new Float32Array(n);
  let satSum = 0, valSum = 0, lumSum = 0;
  let rgSum = 0, ybSum = 0, rgSq = 0, ybSq = 0;
  let centerSat = 0, centerVal = 0, centerN = 0;
  let red = 0, blue = 0, dark = 0, bright = 0, saturated = 0;
  const hueBins = new Array(12).fill(0);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const o = i * channels;
      const r = data[o], g = data[o + 1], b = data[o + 2];
      const [h, s, v] = rgbToHsv(r, g, b);
      const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
      lum[i] = l;
      satSum += s; valSum += v; lumSum += l;
      const rg = r - g, yb = 0.5 * (r + g) - b;
      rgSum += rg; ybSum += yb; rgSq += rg * rg; ybSq += yb * yb;
      if (x >= width / 4 && x < (3 * width) / 4 && y >= height / 4 && y < (3 * height) / 4) {
        centerSat += s; centerVal += v; centerN++;
      }
      if (v < 0.2) dark++;
      if (v > 0.8) bright++;
      if (s > 0.25 && v > 0.15) {
        saturated++;
        hueBins[Math.floor(h / 30) % 12]++;
        if (h < 15 || h >= 345) red++;
        if (h >= 195 && h < 255) blue++;
      }
    }
  }
  const lumMean = lumSum / n;
  let lumVar = 0, edgeStrong = 0, edgeN = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      lumVar += (lum[i] - lumMean) ** 2;
      if (x + 1 < width && y + 1 < height) {
        const grad = Math.abs(lum[i + 1] - lum[i]) + Math.abs(lum[i + width] - lum[i]);
        if (grad > 0.25) edgeStrong++;
        edgeN++;
      }
    }
  }
  const rgMean = rgSum / n, ybMean = ybSum / n;
  const rgSd = Math.sqrt(Math.max(0, rgSq / n - rgMean ** 2));
  const ybSd = Math.sqrt(Math.max(0, ybSq / n - ybMean ** 2));
  const colorfulness =
    Math.sqrt(rgSd ** 2 + ybSd ** 2) + 0.3 * Math.sqrt(rgMean ** 2 + ybMean ** 2);
  let hueEntropy = 0;
  for (const c of hueBins) {
    if (!c || !saturated) continue;
    const p = c / saturated;
    hueEntropy -= p * Math.log2(p);
  }
  return {
    meanSaturation: satSum / n,
    meanValue: valSum / n,
    contrast: Math.sqrt(lumVar / n),
    colorfulness,
    edgeDensity: edgeN ? edgeStrong / edgeN : 0,
    centerSaturation: centerN ? centerSat / centerN : 0,
    centerValue: centerN ? centerVal / centerN : 0,
    dominantHueShare: saturated ? Math.max(...hueBins) / saturated : 0,
    hueEntropy,
    redShare: red / n,
    blueShare: blue / n,
    darkShare: dark / n,
    brightShare: bright / n,
  };
}

function titleFeatures(title) {
  const t = title || '';
  const letters = t.replace(/[^A-Za-z]/g, '');
  return {
    titleLength: [...t].length,
    titleEmoji: /\p{Extended_Pictographic}/u.test(t) ? 1 : 0,
    titleUpperRatio: letters ? letters.replace(/[^A-Z]/g, '').length / letters.length : 0,
  };
}

async function fetchFeatures(island, cache) {
  const url = island.thumbnail;
  if (cache[url]) return cache[url];
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (DiscoverThumbnailLab)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const { data, info } = await sharp(buf)
    .resize(160, 90, { fit: 'fill' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const feats = computeFeatures(data, info.width, info.height, info.channels);
  cache[url] = feats;
  return feats;
}

async function mapPool(items, worker) {
  const results = new Array(items.length);
  let idx = 0;
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, items.length) }, async () => {
      while (idx < items.length) {
        const i = idx++;
        results[i] = await worker(items[i]);
      }
    })
  );
  return results;
}

function stats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { n: 0, mean: null, median: null, sd: null };
  const mean = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length);
  return { n: v.length, mean, median: v[Math.floor(v.length / 2)], sd };
}

function cohensD(a, b) {
  if (!a.n || !b.n || a.sd == null || b.sd == null) return null;
  const pooled = Math.sqrt(((a.n - 1) * a.sd ** 2 + (b.n - 1) * b.sd ** 2) / (a.n + b.n - 2));
  return pooled ? (a.mean - b.mean) / pooled : null;
}

const fmt = (x, digits = 3) => (x == null ? '-' : Number(x).toFixed(digits));

async function main() {
  const snaps = await loadSnapshots();
  if (!snaps.length) throw new Error('スナップショットがありません。先に collector を実行してください。');
  const groups = collectGroups(snaps);

  const cachePath = path.join(ROOT, 'data', 'features-cache.json');
  let cache = {};
  try { cache = JSON.parse(await readFile(cachePath, 'utf8')); } catch { /* 初回 */ }

  const enriched = {};
  for (const [name, islands] of Object.entries(groups)) {
    let failed = 0;
    const rows = await mapPool(islands, async (isl) => {
      try {
        const feats = await fetchFeatures(isl, cache);
        return { ...isl, features: { ...feats, ...titleFeatures(isl.title) } };
      } catch (e) {
        failed++;
        return null;
      }
    });
    enriched[name] = rows.filter(Boolean);
    console.log(`${name}: ${enriched[name].length}/${islands.length} 枚解析 (失敗 ${failed})`);
  }
  await writeFile(cachePath, JSON.stringify(cache));

  const comparisons = FEATURE_DEFS.map(([key, label, unit]) => {
    const f = stats(enriched.featured.map((r) => r.features[key]));
    const c = stats(enriched.control.map((r) => r.features[key]));
    return { key, label, unit, featured: f, control: c, cohensD: cohensD(f, c) };
  }).sort((a, b) => Math.abs(b.cohensD ?? 0) - Math.abs(a.cohensD ?? 0));

  const insights = {
    generatedAt: new Date().toISOString(),
    snapshotCount: snaps.length,
    snapshotRange: [snaps[0].capturedAt, snaps[snaps.length - 1].capturedAt],
    groups: {
      featured: {
        label: 'Discover掲載群 (Hero Spot / Trending / Top 10 / Epic\'s Picks, Epic公式島を除く)',
        n: enriched.featured.length,
        sections: FEATURED_SECTIONS,
      },
      control: { label: '対照群 (New行の新着島)', n: enriched.control.length, sections: [CONTROL_SECTION] },
    },
    comparisons,
    caveats: [
      '相関であり因果ではない。掲載はプレイヤー数・評価・ジャンル需要・更新頻度などサムネイル以外の要因が支配的。',
      'ジャンル偏り: 掲載群は人気ジャンル（対戦・タイクーン等）に偏り、サムネイルの差はジャンルの差を反映している可能性がある。',
      '対照群のNew行は「まだ掲載されていない」だけで、後日掲載される島も含む。',
      'エッジ密度は文字量の代理指標であり、文字そのものを検出していない。',
      'サムネイルは縮小版 (landscape_comp_s) で解析している。',
    ],
  };

  await mkdir(path.join(ROOT, 'data'), { recursive: true });
  await writeFile(path.join(ROOT, 'data', 'insights.json'), JSON.stringify(insights, null, 1) + '\n');
  await mkdir(path.join(ROOT, 'site'), { recursive: true });
  await writeFile(path.join(ROOT, 'site', 'insights.json'), JSON.stringify(insights, null, 1) + '\n');

  const lines = [
    '# Discoverサムネイル インサイト',
    '',
    `生成: ${insights.generatedAt} / スナップショット ${insights.snapshotCount} 件 (${insights.snapshotRange[0]} 〜 ${insights.snapshotRange[1]})`,
    '',
    `- 掲載群: ${insights.groups.featured.label} — n=${insights.groups.featured.n}`,
    `- 対照群: ${insights.groups.control.label} — n=${insights.groups.control.n}`,
    '',
    '## 特徴量比較（|Cohen\'s d| の大きい順）',
    '',
    '| 特徴 | 掲載群 平均 | 対照群 平均 | 掲載群 中央値 | 対照群 中央値 | Cohen\'s d |',
    '|---|---:|---:|---:|---:|---:|',
    ...comparisons.map((c) =>
      `| ${c.label}${c.unit ? ` (${c.unit})` : ''} | ${fmt(c.featured.mean)} | ${fmt(c.control.mean)} | ${fmt(c.featured.median)} | ${fmt(c.control.median)} | ${fmt(c.cohensD, 2)} |`
    ),
    '',
    '読み方: Cohen\'s d は標準化した平均差。目安として |d|≈0.2 小、0.5 中、0.8 大。',
    'd が正なら掲載群の方が大きい。サンプル数が小さいうちは順位が安定しない。',
    '',
    '## 限界',
    '',
    ...insights.caveats.map((c) => `- ${c}`),
    '',
  ];
  await mkdir(path.join(ROOT, 'docs'), { recursive: true });
  await writeFile(path.join(ROOT, 'docs', 'insights.md'), lines.join('\n'));
  console.log('wrote data/insights.json, site/insights.json, docs/insights.md');
  for (const c of comparisons.slice(0, 6)) {
    console.log(`  ${c.label}: featured=${fmt(c.featured.mean)} control=${fmt(c.control.mean)} d=${fmt(c.cohensD, 2)}`);
  }
}

main().catch((e) => {
  console.error(`analyze failed: ${e.message}`);
  process.exit(1);
});

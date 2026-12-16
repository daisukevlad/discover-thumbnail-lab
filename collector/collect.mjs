// fortnite.gg/discover を取得し、行（セクション）ごとの島カードを
// data/snapshots/YYYY-MM-DDTHH.json に保存する。
//
// 使い方:
//   node collector/collect.mjs                  # ライブ取得
//   node collector/collect.mjs --from-file x.html [--captured-at 2026-12-07T18:30:35Z]
//                                               # 保存済みHTMLから解析（開発・検証用）
//
// 注意: fortnite.gg は Cloudflare のボット判定があり、データセンターIP
// （GitHub Actions ランナーを含む）からは 403 チャレンジになることがある。
// その場合は理由を明示して非ゼロ終了する。回避策は README 参照。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_URL = 'https://fortnite.gg/discover';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--from-file') args.fromFile = argv[++i];
    else if (argv[i] === '--captured-at') args.capturedAt = argv[++i];
    else if (argv[i] === '--url') args.url = argv[++i];
  }
  return args;
}

async function fetchHtml(url) {
  let res;
  try {
    res = await fetch(url, {
      headers: {
        'User-Agent': UA,
        Accept: 'text/html,application/xhtml+xml',
        'Accept-Language': 'en-US,en;q=0.9',
      },
      redirect: 'follow',
    });
  } catch (e) {
    throw new Error(
      `取得に失敗しました (${e.cause?.code || e.message})。Cloudflare のボット判定で接続を切断された可能性があります。` +
        '住宅回線などから実行するか、--from-file で保存済みHTMLを解析してください。'
    );
  }
  const text = await res.text();
  const challenged =
    res.status === 403 ||
    text.includes('challenge-body-text') ||
    text.includes('cf-challenge') ||
    text.includes('Just a moment');
  if (challenged) {
    throw new Error(
      `Cloudflare のボット判定でブロックされました (HTTP ${res.status})。` +
        'この実行環境のIPからは取得できません。住宅回線などから実行するか、' +
        '--from-file で保存済みHTMLを解析してください。'
    );
  }
  if (!res.ok) throw new Error(`取得失敗: HTTP ${res.status} ${url}`);
  return text;
}

// web.archive.org 経由のHTMLでも解析できるよう、URLのラッパーを外す
function unwrapUrl(u) {
  if (!u) return u;
  const m = u.match(/^https?:\/\/web\.archive\.org\/web\/\d+(?:im_|if_|id_)?\/(https?:\/\/.+)$/);
  return m ? m[1] : u;
}

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function stripTags(s) {
  return decodeEntities(s.replace(/<svg[\s\S]*?<\/svg>/g, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

// "25.5K" / "1.1M" / "573" -> 数値
function parsePlayers(s) {
  if (!s) return null;
  const m = s.replace(/,/g, '').match(/([\d.]+)\s*([KM])?/i);
  if (!m) return null;
  let v = parseFloat(m[1]);
  if (/k/i.test(m[2] || '')) v *= 1e3;
  if (/m/i.test(m[2] || '')) v *= 1e6;
  return Math.round(v);
}

// "12h 20m" / "10m" / "240h 40m" -> 分
function parseDurationMin(s) {
  if (!s) return null;
  const h = s.match(/(\d+)\s*h/);
  const m = s.match(/(\d+)\s*m/);
  if (!h && !m) return null;
  return (h ? Number(h[1]) * 60 : 0) + (m ? Number(m[1]) : 0);
}

export function parseDiscoverHtml(html) {
  // h2 見出しでセクション分割し、各区間内の島カードを抽出する
  const h2re = /<h2[^>]*>([\s\S]*?)<\/h2>/g;
  const sections = [];
  let match;
  const heads = [];
  while ((match = h2re.exec(html)) !== null) {
    heads.push({ name: stripTags(match[1]), start: match.index, bodyStart: h2re.lastIndex });
  }
  for (let i = 0; i < heads.length; i++) {
    const body = html.slice(heads[i].bodyStart, i + 1 < heads.length ? heads[i + 1].start : html.length);
    const islands = [];
    // 島カード: <a href=".../island/<code>" class="island"> ... </a>
    const cardRe = /<a\s+href="([^"]*\/island\/([^"/]+))"[^>]*class="island[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
    let c;
    while ((c = cardRe.exec(body)) !== null) {
      const [, href, code, inner] = c;
      const img = inner.match(/<img[^>]+src="([^"]+)"[^>]*alt="([^"]*)"/) ||
        inner.match(/<img[^>]+alt="([^"]*)"[^>]*src="([^"]+)"/);
      let thumbnail = null;
      let alt = '';
      if (img) {
        if (img[1].startsWith('http') || img[1].startsWith('/')) { thumbnail = img[1]; alt = img[2]; }
        else { alt = img[1]; thumbnail = img[2]; }
      }
      const titleM = inner.match(/<h3[^>]*class="island-title"[^>]*>([\s\S]*?)<\/h3>/);
      const playersBlocks = [...inner.matchAll(/<div class="players"[^>]*>([\s\S]*?)<\/div>/g)].map((x) => stripTags(x[1]));
      const rating = playersBlocks.find((t) => /%$/.test(t));
      const players = playersBlocks.find((t) => !/%$/.test(t));
      const timeM = inner.match(/<div class="island-time"[^>]*>([\s\S]*?)<\/div>/);
      islands.push({
        code,
        title: titleM ? stripTags(titleM[1]) : decodeEntities(alt || ''),
        players: parsePlayers(players),
        playersText: players || null,
        ratingPct: rating ? parseFloat(rating) : null,
        listedForText: timeM ? stripTags(timeM[1]) : null,
        listedForMin: timeM ? parseDurationMin(stripTags(timeM[1])) : null,
        thumbnail: unwrapUrl(thumbnail),
        url: `https://fortnite.gg/island/${code}`,
      });
    }
    if (heads[i].name) sections.push({ name: heads[i].name, islands });
  }
  return sections;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let html;
  let source;
  if (args.fromFile) {
    html = await readFile(args.fromFile, 'utf8');
    source = `file:${path.basename(args.fromFile)}`;
  } else {
    const url = args.url || SOURCE_URL;
    html = await fetchHtml(url);
    source = url;
  }
  const sections = parseDiscoverHtml(html);
  const total = sections.reduce((n, s) => n + s.islands.length, 0);
  if (total === 0) {
    throw new Error('島カードを1件も抽出できませんでした。サイトのHTML構造が変わった可能性があります。');
  }
  const capturedAt = args.capturedAt ? new Date(args.capturedAt) : new Date();
  if (Number.isNaN(capturedAt.getTime())) throw new Error(`--captured-at が不正です: ${args.capturedAt}`);
  const stamp = capturedAt.toISOString().slice(0, 13); // YYYY-MM-DDTHH (UTC)
  const snapshot = {
    capturedAt: capturedAt.toISOString(),
    source,
    sections,
    totals: { sections: sections.length, islands: total },
  };
  const dir = path.join(ROOT, 'data', 'snapshots');
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${stamp}.json`);
  await writeFile(file, JSON.stringify(snapshot, null, 1) + '\n');
  console.log(`saved ${path.relative(ROOT, file)} sections=${sections.length} islands=${total}`);
  for (const s of sections) console.log(`  ${s.name}: ${s.islands.length}`);
}

main().catch((e) => {
  console.error(`collect failed: ${e.message}`);
  process.exit(1);
});

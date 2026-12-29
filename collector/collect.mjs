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
// その場合は FCHQ MCP (get_discover_lineup) に自動フォールバックする。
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

// ---- FCHQ MCP フォールバック ----
// fortnite.gg が Cloudflare でブロックされた場合、FCHQ の無料MCPサーバー
// (https://mcp.fchq.io/mcp、認証不要) の get_discover_lineup から取得する。
// structuredContent に行・島タイトル・島コード・サムネイルURL(image)が入る。
// プレイヤー数・評価%・掲載時間は無いため null。New行も含まれる。
const FCHQ_MCP_URL = 'https://mcp.fchq.io/mcp';

async function fetchFchqDiscover() {
  let sessionId = null;
  let rpcId = 0;
  async function rpc(method, params, isNotification = false) {
    const body = { jsonrpc: '2.0', method, params };
    if (!isNotification) body.id = ++rpcId;
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (sessionId) headers['Mcp-Session-Id'] = sessionId;
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(FCHQ_MCP_URL, { method: 'POST', headers, body: JSON.stringify(body) });
        const sid = res.headers.get('mcp-session-id');
        if (sid) sessionId = sid;
        const text = await res.text();
        if (isNotification) return null;
        let payload = null;
        if (text.includes('data:')) {
          for (const line of text.split('\n')) {
            if (line.startsWith('data:')) {
              try { payload = JSON.parse(line.slice(5).trim()); } catch { /* 次の行へ */ }
            }
          }
        } else if (text.trim()) {
          payload = JSON.parse(text);
        }
        if (!res.ok || payload?.error) {
          throw new Error(`FCHQ MCP ${method} 失敗: HTTP ${res.status} ${JSON.stringify(payload?.error || text.slice(0, 200))}`);
        }
        return payload?.result;
      } catch (e) {
        lastErr = e;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'discover-thumbnail-lab', version: '0.1.0' },
  });
  await rpc('notifications/initialized', {}, true).catch(() => {});
  const result = await rpc('tools/call', {
    name: 'get_discover_lineup',
    arguments: { surface: 'discover', islandsPerPanel: 25 },
  });
  const data = result?.structuredContent;
  if (!data?.panels?.length) throw new Error('FCHQ MCP 応答に panels がありません');
  const sections = data.panels.map((panel) => ({
    name: panel.name,
    islands: (panel.islands || []).map((isl) => ({
      code: isl.code,
      title: isl.title,
      players: null,
      playersText: null,
      ratingPct: null,
      listedForText: null,
      listedForMin: null,
      thumbnail: isl.image || null,
      url: isl.links?.fchq || `https://fchq.io/map/${isl.code}`,
      position: isl.position ?? null,
    })),
  }));
  return { sections, snapshotAt: data.snapshotAt || null };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let sections;
  let source;
  let notes = [];
  if (args.fromFile) {
    const html = await readFile(args.fromFile, 'utf8');
    source = `file:${path.basename(args.fromFile)}`;
    sections = parseDiscoverHtml(html);
  } else {
    const url = args.url || SOURCE_URL;
    try {
      const html = await fetchHtml(url);
      source = url;
      sections = parseDiscoverHtml(html);
      if (!sections.some((s) => s.islands.length)) throw new Error('島カードを抽出できませんでした');
    } catch (e) {
      console.error(`fortnite.gg 取得失敗 (${e.message})。FCHQ MCP にフォールバックします。`);
      let fchq;
      for (let i = 1; ; i++) {
        try { fchq = await fetchFchqDiscover(); break; }
        catch (err) {
          if (i >= 3) throw err;
          console.error(`FCHQ MCP 失敗 (${err.message})。${i * 10}秒後に再試行します (${i}/3)`);
          await new Promise(r => setTimeout(r, i * 10000));
        }
      }
      sections = fchq.sections;
      source = 'fchq-mcp:get_discover_lineup';
      notes = [
        `fortnite.gg取得失敗のためFCHQ MCP代替データ源を使用 (FCHQ snapshotAt: ${fchq.snapshotAt})`,
        'プレイヤー数・評価%・掲載時間はFCHQ応答に含まれないためnull',
        '各行は最大25島まで (islandsPerPanel上限)',
      ];
      if (!sections.some((s) => s.name === 'New')) {
        notes.push('対照群(New行)が含まれていない');
      }
    }
  }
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
    ...(notes.length ? { notes } : {}),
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

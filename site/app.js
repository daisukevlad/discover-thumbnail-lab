'use strict';
/* Discover Thumbnail Lab generator
   insights.json（analyzer生成）を読み、掲載群の平均と比較しながら
   1920x1080 サムネイルを Canvas で生成する。外部CDN依存なし。 */

const W = 1920, H = 1080;
const canvas = document.getElementById('canvas');
const ctx = canvas.getContext('2d');
const $ = (id) => document.getElementById(id);

// insights.json が読めない場合のフォールバック（2026-12-07 スナップショット初回解析値）
const FALLBACK = {
  meanSaturation: { featured: 0.634, control: 0.552 },
  meanValue: { featured: 0.693, control: 0.644 },
  centerSaturation: { featured: 0.607, control: 0.562 },
  centerValue: { featured: 0.702, control: 0.637 },
  edgeDensity: { featured: 0.217, control: 0.210 },
  darkShare: { featured: 0.082, control: 0.114 },
};
let insights = null;

const state = {
  bgImage: null,
  fgImage: null,
  fgX: W * 0.72,
  fgY: H * 0.52,
  dragging: false,
};

const FONT = '"Arial Black", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", sans-serif';

function loadImage(file, cb) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => { cb(img); draw(); };
  img.src = url;
}

function drawCover(img) {
  const scale = Math.max(W / img.width, H / img.height);
  const w = img.width * scale, h = img.height * scale;
  ctx.drawImage(img, (W - w) / 2, (H - h) / 2, w, h);
}

function draw() {
  const sat = Number($('filter-sat').value);
  const bri = Number($('filter-bri').value);
  const con = Number($('filter-con').value);
  $('filter-sat-v').textContent = sat + '%';
  $('filter-bri-v').textContent = bri + '%';
  $('filter-con-v').textContent = con + '%';

  ctx.save();
  ctx.filter = `saturate(${sat}%) brightness(${bri}%) contrast(${con}%)`;

  // --- 背景 ---
  const bgType = $('bg-type').value;
  const c1 = $('bg-color1').value, c2 = $('bg-color2').value;
  if (bgType === 'image' && state.bgImage) {
    drawCover(state.bgImage);
  } else if (bgType === 'solid') {
    ctx.fillStyle = c1;
    ctx.fillRect(0, 0, W, H);
  } else if (bgType === 'vs') {
    ctx.fillStyle = c1; ctx.fillRect(0, 0, W / 2, H);
    ctx.fillStyle = c2; ctx.fillRect(W / 2, 0, W / 2, H);
    // 斜めの境界
    ctx.beginPath();
    ctx.moveTo(W / 2 - 90, 0); ctx.lineTo(W / 2 + 90, 0);
    ctx.lineTo(W / 2 - 90, H); ctx.lineTo(W / 2 - 270, H);
    ctx.closePath();
    ctx.fillStyle = c1; ctx.fill();
  } else {
    const ang = (Number($('bg-angle').value) * Math.PI) / 180;
    const x = Math.cos(ang) * W, y = Math.sin(ang) * H;
    const grad = ctx.createLinearGradient(W / 2 - x / 2, H / 2 - y / 2, W / 2 + x / 2, H / 2 + y / 2);
    grad.addColorStop(0, c1);
    grad.addColorStop(1, c2);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, W, H);
  }

  // --- 前景 ---
  if (state.fgImage) {
    const scale = Number($('fg-scale').value) / 100;
    const h = H * 0.95 * scale;
    const w = (state.fgImage.width / state.fgImage.height) * h;
    ctx.save();
    ctx.translate(state.fgX, state.fgY);
    if ($('fg-flip').checked) ctx.scale(-1, 1);
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 40;
    ctx.shadowOffsetY = 18;
    ctx.drawImage(state.fgImage, -w / 2, -h / 2, w, h);
    ctx.restore();
  }
  ctx.restore();

  // --- VSバッジ（VS分割時） ---
  if (bgType === 'vs') {
    ctx.save();
    ctx.translate(W / 2, H * 0.42);
    ctx.rotate(-0.06);
    ctx.font = `900 170px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineWidth = 26; ctx.strokeStyle = '#000'; ctx.lineJoin = 'round';
    ctx.strokeText('VS', 0, 0);
    ctx.fillStyle = '#ffd60a';
    ctx.fillText('VS', 0, 0);
    ctx.restore();
  }

  // --- タイトル ---
  const title = $('title').value.trim();
  const size = Number($('title-size').value);
  const titleY = (Number($('title-y').value) / 100) * H;
  if (title) {
    const lines = title.split('\n');
    ctx.save();
    ctx.font = `900 ${size}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    if ($('title-shadow').checked) {
      ctx.shadowColor = 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = 24;
      ctx.shadowOffsetY = 12;
    }
    lines.forEach((line, i) => {
      const y = titleY + (i - (lines.length - 1) / 2) * size * 1.08;
      const strokeW = Number($('title-stroke-w').value);
      if (strokeW > 0) {
        ctx.lineWidth = strokeW * 2;
        ctx.strokeStyle = $('title-stroke').value;
        ctx.strokeText(line, W / 2, y);
      }
      ctx.fillStyle = $('title-color').value;
      ctx.fillText(line, W / 2, y);
    });
    ctx.restore();
  }
  const subtitle = $('subtitle').value.trim();
  if (subtitle) {
    ctx.save();
    ctx.font = `900 ${Math.round(size * 0.42)}px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 14; ctx.strokeStyle = '#000';
    const y = titleY + size * 0.85;
    ctx.strokeText(subtitle, W / 2, y);
    ctx.fillStyle = '#ffd60a';
    ctx.fillText(subtitle, W / 2, y);
    ctx.restore();
  }

  // --- バッジ ---
  const badge = $('badge').value.trim();
  const badgePos = $('badge-pos').value;
  if (badge && badgePos !== 'none') {
    ctx.save();
    ctx.font = `900 84px ${FONT}`;
    const tw = ctx.measureText(badge).width;
    const bw = tw + 72, bh = 128;
    const margin = 48;
    const x = badgePos.endsWith('l') ? margin : W - margin - bw;
    const y = badgePos.startsWith('t') ? margin : H - margin - bh;
    ctx.translate(x + bw / 2, y + bh / 2);
    ctx.rotate(badgePos.endsWith('l') ? -0.05 : 0.05);
    ctx.fillStyle = $('badge-color').value;
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 8;
    roundRect(-bw / 2, -bh / 2, bw, bh, 28);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(badge, 0, 6);
    ctx.restore();
  }

  // --- 下帯 ---
  const band = $('band').value.trim();
  if (band) {
    ctx.save();
    ctx.fillStyle = $('band-color').value;
    ctx.globalAlpha = 0.88;
    ctx.fillRect(0, H - 150, W, 150);
    ctx.globalAlpha = 1;
    ctx.font = `900 84px ${FONT}`;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = '#fff';
    ctx.fillText(band, W / 2, H - 72);
    ctx.restore();
  }

  updateTitleHint();
  updateCheck();
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function updateTitleHint() {
  const title = $('title').value.replace(/\n/g, '');
  const hasEmoji = /\p{Extended_Pictographic}/u.test(title);
  const notes = [];
  notes.push(`タイトル ${[...title].length}字（掲載群平均 約20字）`);
  if (hasEmoji) notes.push('絵文字入りタイトルは掲載群では少数派（約14% vs 新着約52%）');
  if ([...title].length > 26) notes.push('長めです。サムネ文字は短く大きくが目安');
  $('title-hint').textContent = notes.join(' / ');
}

/* --- 特徴量チェック（analyzer と同じ定義の簡易版） --- */
function computeFeatures() {
  const w = 160, h = 90;
  const off = document.createElement('canvas');
  off.width = w; off.height = h;
  const octx = off.getContext('2d', { willReadFrequently: true });
  octx.drawImage(canvas, 0, 0, w, h);
  const { data } = octx.getImageData(0, 0, w, h);
  const lum = new Float32Array(w * h);
  let sat = 0, val = 0, cSat = 0, cVal = 0, cN = 0, dark = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x, o = i * 4;
      const r = data[o] / 255, g = data[o + 1] / 255, b = data[o + 2] / 255;
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const s = max === 0 ? 0 : (max - min) / max;
      lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      sat += s; val += max;
      if (max < 0.2) dark++;
      if (x >= w / 4 && x < (3 * w) / 4 && y >= h / 4 && y < (3 * h) / 4) {
        cSat += s; cVal += max; cN++;
      }
    }
  }
  let edge = 0, edgeN = 0;
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x;
      if (Math.abs(lum[i + 1] - lum[i]) + Math.abs(lum[i + w] - lum[i]) > 0.25) edge++;
      edgeN++;
    }
  }
  const n = w * h;
  return {
    meanSaturation: sat / n,
    meanValue: val / n,
    centerSaturation: cSat / cN,
    centerValue: cVal / cN,
    edgeDensity: edge / edgeN,
    darkShare: dark / n,
  };
}

const CHECK_DEFS = [
  ['meanSaturation', '平均彩度', true],
  ['meanValue', '平均明度', true],
  ['centerValue', '中央の明度', true],
  ['edgeDensity', 'エッジ密度(文字・輪郭)', null],
  ['darkShare', '暗部比率', false],
];

function reference(key) {
  if (insights) {
    const c = insights.comparisons.find((x) => x.key === key);
    if (c) return { featured: c.featured.mean, control: c.control.mean };
  }
  return FALLBACK[key];
}

function updateCheck() {
  const feats = computeFeatures();
  const rows = CHECK_DEFS.map(([key, label, higherBetter]) => {
    const ref = reference(key);
    const v = feats[key];
    let verdict = '';
    if (higherBetter === true) verdict = v >= ref.featured ? '掲載群水準' : v >= ref.control ? '中間' : '新着寄り（上げたい）';
    else if (higherBetter === false) verdict = v <= ref.featured ? '掲載群水準' : v <= ref.control ? '中間' : '暗め（ホラー系以外は注意）';
    else verdict = '参考値';
    const pct = (x) => Math.min(100, Math.max(0, x * 100)).toFixed(1) + '%';
    return `<div class="check-row">
      <span>${label}</span>
      <span class="bar"><span class="fill" style="width:${pct(v)}"></span>
        <span class="mark featured" style="left:${pct(ref.featured)}" title="掲載群平均"></span>
        <span class="mark control" style="left:${pct(ref.control)}" title="対照群平均"></span></span>
      <span>現在 ${v.toFixed(3)} / 掲載 ${ref.featured.toFixed(3)} / 新着 ${ref.control.toFixed(3)} — ${verdict}</span>
    </div>`;
  }).join('');
  $('check-rows').innerHTML = rows +
    '<p class="hint">黄色=掲載群平均、灰色=対照群（New行）平均</p>';
}

/* --- プリセット --- */
const PRESETS = [
  {
    name: '掲載群寄せ（高彩度・明るい中央）',
    apply() {
      set('bg-type', 'gradient'); set('bg-color1', '#00c2ff'); set('bg-color2', '#7b2ff7');
      set('filter-sat', 145); set('filter-bri', 112); set('filter-con', 108);
      set('title-size', 200); set('title-y', 80); set('badge', 'NEW'); set('badge-pos', 'tl');
    },
  },
  {
    name: 'VS対戦（赤青分割）',
    apply() {
      set('bg-type', 'vs'); set('bg-color1', '#e63946'); set('bg-color2', '#1d6fe0');
      set('filter-sat', 140); set('filter-bri', 108); set('filter-con', 110);
      set('title-size', 170); set('title-y', 84); set('badge', '1V1'); set('badge-pos', 'tr');
    },
  },
  {
    name: 'タイクーン（明るい・帯あり）',
    apply() {
      set('bg-type', 'gradient'); set('bg-color1', '#ffd60a'); set('bg-color2', '#ff8a00');
      set('filter-sat', 135); set('filter-bri', 115); set('filter-con', 100);
      set('title-size', 180); set('title-y', 30); set('badge', ''); set('band', 'BUILD YOUR EMPIRE');
    },
  },
  {
    name: 'ホラー（暗め・例外ジャンル）',
    apply() {
      set('bg-type', 'gradient'); set('bg-color1', '#0b0e1a'); set('bg-color2', '#3a0d12');
      set('filter-sat', 90); set('filter-bri', 82); set('filter-con', 118);
      set('title-size', 210); set('title-y', 82); set('badge', 'HORROR'); set('badge-color', '#8b0000');
    },
  },
];
function set(id, value) { $(id).value = value; }

function initPresets() {
  const wrap = $('presets');
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = p.name;
    b.onclick = () => { p.apply(); syncBgFileVisibility(); draw(); };
    wrap.appendChild(b);
  }
}

/* --- イベント --- */
function syncBgFileVisibility() {
  $('bg-file-label').hidden = $('bg-type').value !== 'image';
}
document.querySelectorAll('input, select, textarea').forEach((el) => {
  el.addEventListener('input', () => { syncBgFileVisibility(); draw(); });
  el.addEventListener('change', () => { syncBgFileVisibility(); draw(); });
});
$('bg-file').addEventListener('change', (e) => loadImage(e.target.files[0], (img) => { state.bgImage = img; }));
$('fg-file').addEventListener('change', (e) => loadImage(e.target.files[0], (img) => { state.fgImage = img; }));
$('fg-clear').addEventListener('click', () => { state.fgImage = null; $('fg-file').value = ''; draw(); });

function canvasPos(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - rect.left) / rect.width) * W,
    y: ((e.clientY - rect.top) / rect.height) * H,
  };
}
canvas.addEventListener('pointerdown', (e) => {
  if (!state.fgImage) return;
  state.dragging = true;
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (!state.dragging) return;
  const p = canvasPos(e);
  state.fgX = p.x; state.fgY = p.y;
  draw();
});
canvas.addEventListener('pointerup', () => { state.dragging = false; });

$('download').addEventListener('click', () => {
  const a = document.createElement('a');
  a.download = 'thumbnail-1920x1080.png';
  a.href = canvas.toDataURL('image/png');
  a.click();
});

/* --- 初期化 --- */
initPresets();
syncBgFileVisibility();
draw();
fetch('insights.json')
  .then((r) => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
  .then((json) => {
    insights = json;
    $('insights-meta').textContent =
      `インサイト: スナップショット${json.snapshotCount}件 / 掲載群 n=${json.groups.featured.n} / 対照群 n=${json.groups.control.n}（${json.generatedAt.slice(0, 10)}生成）`;
    draw();
  })
  .catch(() => {
    $('insights-meta').textContent = 'インサイト: 内蔵の初回解析値を使用中（insights.json 未取得）';
  });

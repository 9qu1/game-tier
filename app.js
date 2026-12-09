'use strict';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));

// ---------- 通信の住所 ----------
// 本番の画面（https://9qu1.com/game-tier/）は <meta name="cfio-endpoint"> の住所（Cloudflare Workers）へ、
// それ以外（手元・workers.dev で直接）はこの画面と同じ場所へ（cfio の io.apiBase と同じ考え）
const API_BASE = (() => {
  if (['9qu1.com', '9qu1.github.io'].includes(location.hostname)) {
    const m = document.querySelector('meta[name="cfio-endpoint"]');
    if (m && m.content) return m.content.replace(/\/$/, '');
  }
  return location.origin;
})();
const api = (path) => API_BASE + path;

// ---------- ルーティング（〇〇/t/xxx ならルームページ、それ以外はトップ） ----------
const roomId = (location.pathname.match(/\/t\/([A-Za-z0-9_-]+)\/?$/) || [])[1] || null;
let room = null;

// ---------- 投票者ID（ブラウザごと・全ルーム共通） ----------
let voterId = localStorage.getItem('gt_voterId');
if (!voterId) {
  voterId = 'anon_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  localStorage.setItem('gt_voterId', voterId);
}
const myVotesKey = 'gt_myVotes_' + roomId;
let myVotes = parseInt(localStorage.getItem(myVotesKey) || '0', 10);

// 管理キー: 本番でADMIN_KEYが設定されている場合、?admin=キー 付きURLで開くと
// 保存され、プレイヤー削除時に添付される
const urlAdmin = new URLSearchParams(location.search).get('admin');
if (urlAdmin) localStorage.setItem('gt_adminKey', urlAdmin);
const adminKey = localStorage.getItem('gt_adminKey') || '';

// ---------- アバター ----------
function hashHue(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) % 360;
  return h;
}

function avatarHtml(p, cls) {
  if (p.icon) return `<img class="avatar ${cls}" src="${p.icon}" alt="">`;
  const hue = hashHue(p.id || p.name);
  const ch = [...(p.name || '?')][0];
  return `<div class="avatar ${cls}" style="background:hsl(${hue},58%,46%)">${esc(ch)}</div>`;
}

// ========== トップページ ==========
async function initTop() {
  $('#page-top').hidden = false;
  document.title = 'みんなでTier表';
  loadRooms();

  $('#room-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const title = $('#room-title-input').value.trim();
    const question = $('#room-q-input').value.trim();
    if (!title) return showMsg('#room-msg', 'タイトルを入力してください', false);
    const btn = $('#room-form .primary-btn');
    btn.disabled = true;
    try {
      const res = await fetch(api('/api/rooms'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, question }),
      });
      const data = await res.json();
      if (!res.ok) {
        showMsg('#room-msg', data.error || '作成に失敗しました', false);
      } else {
        location.href = 't/' + data.room.id;
        return;
      }
    } catch (err) {
      showMsg('#room-msg', '通信エラーが発生しました', false);
    }
    btn.disabled = false;
  });
}

async function loadRooms() {
  let data;
  try {
    const res = await fetch(api('/api/rooms'));
    data = await res.json();
  } catch (e) {
    return;
  }
  const rooms = data.rooms || [];
  $('#room-list').innerHTML = rooms.length
    ? rooms
        .map(
          (r) => `<a class="room-card" href="t/${esc(r.id)}">
            <div class="room-card-main">
              <div class="room-card-title">${esc(r.title)}</div>
              <div class="room-card-q">${esc(r.question)}</div>
            </div>
            <div class="room-card-stats">
              <span>👥 ${r.playerCount}人</span>
              <span>🗳️ ${r.voteCount}票</span>
            </div>
            <div class="room-card-arrow">›</div>
          </a>`
        )
        .join('')
    : '<div class="empty-box"><span class="big-emoji">🌱</span>まだTier表がありません。<br>最初のTier表を作ってみましょう！</div>';
}

// ========== ルームページ ==========
async function initRoom() {
  let data;
  try {
    const res = await fetch(api('/api/rooms/' + encodeURIComponent(roomId)));
    if (res.status === 404) {
      $('#page-notfound').hidden = false;
      return;
    }
    data = await res.json();
  } catch (e) {
    $('#page-notfound').hidden = false;
    return;
  }
  room = data.room;
  $('#page-room').hidden = false;
  $('#room-title').textContent = room.title;
  $('#vote-question').textContent = room.question;
  document.title = room.title + '｜みんなでTier表';

  $$('.tab').forEach((btn) => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });
  initVote();
  initRegister();
  refreshCounter();
  loadPair();
}

function showTab(name) {
  $$('.tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('#page-room main > section').forEach((s) => (s.hidden = s.id !== 'tab-' + name));
  if (name === 'vote') loadPair();
  if (name === 'tier') loadTier();
  if (name === 'register') loadPlayers();
}

// ---------- 投票 ----------
let currentPair = null;
let voting = false;

async function loadPair() {
  closeDkPanel();
  let data;
  try {
    const res = await fetch(
      api(`/api/pair?roomId=${encodeURIComponent(roomId)}&voterId=${encodeURIComponent(voterId)}`)
    );
    data = await res.json();
  } catch (e) {
    return;
  }

  if (!data.pair) {
    currentPair = null;
    showVoteEmpty(data.reason);
    return;
  }
  currentPair = data.pair;
  $('#vote-empty').hidden = true;
  $('#vote-arena').hidden = false;
  renderFighters();
  refreshCounter();
}

function showVoteEmpty(reason) {
  const box = $('#vote-empty');
  const msgs = {
    not_enough_players:
      '<span class="big-emoji">📝</span>メンバーが2人以上登録されると投票が始まります。<br>「登録」タブから追加してください！',
    not_enough_known:
      '<span class="big-emoji">🤔</span>知っている人が2人未満のため、出題できるペアがありません。<br>新しいメンバーの登録をお待ちください！',
    all_done:
      '<span class="big-emoji">🎉</span>出題できる全ペアに投票済みです。おつかれさま！<br>新しいメンバーが登録されたらまた投票できます。',
  };
  box.innerHTML = msgs[reason] || msgs.all_done;
  box.hidden = false;
  $('#vote-arena').hidden = true;
  refreshCounter();
}

function renderFighters() {
  const [l, r] = currentPair;
  const left = $('#fighter-left');
  const right = $('#fighter-right');
  left.classList.remove('win', 'lose');
  right.classList.remove('win', 'lose');
  left.innerHTML = `${avatarHtml(l, 'lg')}<span class="name">${esc(l.name)}</span>`;
  right.innerHTML = `${avatarHtml(r, 'lg')}<span class="name">${esc(r.name)}</span>`;
}

async function vote(winnerIdx) {
  if (voting || !currentPair) return;
  voting = true;
  const winner = currentPair[winnerIdx];
  const loser = currentPair[1 - winnerIdx];
  const cards = [$('#fighter-left'), $('#fighter-right')];
  cards[winnerIdx].classList.add('win');
  cards[1 - winnerIdx].classList.add('lose');

  try {
    const res = await fetch(api('/api/vote'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voterId, winnerId: winner.id, loserId: loser.id }),
    });
    const data = await res.json();
    if (res.ok) {
      window.kazoe?.('play', 'visit'); // 遊ばれた回数（何回投票しても1回）
      myVotes++;
      localStorage.setItem(myVotesKey, String(myVotes));
      if (data.totalVotes != null) $('#total-votes').textContent = data.totalVotes;
    }
  } catch (e) { /* 通信失敗時はそのまま次へ */ }

  setTimeout(() => {
    voting = false;
    loadPair();
  }, 500);
}

function initVote() {
  $('#fighter-left').addEventListener('click', () => vote(0));
  $('#fighter-right').addEventListener('click', () => vote(1));

  $('#btn-dontknow').addEventListener('click', () => {
    if (!currentPair) return;
    $('#dk-left').textContent = `「${currentPair[0].name}」を知らない`;
    $('#dk-right').textContent = `「${currentPair[1].name}」を知らない`;
    $('#dontknow-panel').hidden = false;
    $('#btn-dontknow').hidden = true;
  });
  $('#dk-cancel').addEventListener('click', closeDkPanel);
  $('#dk-left').addEventListener('click', () => skipUnknown([currentPair[0].id]));
  $('#dk-right').addEventListener('click', () => skipUnknown([currentPair[1].id]));
  $('#dk-both').addEventListener('click', () =>
    skipUnknown([currentPair[0].id, currentPair[1].id])
  );
}

function refreshCounter() {
  $('#my-votes').textContent = myVotes;
  fetch(api('/api/rooms/' + encodeURIComponent(roomId)))
    .then((r) => r.json())
    .then((d) => {
      if (d.voteCount != null) $('#total-votes').textContent = d.voteCount;
    })
    .catch(() => {});
}

function closeDkPanel() {
  $('#dontknow-panel').hidden = true;
  $('#btn-dontknow').hidden = false;
}

async function skipUnknown(unknownIds) {
  if (!currentPair || voting) return;
  voting = true;
  try {
    await fetch(api('/api/skip'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voterId, unknownIds }),
    });
  } catch (e) { /* noop */ }
  voting = false;
  loadPair();
}

// ---------- Tier表 ----------
const TIER_ORDER = ['S', 'A', 'B', 'C', 'D'];

async function loadTier() {
  let data;
  try {
    const res = await fetch(api('/api/tier?roomId=' + encodeURIComponent(roomId)));
    data = await res.json();
  } catch (e) {
    return;
  }

  $('#tier-table').innerHTML = TIER_ORDER.map((t) => {
    const items = data.tiers[t] || [];
    const inner =
      items.map((p) => chipHtml(p)).join('') || '<span class="empty-hint">まだいません</span>';
    return `<div class="tier-row tier-${t}">
      <div class="tier-label">${t}</div>
      <div class="tier-items">${inner}</div>
    </div>`;
  }).join('');

  const pending = data.pending || [];
  $('#pending-box').hidden = pending.length === 0;
  $('#pending-list').innerHTML = pending
    .map((p) => chipHtml(p, `あと${data.minGamesForTier - p.games}回の比較でTier入り`))
    .join('');

  $('#tier-meta').textContent =
    `メンバー ${data.totalPlayers}人 ／ 総投票数 ${data.totalVotes}回 ／ ` +
    `${data.minGamesForTier}回以上比較された人がTierに載ります`;
}

function chipHtml(p, extraTitle) {
  const winRate = p.games > 0 ? Math.round((p.wins / p.games) * 100) : 0;
  const title = `レート${p.rating} ・ ${p.games}戦${p.wins}勝（勝率${winRate}%）` +
    (extraTitle ? ' ・ ' + extraTitle : '');
  return `<div class="chip" title="${esc(title)}">
    ${avatarHtml(p, 'sm')}
    <span class="chip-name">${esc(p.name)}</span>
    <span class="chip-rate">${p.rating}</span>
  </div>`;
}

// ---------- 登録 ----------
let iconData = null;

function initRegister() {
  $('#icon-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      iconData = await resizeImage(file, 128);
      $('#icon-preview').classList.remove('init');
      $('#icon-preview').innerHTML = `<img class="avatar big" src="${iconData}" alt="">`;
    } catch (err) {
      iconData = null;
      showMsg('#reg-msg', '画像を読み込めませんでした', false);
    }
  });

  $('#reg-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const name = $('#name-input').value.trim();
    if (!name) return showMsg('#reg-msg', '名前を入力してください', false);

    const btn = $('#reg-form .primary-btn');
    btn.disabled = true;
    try {
      const res = await fetch(api('/api/players'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomId, name, icon: iconData }),
      });
      const data = await res.json();
      if (!res.ok) {
        showMsg('#reg-msg', data.error || '登録に失敗しました', false);
      } else {
        showMsg('#reg-msg', `「${name}」を登録しました！`, true);
        $('#name-input').value = '';
        iconData = null;
        $('#icon-preview').classList.add('init');
        $('#icon-preview').textContent = '?';
        $('#icon-input').value = '';
        loadPlayers();
      }
    } catch (err) {
      showMsg('#reg-msg', '通信エラーが発生しました', false);
    }
    btn.disabled = false;
  });
}

function resizeImage(file, size) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = size;
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, size, size);
      const s = Math.min(img.width, img.height);
      ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
      URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.82));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('load error')); };
    img.src = url;
  });
}

function showMsg(sel, msg, ok) {
  const el = $(sel);
  el.textContent = msg;
  el.className = 'reg-msg ' + (ok ? 'ok' : 'err');
  el.hidden = false;
}

async function loadPlayers() {
  let data;
  try {
    const res = await fetch(api('/api/players?roomId=' + encodeURIComponent(roomId)));
    data = await res.json();
  } catch (e) {
    return;
  }
  const players = data.players || [];
  $('#player-count').textContent = players.length;
  $('#player-list').innerHTML = players
    .map(
      (p) => `<li>
        ${avatarHtml(p, 'md')}
        <span class="p-name">${esc(p.name)}</span>
        <button class="del-btn" data-id="${esc(p.id)}" data-name="${esc(p.name)}">削除</button>
      </li>`
    )
    .join('');

  $$('#player-list .del-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!confirm(`「${btn.dataset.name}」を削除しますか？\nこの人に関する投票データもすべて消えます。`)) return;
      const q = adminKey ? '?key=' + encodeURIComponent(adminKey) : '';
      const res = await fetch(api('/api/players/' + encodeURIComponent(btn.dataset.id) + q), {
        method: 'DELETE',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        alert(data.error || '削除できませんでした');
      }
      loadPlayers();
    });
  });
}

// ---------- init ----------
if (roomId) initRoom();
else initTop();

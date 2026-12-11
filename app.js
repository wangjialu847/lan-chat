// ============ 配置 ============
const WS_SERVER = "wss://lanchat.workers.dev";
const CHUNK = 64 * 1024;        // 文件分块大小（64KB）
const MAX_FILE = 20 * 1024 * 1024; // 单文件 20MB 上限
// ==============================

const statusEl = document.getElementById("status");
const userUl = document.getElementById("user-list");
const userCount = document.getElementById("user-count");
const msgBox = document.getElementById("messages");
const msgTpl = document.getElementById("msg-tpl");
const drop = document.getElementById("file-drop");

let ws, selfId, nickname = "", peers = new Map(), files = new Map();
let seq = 0;

const uid = () => "u" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
selfId = uid();
if (localStorage.nick) { nickname = localStorage.nick; }

function setConn(ok, text){
  statusEl.textContent = text;
  statusEl.className = "status " + (ok ? "ok" : "err");
}

function addMsg({user, ts, text, fileId, chunk, total, fileName, offset}){
  const node = msgTpl.content.cloneNode(true);
  const meta = node.querySelector(".meta");
  const body = node.querySelector(".body");
  const me = user === nickname;
  meta.innerHTML = `<span class="${me?"me":""}">${user}</span> · ${new Date(ts).toLocaleTimeString()}`;

  if (text) body.textContent = text;
  else if (fileId){
    // 文件分块：本地重组
    if (!files.has(fileId)) files.set(fileId, {name:fileName, chunks:new Array(total), recv:0, done:false});
    const f = files.get(fileId);
    f.chunks[offset] = chunk;
    if (++f.recv === total){
      f.done = true;
      const bytes = new Uint8Array(chunk.length * CHUNK);
      let p = 0;
      for (const c of f.chunks){ const n = c.length * 2; p = decode(b64toBytes(c), bytes, p); }
      const blob = new Blob([bytes], {type:"application/octet-stream"});
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url; a.download = f.name; a.textContent = "⬇ " + f.name;
      const wrap = document.createElement("div");
      wrap.className = "file"; wrap.appendChild(a);
      body.appendChild(wrap);
      setTimeout(()=>URL.revokeObjectURL(url), 60_000);
    }
  }
  msgBox.appendChild(node);
  msgBox.scrollTop = msgBox.scrollHeight;
}

function b64toBytes(s){
  const bin = atob(s); const out = new Uint8Array(bin.length);
  for (let i=0;i<bin.length;i++) out[i] = bin.charCodeAt(i);
  return out;
}
function bytesToB64(u8){
  let s=""; const step=0x8000;
  for(let i=0;i<u8.length;i+=step) s += String.fromCharCode.apply(null, u8.subarray(i,i+step));
  return btoa(s);
}
function decode(src, dst, off){ let i=0; for(;i<src.length;i++) dst[off+i]=src[i]; return off+src.length; }

// ---------- 连接 ----------
function connect(){
  setConn(false, "连接中…");
  ws = new WebSocket(WS_SERVER);
  ws.onopen = () => {
    setConn(true, "在线");
    ws.send(JSON.stringify({t:"join", id:selfId, name:nickname||selfId}));
  };
  ws.onclose = () => setConn(false, "已断开，3s 后重连");
  ws.onerror = () => setConn(false, "连接错误，3s 后重连");
  ws.onmessage = (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    switch (m.t){
      case "msg": addMsg({user:m.user, ts:m.ts, text:m.text}); break;
      case "file": addMsg({user:m.user, ts:m.ts, fileId:m.fileId, chunk:m.chunk, total:m.total, fileName:m.fileName, offset:m.offset}); break;
      case "join":
        peers.set(m.id, m.name);
        renderUsers();
        addMsg({user:"·", ts:Date.now(), text: `${m.name} 上线了`});
        break;
      case "leave":
        const gone = peers.get(m.id);
        peers.delete(m.id);
        renderUsers();
        addMsg({user:"·", ts:Date.now(), text: `${gone||m.id} 下线了`});
        break;
      case "users":
        peers = new Map(m.list);
        renderUsers();
        break;
    }
  };
  setTimeout(connect, 3000);
}

function renderUsers(){
  userUl.innerHTML = "";
  const all = [...peers.entries()].map(([id,n]) => [id, n, false]);
  all.unshift([selfId, nickname || selfId, true]);
  for (const [id, name, me] of all){
    const li = document.createElement("li");
    if (me) li.className = "me";
    li.textContent = name;
    userUl.appendChild(li);
  }
  userCount.textContent = all.length;
}

// ---------- 发送 ----------
document.getElementById("send").onclick = sendMsg;
document.getElementById("message").onkeydown = (e) => { if (e.key === "Enter") sendMsg(); };
document.getElementById("nickname").onchange = (e) => {
  nickname = e.target.value.trim();
  localStorage.nick = nickname;
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({t:"join", id:selfId, name:nickname||selfId}));
};
document.getElementById("nickname").value = nickname;

function sendMsg(){
  const inp = document.getElementById("message");
  const text = inp.value.trim();
  if (!text || ws.readyState !== 1) return;
  ws.send(JSON.stringify({t:"msg", user:nickname||selfId, ts:Date.now(), text}));
  inp.value = "";
}

// ---------- 文件发送（拖拽） ----------
window.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("show"); });
window.addEventListener("dragleave", e => { if (e.target === document.body) drop.classList.remove("show"); });
window.addEventListener("drop", e => {
  e.preventDefault(); drop.classList.remove("show");
  for (const f of e.dataTransfer.files) sendFile(f);
});
document.getElementById("file-drop").onclick = (e) => e.target.id === "file-drop" ? drop.classList.remove("show") : null;

async function sendFile(file){
  if (file.size > MAX_FILE) { alert("文件超过 " + (MAX_FILE/1024/1024) + "MB，不支持"); return; }
  const buf = await file.arrayBuffer();
  const u8 = new Uint8Array(buf);
  const total = Math.ceil(u8.length / CHUNK);
  const fileId = "f" + Date.now().toString(36);
  for (let i = 0; i < total; i++){
    const piece = u8.subarray(i*CHUNK, Math.min((i+1)*CHUNK, u8.length));
    const m = {t:"file", user:nickname||selfId, ts:Date.now(), fileId, chunk:bytesToB64(piece), total, fileName:file.name, offset:i};
    ws.send(JSON.stringify(m));
    await new Promise(r => setTimeout(r, 30));
  }
  addMsg({user:nickname||selfId, ts:Date.now(), fileId, chunk:bytesToB64(u8.subarray(0,1)), total, fileName:file.name, offset:0});
}

connect();

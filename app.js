// ============ 配置 ============
const REPO = "wangjialu847/lan-store";   // 私有仓库，存 state.json + 文件
const POLL_MS = 5000;
const MAX_FILE = 5 * 1024 * 1024;
const API = "https://api.github.com";
// ================================

let state = { messages: [], files: {} };
let lastSig = "";
let nickname = localStorage.nick || "";
const uid = "u" + Math.random().toString(36).slice(2, 8);

const statusEl = document.getElementById("status");
const tokenInp = document.getElementById("token");
const tokenStatus = document.getElementById("token-status");
const userUl = document.getElementById("user-list");
const userCount = document.getElementById("user-count");
const msgBox = document.getElementById("messages");
const msgTpl = document.getElementById("msg-tpl");

// ---------- token 管理 ----------
if (localStorage.token) {
  tokenInp.value = localStorage.token;
  tokenStatus.textContent = "已保存";
  tokenStatus.className = "ok";
} else {
  tokenStatus.textContent = "需填写";
  tokenStatus.className = "err";
}
document.getElementById("save-token").onclick = () => {
  const t = tokenInp.value.trim();
  if (!t.startsWith("gh")) { tokenStatus.textContent = "格式不对"; tokenStatus.className = "err"; return; }
  localStorage.token = t;
  tokenStatus.textContent = "已保存";
  tokenStatus.className = "ok";
  poll(); // 立即拉一次
};

function H(){
  return {
    "Authorization": "Bearer " + (localStorage.token || ""),
    "Accept": "application/vnd.github+json",
    "Content-Type": "application/json",
  };
}

function setConn(ok, text){ statusEl.textContent = text; statusEl.className = "status " + (ok ? "ok" : "err"); }

// ---------- GitHub state.json ----------
async function fetchState(){
  const r = await fetch(`${API}/repos/${REPO}/contents/state.json`, { headers: H() });
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) { setConn(false, "token 无效/无权限"); throw 0; }
    if (r.status === 404) return null;
    if (r.status === 403 || r.status === 429) { setConn(false, "限流，稍后重试"); throw 0; }
    throw new Error("fetch " + r.status);
  }
  const j = await r.json();
  return JSON.parse(atob(j.content.replace(/\n/g, "")));
}

async function commitState(newState){
  const content = btoa(JSON.stringify(newState));
  // 先查现有 sha
  const probe = await fetch(`${API}/repos/${REPO}/contents/state.json`, { headers: H() });
  const body = { message: "sync", content, branch: "main" };
  if (probe.ok) body.sha = (await probe.json()).sha;
  const resp = await fetch(`${API}/repos/${REPO}/contents/state.json`, {
    method: probe.ok ? "PUT" : "POST",
    headers: H(),
    body: JSON.stringify(body),
  });
  if (!resp.ok) setConn(false, "commit 失败 " + resp.status);
}

// ---------- 渲染 ----------
function renderAll(){
  msgBox.innerHTML = "";
  for (const m of state.messages) addMsg(m);
  renderUsers();
  msgBox.scrollTop = msgBox.scrollHeight;
}

function addMsg(m){
  const node = msgTpl.content.cloneNode(true);
  const meta = node.querySelector(".meta");
  const body = node.querySelector(".body");
  const me = m.user === nickname || m.user === uid;
  meta.innerHTML = `<span class="${me?"me":""}">${esc(m.user||"匿名")}</span> · ${new Date(m.ts).toLocaleTimeString()}`;

  if (m.type === "chat") body.textContent = m.text;
  else if (m.type === "file"){
    const f = state.files[m.fileId];
    if (!f) body.textContent = "[文件]";
    else {
      const wrap = document.createElement("div");
      wrap.className = "file";
      const a = document.createElement("a");
      a.href = f.url; a.download = f.name; a.target = "_blank";
      a.textContent = "⬇ " + f.name + " (" + (f.size/1024).toFixed(0) + "KB)";
      wrap.appendChild(a);
      body.appendChild(wrap);
    }
  }
  msgBox.appendChild(node);
}

function renderUsers(){
  const now = Date.now();
  const active = new Set([nickname || uid]);
  for (const m of state.messages.slice(-200)){
    if (now - m.ts < 30000) active.add(m.user || "匿名");
  }
  userUl.innerHTML = "";
  for (const n of active){
    const li = document.createElement("li");
    if (n === nickname || n === uid) li.className = "me";
    li.textContent = n;
    userUl.appendChild(li);
  }
  userCount.textContent = active.size;
}

function esc(s){ const d = document.createElement("i"); d.textContent = s; return d.innerHTML; }

// ---------- 发送 ----------
function sendChat(text){
  state.messages.push({
    id: "m" + Date.now() + Math.random().toString(36).slice(2,4),
    type: "chat", user: nickname || uid, ts: Date.now(), text,
  });
  state.messages = state.messages.slice(-300);
  commitState(state);
  // 本地立即回显
  addMsg(state.messages[state.messages.length-1]);
  msgBox.scrollTop = msgBox.scrollHeight;
}

async function sendFile(file){
  if (file.size > MAX_FILE) { alert("文件 > " + (MAX_FILE/1024/1024) + "MB"); return; }
  setConn(false, "上传中…");
  const b64 = await bufToB64(await file.arrayBuffer());
  const fileId = "f" + Date.now().toString(36);
  const path = "uploads/" + fileId + "_" + encodeURIComponent(file.name);

  // 1. 文件 commit 到 repo
  const up = await fetch(`${API}/repos/${REPO}/contents/${path}`, {
    method: "POST", headers: H(),
    body: JSON.stringify({ message: "upload", content: b64, encoding: "base64", branch: "main" }),
  });
  if (!up.ok) { setConn(false, "文件上传失败 " + up.status); return; }

  // 2. 记到 state
  state.files[fileId] = {
    name: file.name, size: file.size,
    url: `https://api.github.com/repos/${REPO}/contents/${path}?ref=main`,
    ts: Date.now(),
  };
  state.messages.push({ id:"m"+Date.now(), type:"file", user: nickname || uid, ts: Date.now(), fileId });
  state.messages = state.messages.slice(-300);
  await commitState(state);
  setConn(true, "在线");
  addMsg(state.messages[state.messages.length-1]);
  msgBox.scrollTop = msgBox.scrollHeight;
}

async function bufToB64(buf){
  const u8 = new Uint8Array(buf);
  let s = ""; const step = 0x8000;
  for (let i=0; i<u8.length; i+=step) s += String.fromCharCode.apply(null, u8.subarray(i, i+step));
  return btoa(s);
}

// ---------- 轮询 ----------
async function poll(){
  if (!localStorage.token) { setConn(false, "填 token"); return; }
  try {
    const data = await fetchState();
    if (data){
      const sig = JSON.stringify(data);
      if (sig !== lastSig){
        state = data;
        lastSig = sig;
        renderAll();
      }
      setConn(true, "在线");
    }
  } catch(e){ /* 限流时静默 */ }
  setTimeout(poll, POLL_MS);
}

// ---------- UI ----------
document.getElementById("send").onclick = send;
document.getElementById("message").onkeydown = e => { if (e.key === "Enter") send(); };
function send(){
  const inp = document.getElementById("message");
  const text = inp.value.trim();
  if (!text) return;
  sendChat(text);
  inp.value = "";
}
document.getElementById("nickname").onchange = e => {
  nickname = e.target.value.trim();
  localStorage.nick = nickname;
};
document.getElementById("nickname").value = nickname;

const drop = document.getElementById("file-drop");
window.addEventListener("dragover", e => { e.preventDefault(); drop.classList.add("show"); });
window.addEventListener("dragleave", e => { if (e.target === document.body) drop.classList.remove("show"); });
window.addEventListener("drop", e => {
  e.preventDefault(); drop.classList.remove("show");
  for (const f of e.dataTransfer.files) sendFile(f);
});

poll();

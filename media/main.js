const vscode = acquireVsCodeApi();
const $ = (id) => document.getElementById(id);
const transcript = $("transcript");
const input = $("input");
const sendBtn = $("send");
const statusEl = $("status");
const modeEl = $("mode");
const chipEl = $("chip");
const permEl = $("permissions");
const cmdEl = $("commands");
const sessionsSel = $("sessions");

let busy = false;
let attachment = null;
let agentEl = null;
let agentRaw = "";
let thoughtEl = null;
let thoughtRaw = "";
let tools = new Map();
let permQueue = [];
let commands = [];

function nearBottom() {
  return transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
}
function scroll() {
  transcript.scrollTop = transcript.scrollHeight;
}

function esc(s) {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inline(s) {
  return s
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\[([^\]\n]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>')
    .replace(/^#### (.*)$/gm, "<h4>$1</h4>")
    .replace(/^### (.*)$/gm, "<h3>$1</h3>")
    .replace(/^## (.*)$/gm, "<h2>$1</h2>")
    .replace(/^# (.*)$/gm, "<h2>$1</h2>")
    .replace(/^- (.*)$/gm, "• $1")
    .replace(/\n/g, "<br>");
}

// ponytail: markdown subset only (fences, inline code, bold, links, headings, bullets); swap in a real renderer if tables/HTML matter.
function md(src) {
  const parts = src.split("```");
  let html = "";
  for (let i = 0; i < parts.length; i++) {
    if (i % 2 === 1) {
      const nl = parts[i].indexOf("\n");
      const code = nl >= 0 ? parts[i].slice(nl + 1) : parts[i];
      html += "<pre><code>" + esc(code) + "</code></pre>";
    } else {
      html += inline(esc(parts[i]));
    }
  }
  return html;
}

function addMsg(cls, html) {
  const stick = nearBottom();
  const el = document.createElement("div");
  el.className = "msg " + cls;
  el.innerHTML = html;
  transcript.appendChild(el);
  if (stick) scroll();
  return el;
}

function userMsg(text, attName) {
  agentEl = null;
  thoughtEl = null;
  const att = attName ? '<div class="att">@ ' + esc(attName) + "</div>" : "";
  addMsg("user", att + md(text));
}

function agentChunk(text) {
  const stick = nearBottom();
  if (!agentEl) {
    agentRaw = "";
    agentEl = addMsg("agent", "");
  }
  agentRaw += text;
  agentEl.innerHTML = md(agentRaw);
  if (stick) scroll();
}

function thoughtChunk(text) {
  const stick = nearBottom();
  if (!thoughtEl) {
    thoughtRaw = "";
    thoughtEl = document.createElement("details");
    thoughtEl.className = "thought";
    thoughtEl.innerHTML = "<summary>Thinking</summary><div class='body'></div>";
    transcript.appendChild(thoughtEl);
  }
  thoughtRaw += text;
  thoughtEl.querySelector(".body").textContent = thoughtRaw;
  if (stick) scroll();
}

function toolContentHtml(content) {
  let html = "";
  for (const c of content || []) {
    if (c.type === "text" && c.text) {
      html += "<pre class='out'>" + esc(c.text.slice(0, 20000)) + "</pre>";
    } else if (c.type === "diff") {
      html +=
        "<details class='diff'><summary><a href='#' data-path='" + esc(c.path) + "'>" + esc(c.path) + "</a></summary>" +
        (c.oldText ? "<pre class='del'>" + esc(c.oldText.slice(0, 20000)) + "</pre>" : "") +
        "<pre class='add'>" + esc(c.newText.slice(0, 20000)) + "</pre></details>";
    }
  }
  return html;
}

function toolCard(m) {
  agentEl = null;
  const stick = nearBottom();
  const el = document.createElement("div");
  el.className = "tool";
  el.innerHTML =
    "<div class='thead'><span class='kind'>" + esc(m.kind || "tool") + "</span><span class='title'>" +
    esc(m.title || "tool") + "</span><span class='tstatus'>" + esc(m.status || "") + "</span></div>" +
    "<div class='tbody'>" + toolContentHtml(m.content) + rawInputHtml(m.rawInput) + "</div>";
  transcript.appendChild(el);
  tools.set(m.id, el);
  if (stick) scroll();
}

function rawInputHtml(raw) {
  if (raw === undefined || raw === null) return "";
  let s;
  try {
    s = JSON.stringify(raw, null, 2);
  } catch {
    return "";
  }
  if (!s || s === "{}") return "";
  return "<details class='raw'><summary>input</summary><pre>" + esc(s.slice(0, 8000)) + "</pre></details>";
}

function toolUpdate(m) {
  const el = tools.get(m.id);
  if (!el) return;
  const stick = nearBottom();
  if (m.status) {
    el.querySelector(".tstatus").textContent = m.status;
    el.dataset.status = m.status;
  }
  if (m.title) el.querySelector(".title").textContent = m.title;
  if (m.content) el.querySelector(".tbody").innerHTML = toolContentHtml(m.content) + rawInputHtml(m.rawInput);
  if (stick) scroll();
}

function planMsg(entries) {
  const rows = entries
    .map((e) => {
      const mark = e.status === "completed" ? "✓" : e.status === "in_progress" ? "▶" : "○";
      return "<div class='planrow " + esc(e.status || "") + "'>" + mark + " " + esc(e.content || "") + "</div>";
    })
    .join("");
  addMsg("plan", "<div class='plantitle'>Plan</div>" + rows);
}

function renderPermissions() {
  permEl.innerHTML = "";
  const p = permQueue[0];
  if (!p) return;
  const box = document.createElement("div");
  box.className = "perm";
  const label = document.createElement("div");
  label.className = "permtitle";
  label.textContent = "Allow: " + p.title + (permQueue.length > 1 ? " (+" + (permQueue.length - 1) + " more)" : "");
  box.appendChild(label);
  const row = document.createElement("div");
  row.className = "permrow";
  for (const opt of p.options) {
    const b = document.createElement("button");
    b.textContent = opt.name;
    b.className = opt.kind.startsWith("allow") ? "primary" : "ghost";
    b.onclick = () => {
      vscode.postMessage({ type: "permissionResponse", token: p.token, optionId: opt.optionId });
      permQueue.shift();
      renderPermissions();
    };
    row.appendChild(b);
  }
  const cancel = document.createElement("button");
  cancel.textContent = "Cancel";
  cancel.className = "ghost";
  cancel.onclick = () => {
    vscode.postMessage({ type: "permissionResponse", token: p.token, optionId: null });
    permQueue.shift();
    renderPermissions();
  };
  row.appendChild(cancel);
  box.appendChild(row);
  permEl.appendChild(box);
}

function errorMsg(text, restart) {
  const el = addMsg("error", esc(text));
  if (restart) {
    const b = document.createElement("button");
    b.textContent = "Restart";
    b.className = "primary";
    b.onclick = () => vscode.postMessage({ type: "restart" });
    el.appendChild(b);
  }
}

function setBusy(b) {
  busy = b;
  sendBtn.textContent = b ? "Stop" : "Send";
  sendBtn.className = b ? "stop" : "";
  statusEl.textContent = b ? "working…" : statusEl.textContent.replace("working…", "idle");
}

function reset() {
  transcript.innerHTML = "";
  permQueue = [];
  renderPermissions();
  tools = new Map();
  agentEl = null;
  thoughtEl = null;
  attachment = null;
  chipEl.classList.add("hidden");
}

function apply(m) {
  switch (m.type) {
    case "user": userMsg(m.text || "", m.attachment); break;
    case "agentChunk": agentChunk(m.text || ""); break;
    case "thoughtChunk": thoughtChunk(m.text || ""); break;
    case "tool": toolCard(m); break;
    case "toolUpdate": toolUpdate(m); break;
    case "plan": planMsg(m.entries || []); break;
    case "permission": permQueue.push(m); renderPermissions(); break;
    case "clearPermissions": permQueue = []; renderPermissions(); break;
    case "done":
      agentEl = null;
      thoughtEl = null;
      if (m.stopReason && m.stopReason !== "end_turn") addMsg("note", "stopped: " + esc(m.stopReason));
      break;
    case "error": errorMsg(m.text || "error", m.restart); break;
    case "status": statusEl.textContent = m.text || ""; break;
    case "mode": modeEl.textContent = m.mode || ""; break;
    case "state": setBusy(!!m.busy); break;
    case "commands": commands = m.commands || []; break;
    case "sessions": {
      sessionsSel.innerHTML = "";
      for (const s of m.sessions || []) {
        const opt = document.createElement("option");
        opt.value = s.id;
        opt.textContent = (s.busy ? "● " : "") + (s.title || s.id.slice(0, 8));
        sessionsSel.appendChild(opt);
      }
      if (m.active) sessionsSel.value = m.active;
      break;
    }
    case "attached":
      attachment = m.attachment;
      chipEl.textContent = "@" + attachment.name + "  ✕";
      chipEl.classList.remove("hidden");
      break;
    case "ready": if (!statusEl.textContent.includes("omp")) statusEl.textContent = "idle"; break;
    case "reset": reset(); break;
    case "replay":
      reset();
      for (const ev of m.events || []) apply(ev);
      scroll();
      break;
  }
}

window.addEventListener("message", (e) => apply(e.data));

transcript.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-path]");
  if (a) {
    e.preventDefault();
    vscode.postMessage({ type: "openFile", path: a.dataset.path });
  }
});

chipEl.onclick = () => {
  attachment = null;
  chipEl.classList.add("hidden");
};

$("new").onclick = () => vscode.postMessage({ type: "newSession" });
$("close").onclick = () => vscode.postMessage({ type: "close", id: sessionsSel.value });
sessionsSel.onchange = () => vscode.postMessage({ type: "switch", id: sessionsSel.value });
$("attach").onclick = () => vscode.postMessage({ type: "attach" });

function submit() {
  if (busy) {
    vscode.postMessage({ type: "cancel" });
    return;
  }
  const text = input.value.trim();
  if (!text) return;
  vscode.postMessage({ type: "send", text, attachment });
  input.value = "";
  attachment = null;
  chipEl.classList.add("hidden");
  cmdEl.classList.add("hidden");
  autosize();
}

sendBtn.onclick = submit;

function autosize() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 160) + "px";
}

function updateCommands() {
  const v = input.value;
  if (!v.startsWith("/") || v.includes(" ") || commands.length === 0) {
    cmdEl.classList.add("hidden");
    return;
  }
  const matches = commands.filter((c) => ("/" + c.name).startsWith(v)).slice(0, 8);
  if (matches.length === 0) {
    cmdEl.classList.add("hidden");
    return;
  }
  cmdEl.innerHTML = "";
  for (const c of matches) {
    const row = document.createElement("div");
    row.className = "cmdrow";
    row.textContent = "/" + c.name + (c.description ? " — " + c.description : "");
    row.onclick = () => {
      input.value = "/" + c.name + " ";
      cmdEl.classList.add("hidden");
      input.focus();
    };
    cmdEl.appendChild(row);
  }
  cmdEl.classList.remove("hidden");
}

input.addEventListener("input", () => {
  autosize();
  updateCommands();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    submit();
  }
});
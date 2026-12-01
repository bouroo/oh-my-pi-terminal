import { randomBytes } from "crypto";
import * as vscode from "vscode";

export function renderHtml(webview: vscode.Webview, extensionUri: vscode.Uri): string {
  const nonce = randomBytes(16).toString("hex");
  const uri = (...parts: string[]) => webview.asWebviewUri(vscode.Uri.joinPath(extensionUri, ...parts));
  const xterm = (...parts: string[]) => uri("node_modules", "@xterm", ...parts);
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src ${webview.cspSource};">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${xterm("xterm", "css", "xterm.css")}">
<link rel="stylesheet" href="${uri("media", "style.css")}">
</head>
<body>
<header id="tabbar">
  <div id="tabs" role="tablist" aria-label="omp sessions"></div>
  <input id="tab-filter" type="search" class="hidden" placeholder="Filter sessions" aria-label="Filter sessions" spellcheck="false" autocomplete="off">
  <span id="tab-filter-count" class="hidden" aria-live="polite"></span>
  <button id="tab-search" type="button" title="Filter sessions" aria-label="Filter sessions">&#9783;</button>
  <button id="new" title="New session" aria-label="New session">+</button>
</header>
<div id="terms"></div>
<div id="searchbar" class="hidden">
  <input id="search-input" type="text" placeholder="Find" aria-label="Find in terminal" spellcheck="false" autocomplete="off">
  <span id="search-results" aria-live="polite"></span>
  <button id="search-case" type="button" title="Match Case (Alt+C)" aria-label="Match Case">Aa</button>
  <button id="search-word" type="button" title="Match Whole Word (Alt+W)" aria-label="Match Whole Word">&#9109;</button>
  <button id="search-regex" type="button" title="Use Regular Expression (Alt+R)" aria-label="Use Regular Expression">.*</button>
  <button id="search-prev" type="button" title="Previous (Shift+Enter)" aria-label="Previous match">&#9650;</button>
  <button id="search-next" type="button" title="Next (Enter)" aria-label="Next match">&#9660;</button>
  <button id="search-close" type="button" title="Close (Escape)" aria-label="Close find">&#10005;</button>
</div>
<div id="ctxmenu" class="hidden" role="menu"></div>
<script nonce="${nonce}" src="${xterm("xterm", "lib", "xterm.js")}"></script>
<script nonce="${nonce}" src="${xterm("addon-fit", "lib", "addon-fit.js")}"></script>
<script nonce="${nonce}" src="${xterm("addon-search", "lib", "addon-search.js")}"></script>
<script nonce="${nonce}" src="${xterm("addon-web-links", "lib", "addon-web-links.js")}"></script>
<script nonce="${nonce}" src="${uri("media", "main.js")}"></script>
</body>
</html>`;
}